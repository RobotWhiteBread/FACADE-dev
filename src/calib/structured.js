// FACADE — camera-assisted calibration, browser side.
//
// 1. Project a Gray-code (+ optional phase-shift) sequence, film each frame.
// 2. Decode: every camera pixel learns which projector pixel lights it.
// 3. Use the dense correspondence for whatever needs it:
//      - planar surfaces found automatically by sequential RANSAC (each flat
//        face induces its own camera->projector homography), corners fitted
//        to the face's boundary in the camera image, mapped to projector px;
//      - any camera click becomes a sub-pixel projector coordinate (local
//        homography), which turns pose calibration into "click the corner in
//        the camera image";
//      - the inverse map (projector -> camera) for radiometry and the live
//        camera loop.

import { makePlan, StructuredLightDecoder, rgbaToLuma, sampleCorrespondences, projectorToCamera } from '../math/graycode.js';
import { ransacHomography, homographyDLT, applyH, quadIsConvex, refineHomography } from '../math/homography.js';
import { convexHull, maxAreaQuad, orderQuad, refineQuadEdges, maskBoundary, largestComponent, dilate, erode, intersectLines } from '../math/geometry2d.js';
import { inv3, matmul, det3, svd, levenbergMarquardt } from '../math/linalg.js';

export class StructuredLight {
  constructor(app) { this.app = app; this.result = null; this.lut = null; this.busy = false; this.progress = 0; }

  /** Run the full capture. `opts.phase` enables sub-pixel phase shifting. */
  async capture({ phase = true, period = 16, steps = 6, minStripe = 2, repeats = 1, onProgress } = {}) {
    if (this.busy) throw new Error('capture already running');
    this.busy = true;
    const app = this.app;
    try {
      const { width, height } = app.state.output;
      const plan = makePlan({ width, height, minStripe, phase: phase ? { period, steps } : null });
      const cam = app.camera;
      const first = await cam.grabPattern({ kind: 'black' });
      const dec = new StructuredLightDecoder(plan, first.width, first.height);
      let lum = new Float32Array(first.width * first.height);
      const t0 = performance.now();
      for (let i = 0; i < plan.frames.length; i++) {
        const f = plan.frames[i];
        let acc = null;
        for (let r = 0; r < repeats; r++) {
          const img = await cam.grabPattern(f);
          rgbaToLuma(img.data, img.width, img.height, lum);
          if (repeats > 1) { acc = acc || new Float32Array(lum.length); for (let k = 0; k < lum.length; k++) acc[k] += lum[k] / repeats; }
        }
        dec.add(f, acc || lum);
        this.progress = (i + 1) / plan.frames.length;
        onProgress?.(this.progress, f);
        if (i % 4 === 3) await new Promise((r) => setTimeout(r, 0)); // let the UI breathe
      }
      await cam.endPatterns();
      const res = dec.finish({ minContrast: 0.02 });
      res.plan = plan; res.ms = performance.now() - t0; res.camW = first.width; res.camH = first.height;
      this.result = res;
      this.lut = projectorToCamera(res, width, height, 4);
      try { res.distortion = this.estimateDistortion(); } catch { res.distortion = null; }
      return res;
    } finally { this.busy = false; }
  }

  /**
   * Camera lens distortion from the decode itself. Under a pinhole camera a
   * flat face maps camera→projector by a homography; a real lens bends that
   * map. So the radial coefficients are whatever makes the largest face
   * homographic again: undistort, fit H, measure the residual, and let
   * Levenberg–Marquardt pick k1, k2. Model (in camera px, centre c, scale s
   * = half-diagonal): x_u = c + (x_d − c)(1 + k1 r² + k2 r⁴).
   */
  estimateDistortion({ max = 2500 } = {}) {
    const d = this.result; if (!d) throw new Error('capture first');
    const corr = sampleCorrespondences(d, { stride: 4, max: 30000 });
    const fit = ransacHomography(corr.cam, corr.proj, { threshold: 5, iterations: 600, seed: 5, refine: false });
    if (!fit || fit.count < 200) { this.distortion = null; return null; }
    let idx = corr.cam.map((_, i) => i).filter((i) => fit.inliers[i]);
    if (idx.length > max) { const st = idx.length / max; idx = Array.from({ length: max }, (_, k) => idx[Math.floor(k * st)]); }
    const cam = idx.map((i) => corr.cam[i]), proj = idx.map((i) => corr.proj[i]);
    const model = { cx: d.width / 2, cy: d.height / 2, s: Math.hypot(d.width, d.height) / 2 };
    const residual = ([k1, k2]) => {
      const u = cam.map((p) => undistortPoint(p, { ...model, k1, k2 }));
      const H = homographyDLT(u, proj); if (!H) return new Array(cam.length * 2).fill(1e3);
      const r = new Array(cam.length * 2);
      u.forEach((p, i) => { const [x, y] = applyH(H, p[0], p[1]); r[2 * i] = x - proj[i][0]; r[2 * i + 1] = y - proj[i][1]; });
      return r;
    };
    const rms0 = Math.sqrt(residual([0, 0]).reduce((a, v) => a + v * v, 0) / cam.length);
    const { params } = levenbergMarquardt(residual, [0, 0], { maxIter: 25, step: 1e-4 });
    const rms1 = Math.sqrt(residual(params).reduce((a, v) => a + v * v, 0) / cam.length);
    // only accept it if it explains the data clearly better (a pinhole camera must come out ≈ 0)
    this.distortion = rms1 < rms0 * 0.8 ? { ...model, k1: params[0], k2: params[1], rmsBefore: rms0, rmsAfter: rms1 } : null;
    return { k1: params[0], k2: params[1], rmsBefore: rms0, rmsAfter: rms1, used: !!this.distortion };
  }

