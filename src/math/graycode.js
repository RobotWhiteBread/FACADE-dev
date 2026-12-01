// FACADE — structured light: Gray code + phase shifting.
//
// To learn which projector pixel each camera pixel sees, we project a
// sequence of black/white stripe patterns. Frame k shows bit k of every
// column's index. A camera pixel watching the sequence reads off a binary
// number: the projector column it is looking at. Same again for rows.
//
// Gray code (adjacent values differ in exactly one bit) is used instead of
// plain binary so that a camera pixel straddling a stripe boundary can only
// be wrong by one column, never by half the screen.
//
// Each bit is projected twice, normal and inverted; the pixel's bit is simply
// "was it brighter under the pattern or under the inverse?". This cancels the
// surface colour, the ambient light and the camera's response curve with no
// thresholds to tune, which is what makes it work on wood and painted walls.
//
// Optional phase shifting adds sub-pixel precision: N shifted sinusoids of
// period T give the position *within* a period from atan2; the Gray code
// says *which* period.

export const grayEncode = (n) => n ^ (n >>> 1);
export function grayDecode(g) { let n = g; for (let s = g >>> 1; s; s >>>= 1) n ^= s; return n; }
export const bitsFor = (n) => Math.max(1, Math.ceil(Math.log2(n)));

/**
 * Build the frame sequence.
 *   minStripe: finest stripe width (projector px) to project with Gray code.
 *              Gray bit b has stripes 2^(b+1) wide.
 *   phase:     { period: 2^k px, steps: N } or null.
 */
export function makePlan({ width, height, minStripe = 2, phase = null, axes = ['x', 'y'] }) {
  const frames = [{ kind: 'black' }, { kind: 'white' }];
  const info = {};
  for (const axis of axes) {
    const size = axis === 'x' ? width : height;
    const nbits = bitsFor(size);
    let bmin;
    if (phase) {
      const k = Math.round(Math.log2(phase.period));
      bmin = Math.max(0, k - 1); // one bit finer than the period, for robust unwrapping
    } else {
      bmin = Math.max(0, Math.ceil(Math.log2(minStripe)) - 1);
    }
    bmin = Math.min(bmin, nbits - 1);
    info[axis] = { nbits, bmin, size };
    for (let b = nbits - 1; b >= bmin; b--) {
      frames.push({ kind: 'gray', axis, bit: b, inv: false });
      frames.push({ kind: 'gray', axis, bit: b, inv: true });
    }
    if (phase) for (let s = 0; s < phase.steps; s++) frames.push({ kind: 'phase', axis, period: phase.period, step: s, steps: phase.steps });
  }
  return { width, height, frames, info, phase, axes };
}

/** Linear-light value (0..1) of a pattern frame at projector pixel (x, y), top-left origin. */
export function patternValue(frame, x, y) {
  switch (frame.kind) {
    case 'black': return 0;
    case 'white': return 1;
    case 'gray': {
      const c = frame.axis === 'x' ? x : y;
      return (((grayEncode(c) >>> frame.bit) & 1) ^ (frame.inv ? 1 : 0));
    }
    case 'phase': {
      const c = (frame.axis === 'x' ? x : y) + 0.5;
      return 0.5 + 0.5 * Math.cos((2 * Math.PI * c) / frame.period - (2 * Math.PI * frame.step) / frame.steps);
    }
    default: return 0;
  }
}

// sRGB -> linear lookup for 8-bit camera data.
const SRGB_LUT = new Float32Array(256);
for (let i = 0; i < 256; i++) { const c = i / 255; SRGB_LUT[i] = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }
export const srgbToLinear = (i) => SRGB_LUT[i];

/** RGBA8 (top-row-first) -> linear luminance Float32Array. */
export function rgbaToLuma(rgba, w, h, out = new Float32Array(w * h)) {
  for (let i = 0, j = 0; i < w * h; i++, j += 4) out[i] = 0.2126 * SRGB_LUT[rgba[j]] + 0.7152 * SRGB_LUT[rgba[j + 1]] + 0.0722 * SRGB_LUT[rgba[j + 2]];
  return out;
}

/**
 * Streaming decoder. Feed it camera frames (linear luminance) in plan order;
 * it never holds more than one pending frame per axis.
 */
