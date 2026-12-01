// FACADE — radiometric calibration and the live camera loop.
//
// Model, per projector pixel and colour channel (linear light):
//     C = A + K · P^γ
//   C: what the camera sees, A: ambient + projector black level,
//   K: how much light comes back per unit drive (albedo × falloff × angle),
//   P: the drive value we send, γ: projector response.
// Two captures (all-black, all-white) give A and K for every projector pixel
// once we know which camera pixel sees it (the structured-light inverse map).

import { srgbToLinear, pullPush } from '../math/graycode.js';
import { halfTexture, writeHalf, halfFrom } from '../gl/datatex.js';

function bilinearRGB(img, x, y, out) {
  const { width: w, height: h, data } = img;
  x = Math.min(w - 1.001, Math.max(0, x - 0.5)); y = Math.min(h - 1.001, Math.max(0, y - 0.5));
  const x0 = x | 0, y0 = y | 0, ax = x - x0, ay = y - y0;
  for (let c = 0; c < 3; c++) {
    const p = (yy, xx) => srgbToLinear(data[(yy * w + xx) * 4 + c]);
    out[c] = (p(y0, x0) * (1 - ax) + p(y0, x0 + 1) * ax) * (1 - ay) + (p(y0 + 1, x0) * (1 - ax) + p(y0 + 1, x0 + 1) * ax) * ay;
  }
  return out;
}

/** Resample a camera frame into projector space through the LUT (proj/scale res). */
export function warpToProjector(img, lut, out = new Float32Array(lut.width * lut.height * 4)) {
  const tmp = [0, 0, 0];
  for (let i = 0; i < lut.width * lut.height; i++) {
    bilinearRGB(img, lut.cam[i * 2], lut.cam[i * 2 + 1], tmp);
    out[i * 4] = tmp[0]; out[i * 4 + 1] = tmp[1]; out[i * 4 + 2] = tmp[2]; out[i * 4 + 3] = lut.coverage[i];
  }
  return out;
}


export class Radiometric {
  constructor(app) { this.app = app; this.K = null; this.A = null; }

  async capture({ repeats = 3 } = {}) {
    const app = this.app, lut = app.sl.lut;
    if (!lut) throw new Error('Run structured light first: radiometry needs the projector→camera map.');
    const cam = app.camera;
    const avg = async (frame) => {
      let acc = null;
      for (let r = 0; r < repeats; r++) {
        const img = await cam.grabPattern(frame);
        const w = warpToProjector(img, lut);
        if (!acc) acc = w; else for (let k = 0; k < acc.length; k++) acc[k] += w[k];
      }
      for (let k = 0; k < acc.length; k++) acc[k] /= repeats;
      return acc;
    };
    const black = await avg({ kind: 'black' });
    const white = await avg({ kind: 'white' });
    await cam.endPatterns();
    const n = lut.width * lut.height;
    const K = new Float32Array(n * 4), A = new Float32Array(n * 4), wt = new Float32Array(n);
    const lum = [];
    for (let i = 0; i < n; i++) {
      const cov = lut.coverage[i];
      for (let c = 0; c < 3; c++) { A[i * 4 + c] = black[i * 4 + c]; K[i * 4 + c] = Math.max(1e-4, white[i * 4 + c] - black[i * 4 + c]); }
      A[i * 4 + 3] = K[i * 4 + 3] = cov;
      const l = 0.2126 * K[i * 4] + 0.7152 * K[i * 4 + 1] + 0.0722 * K[i * 4 + 2];
      wt[i] = cov > 0 && l > 0.004 ? 1 : 0;
      if (wt[i]) lum.push(l);
    }
    // fill holes (pixels the camera never saw) smoothly so compensation stays sane there
    const K3 = new Float32Array(n * 3), w2 = wt.slice();
    for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) K3[i * 3 + c] = K[i * 4 + c];
    pullPush(K3, w2, lut.width, lut.height, 3);
    for (let i = 0; i < n; i++) if (!wt[i]) for (let c = 0; c < 3; c++) K[i * 4 + c] = K3[i * 3 + c];
    lum.sort((a, b) => a - b);
    const pct = (p) => lum[Math.min(lum.length - 1, Math.floor(p * lum.length))] || 0.5;
    this.stats = { p05: pct(0.05), p50: pct(0.5), p95: pct(0.95), count: lum.length };
    this.lumSorted = lum;
    this.K = K; this.A = A; this.w = lut.width; this.h = lut.height;
    this._install();
    this.setPercentile(app.state.radiometric.percentile);
    return this.stats;
  }

  /** Target gain = the K a pixel at this percentile has; brighter pixels get dimmed to match. */
  setPercentile(p) {
    if (!this.lumSorted) return;
    const v = this.lumSorted[Math.min(this.lumSorted.length - 1, Math.floor(p * this.lumSorted.length))];
    this.app.state.radiometric.percentile = p;
    this.app.state.radiometric.targetGain = v;
    this.app.common.uCompScale.value = v;
  }

  _install() {
    const C = this.app.common;
    C.tK.value?.dispose?.(); C.tA.value?.dispose?.();
    C.tK.value = halfFrom(this.K, this.w, this.h);
    C.tA.value = halfFrom(this.A, this.w, this.h);
    C.uHasK.value = 1;
  }

  clear() { const C = this.app.common; C.uHasK.value = 0; this.K = this.A = null; }
}