  undistort(p) { return this.distortion ? undistortPoint(p, this.distortion) : p; }

  /** Sub-pixel projector coordinate seen at camera pixel (u, v), by a local homography fit. */
  camToProj(u, v, radius = 9) {
    const d = this.result; if (!d) return null;
    const src = [], dst = [];
    const x0 = Math.max(0, Math.floor(u - radius)), x1 = Math.min(d.width - 1, Math.ceil(u + radius));
    const y0 = Math.max(0, Math.floor(v - radius)), y1 = Math.min(d.height - 1, Math.ceil(v + radius));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const i = y * d.width + x;
      if (d.valid[i] && (x + 0.5 - u) ** 2 + (y + 0.5 - v) ** 2 <= radius * radius) { src.push([x + 0.5, y + 0.5]); dst.push([d.x[i], d.y[i]]); }
    }
    if (src.length < 12) return radius < 40 ? this.camToProj(u, v, radius * 1.8) : null;
    const H = homographyDLT(src, dst);
    return H ? applyH(H, u, v) : null;
  }

  /**
   * Projector coordinate of a camera point that sits on an edge or corner,
   * extrapolated along one face: fit the plane around `seed` (a point a few
   * pixels inside the face), grow it with every nearby pixel that agrees, and
   * evaluate that plane's homography at `at`. A corner lies on all of its
   * faces, so any one of them gives the exact answer; mixing them does not.
   */
  camToProjOnFace(at, seed, { seedRadius = 7, radius = 22, threshold = 0.9 } = {}) {
    const d = this.result; if (!d) return null;
    const gather = (c, r) => {
      const src = [], dst = [];
      for (let y = Math.max(0, Math.floor(c[1] - r)); y <= Math.min(d.height - 1, Math.ceil(c[1] + r)); y++)
        for (let x = Math.max(0, Math.floor(c[0] - r)); x <= Math.min(d.width - 1, Math.ceil(c[0] + r)); x++) {
          const i = y * d.width + x;
          if (d.valid[i] && (x + 0.5 - c[0]) ** 2 + (y + 0.5 - c[1]) ** 2 <= r * r) { src.push([x + 0.5, y + 0.5]); dst.push([d.x[i], d.y[i]]); }
        }
      return { src, dst };
    };
    const s = gather(seed, seedRadius);
    if (s.src.length < 12) return null;
    const fit = ransacHomography(s.src, s.dst, { threshold, iterations: 300, seed: 3, refine: false });
    if (!fit) return null;
    const n = gather(at, radius);
    const src = [], dst = [];
    n.src.forEach((p, i) => { const [u, v] = applyH(fit.H, p[0], p[1]); if (Math.hypot(u - n.dst[i][0], v - n.dst[i][1]) < threshold * 1.5) { src.push(p); dst.push(n.dst[i]); } });
    const H = src.length >= 12 ? homographyDLT(src, dst) : fit.H;
    const p = applyH(H, at[0], at[1]);
    p.H = H;
    return p;
  }

  /**
   * A human click on a corner: try faces in eight directions around it, keep
   * the estimates that agree (the faces meeting at that corner all predict
   * the same projector point), and return their mean. `toward` (optional)
   * restricts the seeds to one side, e.g. the inside of a clicked quad.
   */
  camToProjCorner(at, { toward = null, r = 6 } = {}) {
    const seeds = [];
    if (toward) {
      const d = [toward[0] - at[0], toward[1] - at[1]], L = Math.hypot(...d) || 1;
      for (const a of [-0.5, 0, 0.5]) { const c = Math.cos(a), s = Math.sin(a); seeds.push([at[0] + (c * d[0] - s * d[1]) / L * r, at[1] + (s * d[0] + c * d[1]) / L * r]); }
    } else for (let k = 0; k < 8; k++) seeds.push([at[0] + Math.cos(k * Math.PI / 4) * r, at[1] + Math.sin(k * Math.PI / 4) * r]);
    const est = seeds.map((s) => this.camToProjOnFace(at, s)).filter(Boolean);
    if (!est.length) return this.camToProj(at[0], at[1]);
    // which plane did each estimate come from? (compare predictions a little way off)
    const sig = (e) => [applyH(e.H, at[0] + 14, at[1]), applyH(e.H, at[0], at[1] + 14)];
    const sigs = est.map(sig);
    const samePlane = (i, j) => sigs[i].every((p, k) => Math.hypot(p[0] - sigs[j][k][0], p[1] - sigs[j][k][1]) < 2);
    let best = null;
    est.forEach((e, i) => {
      const members = est.map((f, j) => j).filter((j) => Math.hypot(est[j][0] - e[0], est[j][1] - e[1]) < 1.5);
      // count distinct planes in the cluster: a real corner is where several faces agree
      const planes = [];
      for (const j of members) if (!planes.some((k) => samePlane(j, k))) planes.push(j);
      const score = planes.length * 100 + members.length;
      if (!best || score > best.score) best = { score, members };
    });
    const pts = best.members.map((j) => est[j]);
    return [pts.reduce((s, p) => s + p[0], 0) / pts.length, pts.reduce((s, p) => s + p[1], 0) / pts.length];
  }

  /**
   * Find flat faces automatically. Sequential RANSAC on the correspondences:
   * the biggest set agreeing on one homography is a plane; remove it, repeat.
   */
  detectPlanes({ maxPlanes = 6, threshold = 1.6, minFraction = 0.03, rejectBackground = true, refineEdges = true } = {}) {
    const d = this.result; if (!d) throw new Error('capture first');
    const { width: PW, height: PH } = this.app.state.output;
    const corr = sampleCorrespondences(d, { stride: 3, max: 40000 });
    // fit in undistorted camera coordinates (lens distortion bends a face's map away from a homography)
    if (this.distortion) corr.cam = corr.cam.map((p) => this.undistort(p));
    let remaining = corr.cam.map((_, i) => i);
    const total = remaining.length;
    const planes = [];
    for (let k = 0; k < maxPlanes + 3 && remaining.length > total * minFraction; k++) {
      const cam = remaining.map((i) => corr.cam[i]), proj = remaining.map((i) => corr.proj[i]);
      const fit = ransacHomography(cam, proj, { threshold, iterations: 1500, seed: 11 + k, refine: false });
      if (!fit || fit.count < total * minFraction) break;
      const inl = remaining.filter((_, j) => fit.inliers[j]);
      remaining = remaining.filter((_, j) => !fit.inliers[j]);
      // polish H on (a sample of) its inliers: the homology edge refinement needs it exact
      // least squares on every inlier first (normalised DLT), then LM on a subsample
      const Hall = homographyDLT(inl.map((q) => corr.cam[q]), inl.map((q) => corr.proj[q])) || fit.H;
      const sub = inl.filter((_, k) => k % Math.max(1, Math.floor(inl.length / 4000)) === 0);
      const Hr = refineHomography(Hall, sub.map((q) => corr.cam[q]), sub.map((q) => corr.proj[q]), { maxIter: 20 });
      const plane = this._planeQuad(Hr, threshold * 1.6);
      if (!plane) continue;
      const border = plane.proj.reduce((n, [x, y]) => n + (x < 4 || y < 4 || x > PW - 4 || y > PH - 4 ? 1 : 0), 0);
      plane.background = border >= 2;
      plane.points = inl.length;
      planes.push(plane);
      if (planes.filter((p) => !p.background || !rejectBackground).length >= maxPlanes) break;
    }
    // shared edges from the homology of each pair of faces, then snap shared corners
    const all = planes.filter((p) => !(rejectBackground && p.background));
    this.sharedEdges = refineEdges ? refineSharedEdges(all) : 0;
    snapSharedCorners(all.map((p) => p.proj), 8);
    this.planes = planes;
    return { planes: all, rejected: planes.filter((p) => rejectBackground && p.background) };
  }

  _planeQuad(H, thr) {
    const d = this.result, W = d.width, Hh = d.height;
    const mask = new Uint8Array(W * Hh);
    const t2 = thr * thr;
    for (let i = 0; i < W * Hh; i++) {
      if (!d.valid[i]) continue;
      const [x, y] = this.undistort([(i % W) + 0.5, Math.floor(i / W) + 0.5]);
      const [u, v] = applyH(H, x, y);
      if ((u - d.x[i]) ** 2 + (v - d.y[i]) ** 2 < t2) mask[i] = 1;
    }
    // open (drop speckle), then close (fill the decode holes a real camera leaves)
    let m = dilate(erode(mask, W, Hh, 1), W, Hh, 1);
    m = erode(dilate(m, W, Hh, 2), W, Hh, 2);
    const comp = largestComponent(m, W, Hh);
    if (comp.size < 200) return null;
    m = comp.mask;
    const boundary = maskBoundary(m, W, Hh).map((p) => this.undistort(p)); // straight edges live in undistorted space
    const hull = convexHull(boundary);
    if (hull.length < 4) return null;
    let quad = orderQuad(maxAreaQuad(hull));
    quad = refineQuadEdges(quad, boundary, { band: 5, iterations: 3 });
    const proj = orderQuad(quad.map(([u, v]) => applyH(H, u, v)));
    if (!quadIsConvex(proj)) return null;
    // a real face fills most of its quad; slivers and grazing faces don't
    const qa = Math.abs(quad.reduce((acc, p, k) => { const q = quad[(k + 1) % 4]; return acc + p[0] * q[1] - q[0] * p[1]; }, 0) / 2);
    if (qa < 1 || comp.size / qa < 0.55) return null;
    return { cam: quad, camView: quad.map((p) => this.distortion ? distortPoint(p, this.distortion) : p), proj, H, area: comp.size };
  }

  /** Projector-space quad from four camera clicks (TL, TR, BR, BL in the camera image). */
  quadFromCameraClicks(points) {
    const cx = points.reduce((s, p) => s + p[0], 0) / points.length, cy = points.reduce((s, p) => s + p[1], 0) / points.length;
    const proj = points.map((p) => this.camToProjCorner(p, { toward: [cx, cy] }));
    if (proj.some((p) => !p)) return null;
    return proj;
  }

  /** Projector-space luminance coverage for display (where did decoding succeed?). */
  stats() {
    const d = this.result; if (!d) return null;
    return { valid: d.validCount, total: d.width * d.height, ms: d.ms, frames: d.plan.frames.length };
  }
}

