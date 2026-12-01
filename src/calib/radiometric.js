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
    // two grey levels (in linear projector light) measure the combined
    // projector + camera response: real webcams are not sRGB, and a wrong
    // response bends every mid-tone prediction
    const levels = [0.25, 0.5];
    const greys = [];
    for (const v of levels) greys.push(await avg({ kind: 'solid', color: [v, v, v] }));
    // light bouncing off the room: light only one half of the frame and look at
    // what arrives in the dark half. That pixel's extra light is pure bounce.
    const halfL = await avg({ kind: 'half', axis: 'x' }), halfR = await avg({ kind: 'half', axis: 'y' });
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
    // response exponent g: (C - A) / K = level^g, robust median over well-lit pixels
    const gs = [];
    for (let i = 0; i < n; i += 3) {
      if (!wt[i]) continue;
      for (let k = 0; k < levels.length; k++) for (let c = 0; c < 3; c++) {
        const r = (greys[k][i * 4 + c] - A[i * 4 + c]) / K[i * 4 + c];
        if (r > 0.02 && r < 0.98 && K[i * 4 + c] > 0.02) gs.push(Math.log(r) / Math.log(levels[k]));
      }
    }
    gs.sort((a, b) => a - b);
    this.response = gs.length ? Math.min(2.5, Math.max(0.4, gs[Math.floor(gs.length / 2)])) : 1;
    app.common.uResponse.value = this.response;
    // bounce map B: what a pixel receives per unit of *mean* projected light
    const Bm = new Float32Array(n * 3), bw = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const x = i % lut.width, margin = 10;
      if (!wt[i] || Math.abs(x - lut.width / 2) < margin) continue;
      const dark = x < lut.width / 2 ? halfR : halfL; // the frame in which this pixel is NOT lit
      for (let c = 0; c < 3; c++) Bm[i * 3 + c] = Math.max(0, 2 * (dark[i * 4 + c] - A[i * 4 + c]));
      bw[i] = 1;
    }
    pullPush(Bm, bw, lut.width, lut.height, 3);
    // the white frame (mean drive 1) contained K·1 + B·1: separate them
    const B = new Float32Array(n * 4);
    let bsum = 0, ksum = 0;
    for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) {
      const b = Math.min(Bm[i * 3 + c], K[i * 4 + c] * 0.6);
      B[i * 4 + c] = b; K[i * 4 + c] = Math.max(1e-4, K[i * 4 + c] - b);
      if (wt[i]) { bsum += b; ksum += K[i * 4 + c]; }
    }
    this.B = B;
    this.bounce = ksum > 0 ? bsum / ksum : 0;
    lum.sort((a, b) => a - b);
    const pct = (p) => lum[Math.min(lum.length - 1, Math.floor(p * lum.length))] || 0.5;
    this.stats = { p05: pct(0.05), p50: pct(0.5), p95: pct(0.95), count: lum.length, response: this.response, bounce: this.bounce };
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

  /**
   * Which past output does the camera image correspond to? USB cameras lag
   * the projector by a few frames. Try each candidate lag on a sparse grid of
   * pixels and keep the one whose prediction explains the image best.
   */
  _estimateLag(C, lut, rad) {
    const n = lut.width * lut.height, g = this.app.state.output.gamma, resp = rad.response || 1;
    let best = 0, bestErr = Infinity;
    for (let lag = 0; lag < Math.min(12, this.history.length); lag++) {
      const P = this.history[this.history.length - 1 - lag];
      const mP = meanDrive(P, g, resp);
      let err = 0, cnt = 0;
      for (let i = 0; i < n; i += 11) {
        if (!lut.coverage[i]) continue;
        const x = i % lut.width, y = (i / lut.width) | 0, j = (Math.min(P.height - 1, y) * P.width + Math.min(P.width - 1, x)) * 4;
        for (let c = 0; c < 3; c++) { const p = ((P.data[j + c] / 255) ** g) ** resp; err += Math.abs(C[i * 4 + c] - (rad.A[i * 4 + c] + (rad.B ? rad.B[i * 4 + c] * mP[c] : 0) + rad.K[i * 4 + c] * p)); cnt++; }
      }
      if (cnt && err / cnt < bestErr - 1e-6) { bestErr = err / cnt; best = lag; }
    }
    return best;
  }

  /**
   * Silhouettes in the projector->camera map: where neighbouring projector
   * pixels land far apart in the camera, the surface jumps in depth (object
   * against wall). Camera samples there mix two surfaces, so per-pixel gain
   * estimates are meaningless — the loop must leave those pixels alone.
   */
  _lutEdges(lut) {
    if (this._edgeFor === lut) return this.edges;
    const { width: w, height: h, cam } = lut, n = w * h, d = new Float32Array(n);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x; let m = 0;
      for (const j of [x > 0 ? i - 1 : i, x < w - 1 ? i + 1 : i, y > 0 ? i - w : i, y < h - 1 ? i + w : i]) m = Math.max(m, Math.hypot(cam[j * 2] - cam[i * 2], cam[j * 2 + 1] - cam[i * 2 + 1]));
      d[i] = m;
    }
    const sorted = Array.from(d).filter((v, i) => lut.coverage[i] > 0).sort((a, b) => a - b);
    const med = sorted[Math.floor(sorted.length / 2)] || 1;
    let e = new Uint8Array(n);
    for (let i = 0; i < n; i++) e[i] = d[i] > 2.2 * med || !lut.coverage[i] ? 1 : 0;
    e = dilateU8(e, w, h);
    this.edges = e; this._edgeFor = lut;
    return e;
  }

  /**
   * Record what was projected this frame. Cameras run on their own clock, so
   * the frame a camera hands back can show content from any recent render
   * frame — the history must have every one of them, not just the frames on
   * which the loop happened to run.
   */
  record() {
    const app = this.app, st = app.state.camloop, lut = app.sl.lut;
    if (!lut || !app.radiometric.K || (!st.sceneAware && !st.closedLoop)) return;
    this.history.push(app.mainPipeline.readOutput(lut.scale));
    if (this.history.length > 16) this.history.shift();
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
    if (!this.history.length) this.record();
    // warm up: the lag can only be estimated once there is history to compare
    // against (estimating it from one frame would always say 0 and stick)
    if (this.history.length < 6) return;
    this.steps = (this.steps || 0) + 1;
    if (this.lag == null || this.steps < 12 || this.steps % 25 === 0) this.lag = this._estimateLag(C, lut, rad);
    const lag = Math.min(this.lag, this.history.length - 1);
    const P = this.history[this.history.length - 1 - lag];
    const Pprev = this.history[Math.max(0, this.history.length - 2 - lag)];
    // camera frames arrive asynchronously: the true lag jitters by a frame. An
    // object disagrees with every candidate; a timing error with only some.
    const Pnext = this.history[Math.min(this.history.length - 1, this.history.length - lag)];
    const cands = [P, Pprev, Pnext];
    const n = lut.width * lut.height, K = rad.K, A = rad.A, gamma = app.state.output.gamma, resp = rad.response || 1;
    const sens = st.sensitivity, pw = P.width;
    const Bm = rad.B, meanP = meanDrive(P, gamma, resp);
    let gated = 0;
    const edges = this._lutEdges(lut);
    for (let i = 0; i < n; i++) {
      const x = i % lut.width, y = (i / lut.width) | 0;
      const j = (Math.min(P.height - 1, y) * pw + Math.min(pw - 1, x)) * 4;
      let e = 0, sumP = 0, motion = 0;
      let eBest = Infinity;
      for (const Q of cands) {
        let ee = 0;
        for (let c = 0; c < 3; c++) {
          const q = ((Q.data[j + c] / 255) ** gamma) ** resp;
          const pq = A[i * 4 + c] + (Bm ? Bm[i * 4 + c] * meanP[c] : 0) + K[i * 4 + c] * q;
          ee += Math.abs(C[i * 4 + c] - pq) / (pq + 0.03);
        }
        eBest = Math.min(eBest, ee);
      }
      let motionRel = 0;
      for (let c = 0; c < 3; c++) {
        const p = (P.data[j + c] / 255) ** gamma, pr = p ** resp;
        const pp = (Pprev.data[j + c] / 255) ** gamma, pn = (Pnext.data[j + c] / 255) ** gamma;
        motion = Math.max(motion, Math.abs(p - pp));
        // detection fires on *relative* error, so gate on relative change too:
        // a dark pixel changing a little is a big relative change
        motionRel = Math.max(motionRel, Math.abs(p - pp) / (p + 0.03), Math.abs(p - pn) / (p + 0.03));
        sumP += p;
        const amb = A[i * 4 + c] + (Bm ? Bm[i * 4 + c] * meanP[c] : 0);
        const pred = amb + K[i * 4 + c] * pr;
        const obs = C[i * 4 + c];
        e += Math.abs(obs - pred) / (pred + 0.03);
        if (st.closedLoop && p > 0.04 && motion < 0.03 && !edges[i] && smoothAt(P, x, y, c, gamma)) {
          const kTrue = Math.max(1e-4, (obs - amb) / pr);
          const target = Math.min(4, Math.max(0.25, K[i * 4 + c] / kTrue));
          this.corr[i * 4 + c] += (target - this.corr[i * 4 + c]) * st.loopGain;
        }
      }
      e = eBest / 3;
      const cov = lut.coverage[i];
      // where the content itself is changing the prediction is least reliable
      // (camera lag is never exact): hold the evidence instead of updating it
      // likewise across space: at content edges a fraction of a pixel of
      // misregistration (decode noise, projector defocus) is a large relative error
      if (motion > 0.06 || motionRel > sens * 0.6 || relGradient(P, x, y, gamma) > sens * 0.6) { gated++; continue; }
      const ev = cov > 0 && sumP > 0.05 ? (e > sens ? 1 : 0) : this.evidence[i] * 0.98;
      this.evidence[i] = this.evidence[i] * 0.6 + ev * 0.4;
    }
    this.gatedFraction = gated / n;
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

  reset() { this.history = []; this.lag = null; this.steps = 0; this.evidence?.fill(0); this.corr?.fill(1); if (this.corrTex) writeHalf(this.corrTex, this.corr); const C = this.app.common; C.uHasObj.value = 0; C.uHasCorr.value = 0; this.blobs = []; }
}