/**
 * The live loop. Every few frames: film the surface, pull the image into
 * projector space, and compare it with what the radiometric model predicts
 * for what we are projecting right now. Where they disagree, something is
 * there that wasn't during calibration: an object. Optionally also nudge a
 * per-pixel gain correction so the observed image converges on the target
 * (closed-loop compensation — which is also what makes camouflage work on an
 * object whose colour we never measured).
 */
export class CameraLoop {
  constructor(app) {
    this.app = app; this.frame = 0;
    this.history = [];
    this.blobs = [];
  }

  _ensure(w, h) {
    if (this.w === w && this.h === h) return;
    this.w = w; this.h = h;
    const n = w * h;
    this.evidence = new Float32Array(n);
    this.mask = new Uint8Array(n);
    this.dist = new Float32Array(n);
    this.obj = new Float32Array(n * 4);
    this.corr = new Float32Array(n * 4).fill(1);
    this.objTex?.dispose(); this.corrTex?.dispose();
    this.objTex = halfTexture(w, h);
    this.corrTex = halfFrom(this.corr, w, h);
  }

  async step() {
    const app = this.app, st = app.state.camloop, lut = app.sl.lut, rad = app.radiometric;
    if (!lut || !rad.K || (!st.sceneAware && !st.closedLoop)) return;
    this.frame++;
    if (this.frame % (app.camera.isSim ? 2 : 3)) return;
    const img = await app.camera.grabLive();
    if (!img) return;
    this._ensure(lut.width, lut.height);
    const C = warpToProjector(img, lut, this._C);
    this._C = C;
    // what did we project? (low-res read-back of the output, signal -> linear)
    const out = app.mainPipeline.readOutput(lut.scale);
    const lag = app.camera.isSim ? 0 : 2;
    this.history.push(out); if (this.history.length > lag + 1) this.history.shift();
    const P = this.history[0];
    const n = lut.width * lut.height, K = rad.K, A = rad.A, gamma = app.state.output.gamma;
    const sens = st.sensitivity;
    const pw = P.width;
    for (let i = 0; i < n; i++) {
      const x = i % lut.width, y = (i / lut.width) | 0;
      const j = (Math.min(P.height - 1, y) * pw + Math.min(pw - 1, x)) * 4;
      let e = 0, sumP = 0;
      for (let c = 0; c < 3; c++) {
        const p = (P.data[j + c] / 255) ** gamma;
        sumP += p;
        const pred = A[i * 4 + c] + K[i * 4 + c] * p;
        const obs = C[i * 4 + c];
        e += Math.abs(obs - pred) / (pred + 0.03);
        if (st.closedLoop && p > 0.04) {
          const kTrue = Math.max(1e-4, (obs - A[i * 4 + c]) / p);
          const target = Math.min(4, Math.max(0.25, K[i * 4 + c] / kTrue));
          this.corr[i * 4 + c] += (target - this.corr[i * 4 + c]) * st.loopGain;
        }
      }
      e /= 3;
      const cov = lut.coverage[i];
      const ev = cov > 0 && sumP > 0.05 ? (e > sens ? 1 : 0) : this.evidence[i] * 0.98;
      this.evidence[i] = this.evidence[i] * 0.6 + ev * 0.4;
    }
    if (st.sceneAware) this._objects();
    if (st.closedLoop) { writeHalf(this.corrTex, this.corr); app.common.tCorr.value = this.corrTex; app.common.uHasCorr.value = 1; }
    else app.common.uHasCorr.value = 0;
  }