// ------------------------------------------------------------------ shared edges
// Two flat faces A and B give camera→projector homographies H_A and H_B. The
// camera→camera map G = H_B⁻¹·H_A is a *planar homology*: it fixes every point
// of one line — the image of the line where the two planes meet — because
// those points lie on both planes. Its two equal eigenvalues λ make G − λI
// rank one, and the fixed line is that rank-one matrix's row space. So the
// shared edge comes out of tens of thousands of correspondences at once,
// instead of from a handful of boundary pixels.

function cubicRealRoots(a, b, c) {
  // λ³ + aλ² + bλ + c = 0  (returns real roots, plus the real part of a complex pair)
  const p = b - a * a / 3, q = (2 * a * a * a) / 27 - (a * b) / 3 + c;
  const disc = (q * q) / 4 + (p * p * p) / 27;
  if (disc > 0) {
    const s = Math.sqrt(disc), u = Math.cbrt(-q / 2 + s), v = Math.cbrt(-q / 2 - s);
    return [u + v - a / 3, -(u + v) / 2 - a / 3];
  }
  const r = 2 * Math.sqrt(-p / 3), phi = Math.acos(Math.max(-1, Math.min(1, (3 * q) / (p * r))));
  return [0, 1, 2].map((k) => r * Math.cos((phi - 2 * Math.PI * k) / 3) - a / 3);
}