export class StructuredLightDecoder {
  constructor(plan, camW, camH) {
    this.plan = plan; this.w = camW; this.h = camH;
    const n = camW * camH;
    this.black = new Float32Array(n);
    this.white = new Float32Array(n);
    this.code = { x: new Int32Array(n), y: new Int32Array(n) };
    // Gray code's key property: a camera pixel straddling a stripe edge can be
    // ambiguous in exactly one bit, and either reading is off by one cell.
    // So we count weak bits and accept at most one per axis.
    this.weak = { x: new Uint8Array(n), y: new Uint8Array(n) };
    this.minBitRatio = 0.12;
    this.phS = { x: new Float32Array(n), y: new Float32Array(n) };
    this.phC = { x: new Float32Array(n), y: new Float32Array(n) };
    this.pending = null;
    this.count = 0;
  }

  add(frame, lum) {
    const n = this.w * this.h;
    this.count++;
    if (frame.kind === 'black') this.black.set(lum);
    else if (frame.kind === 'white') this.white.set(lum);
    else if (frame.kind === 'gray') {
      if (!frame.inv) { this.pending = lum.slice(); return; }
      const P = this.pending, code = this.code[frame.axis], weak = this.weak[frame.axis], bit = 1 << frame.bit;
      const B = this.black, Wt = this.white, k = this.minBitRatio;
      for (let i = 0; i < n; i++) {
        const d = P[i] - lum[i];
        if (d > 0) code[i] |= bit;
        const a = d < 0 ? -d : d;
        if (a < k * (Wt[i] - B[i]) && weak[i] < 255) weak[i]++;
      }
      this.pending = null;
    } else if (frame.kind === 'phase') {
      const ang = (2 * Math.PI * frame.step) / frame.steps;
      const c = Math.cos(ang), s = Math.sin(ang);
      const S = this.phS[frame.axis], C = this.phC[frame.axis];
      for (let i = 0; i < n; i++) { S[i] += lum[i] * s; C[i] += lum[i] * c; }
    }
  }

  /**
   * Produce per-camera-pixel projector coordinates (continuous, pixel centre
   * = i + 0.5). Invalid pixels are NaN.
   *   minContrast: required (white − black) in linear units
   *   (bit reliability uses this.minBitRatio × contrast, applied while streaming)
   */
  finish({ minContrast = 0.03, minModulation = 0.25 } = {}) {
    const n = this.w * this.h;
    const out = { width: this.w, height: this.h, valid: new Uint8Array(n), contrast: new Float32Array(n) };
    for (const axis of this.plan.axes) out[axis] = new Float32Array(n).fill(NaN);
    for (let i = 0; i < n; i++) {
      const con = this.white[i] - this.black[i];
      out.contrast[i] = con;
      if (!(con > minContrast)) continue;
      let ok = true;
      const pos = {};
      for (const axis of this.plan.axes) {
        const { bmin, size } = this.plan.info[axis];
        if (this.weak[axis][i] > 1) { ok = false; break; }
        const bin = grayDecode(this.code[axis][i] >>> bmin) << bmin; // binary with low bits zero
        let v;
        if (this.plan.phase) {
          const T = this.plan.phase.period, N = this.plan.phase.steps;
          const S = this.phS[axis][i], C = this.phC[axis][i];
          const amp = (2 / N) * Math.hypot(S, C);
          if (amp < minModulation * con) { ok = false; break; }
          let phi = Math.atan2(S, C); if (phi < 0) phi += 2 * Math.PI;
          const f = (phi / (2 * Math.PI)) * T;
          const centre = bin + (1 << bmin) / 2; // centre of the half-period cell
          const m = Math.round((centre - f) / T);
          v = m * T + f;
        } else {
          v = bin + (1 << bmin) / 2;
        }
        if (!(v >= 0 && v <= size)) { ok = false; break; }
        pos[axis] = v;
      }
      if (!ok) continue;
      out.valid[i] = 1;
      for (const axis of this.plan.axes) out[axis][i] = pos[axis];
    }
    let c = 0; for (let i = 0; i < n; i++) c += out.valid[i];
    out.validCount = c;
    return out;
  }
}

/** Sample decoded correspondences on a grid: [{cam:[u,v], proj:[x,y]}]. Camera coords are pixel centres. */
export function sampleCorrespondences(dec, { stride = 4, mask = null, max = 60000 } = {}) {
  const cam = [], proj = [], idx = [];
  for (let y = 0; y < dec.height; y += stride) for (let x = 0; x < dec.width; x += stride) {
    const i = y * dec.width + x;
    if (!dec.valid[i] || (mask && !mask[i])) continue;
    cam.push([x + 0.5, y + 0.5]); proj.push([dec.x[i], dec.y[i]]); idx.push(i);
  }
  if (cam.length > max) {
    const step = cam.length / max, c2 = [], p2 = [], i2 = [];
    for (let k = 0; k < max; k++) { const j = Math.floor(k * step); c2.push(cam[j]); p2.push(proj[j]); i2.push(idx[j]); }
    return { cam: c2, proj: p2, idx: i2 };
  }
  return { cam, proj, idx };
}