/** Mean linear drive of a projected frame, per channel (what feeds the room bounce). */
function meanDrive(P, gamma, resp) {
  const m = [0, 0, 0]; let n = 0;
  for (let i = 0; i < P.data.length; i += 16) { for (let c = 0; c < 3; c++) m[c] += ((P.data[i + c] / 255) ** gamma) ** resp; n++; }
  return m.map((v) => v / Math.max(1, n));
}

/** Largest relative change of the projected drive to a 4-neighbour (all channels). */
function relGradient(P, x, y, gamma) {
  const w = P.width, h = P.height;
  const at = (xx, yy, c) => (P.data[(Math.min(h - 1, Math.max(0, yy)) * w + Math.min(w - 1, Math.max(0, xx))) * 4 + c] / 255) ** gamma;
  let g = 0;
  for (let c = 0; c < 3; c++) {
    const v = at(x, y, c), d = v + 0.03;
    g = Math.max(g, Math.abs(at(x - 1, y, c) - v) / d, Math.abs(at(x + 1, y, c) - v) / d, Math.abs(at(x, y - 1, c) - v) / d, Math.abs(at(x, y + 1, c) - v) / d);
  }
  return g;
}

/** Is the projected drive locally flat around (x, y)? (content edges make gain estimates unreliable) */
function smoothAt(P, x, y, c, gamma) {
  const w = P.width, h = P.height, at = (xx, yy) => (P.data[(Math.min(h - 1, Math.max(0, yy)) * w + Math.min(w - 1, Math.max(0, xx))) * 4 + c] / 255) ** gamma;
  const v = at(x, y);
  return Math.abs(at(x - 1, y) - v) < 0.05 && Math.abs(at(x + 1, y) - v) < 0.05 && Math.abs(at(x, y - 1) - v) < 0.05 && Math.abs(at(x, y + 1) - v) < 0.05;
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