export function homologyFixedLine(HA, HB) {
  const Bi = inv3(HB); if (!Bi) return null;
  let G = matmul(Bi, HA);
  const d = det3(G); if (!Number.isFinite(d) || Math.abs(d) < 1e-300) return null;
  const s = Math.cbrt(d); G = G.map((r) => r.map((v) => v / s));
  const tr = G[0][0] + G[1][1] + G[2][2];
  const minors = G[0][0] * G[1][1] - G[0][1] * G[1][0] + G[0][0] * G[2][2] - G[0][2] * G[2][0] + G[1][1] * G[2][2] - G[1][2] * G[2][1];
  let best = null;
  for (const lam of cubicRealRoots(-tr, minors, -1)) {
    const M = G.map((r, i) => r.map((v, j) => v - (i === j ? lam : 0)));
    const { S, V } = svd(M);
    const ratio = S[1] / Math.max(S[0], 1e-300);
    if (!best || ratio < best.ratio) best = { ratio, l: [V[0][0], V[1][0], V[2][0]] };
  }
  if (!best || best.ratio > 0.02) return null; // not a clean homology: the faces don't meet in view
  const [a, b, c] = best.l, n = Math.hypot(a, b);
  return { n: [a / n, b / n], c: c / n };
}

/** Replace quad edges that two faces share with their homology line; re-intersect corners. */
export function refineSharedEdges(planes, { agree = 1.2 } = {}) {
  const lineOf = (p, q) => { const dx = q[0] - p[0], dy = q[1] - p[1], L = Math.hypot(dx, dy) || 1; const n = [-dy / L, dx / L]; return { n, c: -(n[0] * p[0] + n[1] * p[1]) }; };
  const lines = planes.map((pl) => pl.cam.map((p, k) => lineOf(p, pl.cam[(k + 1) % 4])));
  let refined = 0;
  for (let i = 0; i < planes.length; i++) for (let j = i + 1; j < planes.length; j++) {
    const L = homologyFixedLine(planes[i].H, planes[j].H);
    if (!L) continue;
    // The homology line is exact in theory but its position error scales with
    // 1 / (how fast the two faces' maps diverge across the edge); with camera
    // and projector close together that can be several pixels. So only let it
    // replace an outline-fitted edge it agrees with to ~1 camera px — then it
    // removes the outline's noise without importing its own ill-conditioning.
    const near = (pl) => { for (let k = 0; k < 4; k++) { const a = pl.cam[k], b = pl.cam[(k + 1) % 4]; const da = Math.abs(L.n[0] * a[0] + L.n[1] * a[1] + L.c), db = Math.abs(L.n[0] * b[0] + L.n[1] * b[1] + L.c); if (da < agree && db < agree) return k; } return -1; };
    const ki = near(planes[i]), kj = near(planes[j]);
    if (ki < 0 || kj < 0) continue;
    lines[i][ki] = L; lines[j][kj] = L; refined++;
  }
  planes.forEach((pl, i) => {
    const q = [0, 1, 2, 3].map((k) => intersectLines(lines[i][(k + 3) % 4], lines[i][k]) || pl.cam[k]);
    pl.cam = q;
    pl.proj = orderQuad(q.map(([u, v]) => applyH(pl.H, u, v)));
  });
  return refined;
}