/**
 * Pull–push hole filling (Gortler et al.): build a pyramid by averaging the
 * valid samples, then fill holes on the way back down. Smooth, fast, no
 * parameters. `c` channels interleaved; weights 0 mark holes.
 */
export function pullPush(values, weights, w, h, c) {
  const levels = [{ v: values, wt: weights, w, h }];
  while (levels[levels.length - 1].w > 1 || levels[levels.length - 1].h > 1) {
    const L = levels[levels.length - 1];
    const w2 = Math.max(1, Math.ceil(L.w / 2)), h2 = Math.max(1, Math.ceil(L.h / 2));
    const v2 = new Float32Array(w2 * h2 * c), wt2 = new Float32Array(w2 * h2);
    for (let y = 0; y < L.h; y++) for (let x = 0; x < L.w; x++) {
      const i = y * L.w + x, wt = L.wt[i]; if (wt <= 0) continue;
      const j = (y >> 1) * w2 + (x >> 1);
      wt2[j] += wt;
      for (let k = 0; k < c; k++) v2[j * c + k] += L.v[i * c + k] * wt;
    }
    for (let j = 0; j < w2 * h2; j++) if (wt2[j] > 0) { for (let k = 0; k < c; k++) v2[j * c + k] /= wt2[j]; wt2[j] = Math.min(1, wt2[j]); }
    levels.push({ v: v2, wt: wt2, w: w2, h: h2 });
  }
  for (let l = levels.length - 2; l >= 0; l--) {
    const L = levels[l], U = levels[l + 1];
    for (let y = 0; y < L.h; y++) for (let x = 0; x < L.w; x++) {
      const i = y * L.w + x, wt = L.wt[i];
      if (wt >= 1) continue;
      // bilinear sample of the coarser level
      const fx = Math.min(U.w - 1, Math.max(0, (x + 0.5) / 2 - 0.5)), fy = Math.min(U.h - 1, Math.max(0, (y + 0.5) / 2 - 0.5));
      const x0 = Math.floor(fx), y0 = Math.floor(fy), x1 = Math.min(U.w - 1, x0 + 1), y1 = Math.min(U.h - 1, y0 + 1);
      const ax = fx - x0, ay = fy - y0;
      for (let k = 0; k < c; k++) {
        const s = (U.v[(y0 * U.w + x0) * c + k] * (1 - ax) + U.v[(y0 * U.w + x1) * c + k] * ax) * (1 - ay)
                + (U.v[(y1 * U.w + x0) * c + k] * (1 - ax) + U.v[(y1 * U.w + x1) * c + k] * ax) * ay;
        L.v[i * c + k] = L.v[i * c + k] * wt + s * (1 - wt);
      }
      L.wt[i] = 1;
    }
  }
  return values;
}

/**
 * Invert the decode: for every projector pixel (at 1/scale resolution), which
 * camera pixel sees it? Splat, then pull–push the holes. Output is RG camera
 * coords (pixel units) plus a coverage weight.
 */
export function projectorToCamera(dec, projW, projH, scale = 4) {
  const w = Math.ceil(projW / scale), h = Math.ceil(projH / scale);
  const v = new Float32Array(w * h * 2), wt = new Float32Array(w * h);
  for (let y = 0; y < dec.height; y++) for (let x = 0; x < dec.width; x++) {
    const i = y * dec.width + x; if (!dec.valid[i]) continue;
    const px = Math.floor(dec.x[i] / scale), py = Math.floor(dec.y[i] / scale);
    if (px < 0 || py < 0 || px >= w || py >= h) continue;
    const j = py * w + px;
    v[j * 2] += x + 0.5; v[j * 2 + 1] += y + 0.5; wt[j] += 1;
  }
  const coverage = new Float32Array(w * h);
  for (let j = 0; j < w * h; j++) if (wt[j] > 0) { v[j * 2] /= wt[j]; v[j * 2 + 1] /= wt[j]; coverage[j] = 1; wt[j] = 1; }
  pullPush(v, wt, w, h, 2);
  return { width: w, height: h, scale, cam: v, coverage };
}