  _objects() {
    const { w, h } = this;
    const n = w * h, m = this.mask;
    for (let i = 0; i < n; i++) m[i] = this.evidence[i] > (m[i] ? 0.35 : 0.6) ? 1 : 0; // hysteresis
    // open (remove speckle) then close (fill holes)
    const open = dilateU8(erodeU8(m, w, h), w, h);
    const clean = erodeU8(dilateU8(open, w, h), w, h);
    // two-pass chamfer distance transform (in full-res projector px)
    const D = this.dist, s = this.app.sl.lut.scale, INF = 1e6;
    for (let i = 0; i < n; i++) D[i] = clean[i] ? 0 : INF;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x; let d = D[i];
      if (x > 0) d = Math.min(d, D[i - 1] + 1);
      if (y > 0) d = Math.min(d, D[i - w] + 1, x > 0 ? D[i - w - 1] + 1.414 : INF, x < w - 1 ? D[i - w + 1] + 1.414 : INF);
      D[i] = d;
    }
    for (let y = h - 1; y >= 0; y--) for (let x = w - 1; x >= 0; x--) {
      const i = y * w + x; let d = D[i];
      if (x < w - 1) d = Math.min(d, D[i + 1] + 1);
      if (y < h - 1) d = Math.min(d, D[i + w] + 1, x < w - 1 ? D[i + w + 1] + 1.414 : INF, x > 0 ? D[i + w - 1] + 1.414 : INF);
      D[i] = d;
    }
    for (let i = 0; i < n; i++) {
      this.obj[i * 4] = clean[i]; this.obj[i * 4 + 1] = Math.min(D[i] * s, 4000) / 256; this.obj[i * 4 + 2] = 0; this.obj[i * 4 + 3] = 1;
    }
    writeHalf(this.objTex, this.obj);
    const C = this.app.common; C.tObj.value = this.objTex; C.uHasObj.value = 1;
    this.blobs = blobs(clean, w, h, s);
  }

  reset() { this.evidence?.fill(0); this.corr?.fill(1); if (this.corrTex) writeHalf(this.corrTex, this.corr); const C = this.app.common; C.uHasObj.value = 0; C.uHasCorr.value = 0; this.blobs = []; }
}

function erodeU8(m, w, h) { const o = new Uint8Array(w * h); for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { const i = y * w + x; o[i] = m[i] & m[i - 1] & m[i + 1] & m[i - w] & m[i + w]; } return o; }
function dilateU8(m, w, h) { const o = new Uint8Array(w * h); for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { const i = y * w + x; o[i] = m[i] | m[i - 1] | m[i + 1] | m[i - w] | m[i + w]; } return o; }

function blobs(m, w, h, s) {
  const lab = new Int32Array(w * h), out = [];
  let cur = 0;
  for (let i0 = 0; i0 < w * h; i0++) {
    if (!m[i0] || lab[i0]) continue;
    cur++; const st = [i0]; lab[i0] = cur; let n = 0, sx = 0, sy = 0;
    while (st.length) {
      const i = st.pop(); n++; const x = i % w, y = (i / w) | 0; sx += x; sy += y;
      for (const j of [i - 1, i + 1, i - w, i + w]) if (j >= 0 && j < w * h && m[j] && !lab[j] && Math.abs((j % w) - x) <= 1) { lab[j] = cur; st.push(j); }
    }
    if (n >= 6) out.push({ x: (sx / n + 0.5) * s, y: (sy / n + 0.5) * s, area: n * s * s });
  }
  return out.sort((a, b) => b.area - a.area).slice(0, 8);
}