export function undistortPoint([x, y], { cx, cy, s, k1, k2 }) {
  const u = (x - cx) / s, v = (y - cy) / s, r2 = u * u + v * v, f = 1 + k1 * r2 + k2 * r2 * r2;
  return [cx + u * f * s, cy + v * f * s];
}
export function distortPoint([x, y], m) {
  // invert undistortPoint by fixed-point iteration (the map is close to identity)
  let p = [x, y];
  for (let i = 0; i < 12; i++) { const q = undistortPoint(p, m); p = [p[0] + (x - q[0]), p[1] + (y - q[1])]; }
  return p;
}

/** Average corners from different quads that are within tol px of each other. */
export function snapSharedCorners(quads, tol = 6) {
  const pts = [];
  quads.forEach((q, qi) => q.forEach((p, ci) => pts.push({ qi, ci, p })));
  const used = new Set();
  for (let a = 0; a < pts.length; a++) {
    if (used.has(a)) continue;
    const group = [a];
    for (let b = a + 1; b < pts.length; b++) if (!used.has(b) && pts[b].qi !== pts[a].qi && Math.hypot(pts[a].p[0] - pts[b].p[0], pts[a].p[1] - pts[b].p[1]) < tol) group.push(b);
    if (group.length < 2) continue;
    const mx = group.reduce((s, g) => s + pts[g].p[0], 0) / group.length, my = group.reduce((s, g) => s + pts[g].p[1], 0) / group.length;
    for (const g of group) { quads[pts[g].qi][pts[g].ci] = [mx, my]; used.add(g); }
  }
  return quads;
}
