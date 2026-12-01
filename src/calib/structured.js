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
import { ransacHomography, homographyDLT, applyH, quadIsConvex } from '../math/homography.js';
import { convexHull, maxAreaQuad, orderQuad, refineQuadEdges, maskBoundary, largestComponent, dilate, erode } from '../math/geometry2d.js';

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
      return res;
    } finally { this.busy = false; }
  }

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
    return applyH(H, at[0], at[1]);
  }

  /**
   * Find flat faces automatically. Sequential RANSAC on the correspondences:
   * the biggest set agreeing on one homography is a plane; remove it, repeat.
   */
  detectPlanes({ maxPlanes = 6, threshold = 1.6, minFraction = 0.03, rejectBackground = true } = {}) {
    const d = this.result; if (!d) throw new Error('capture first');
    const { width: PW, height: PH } = this.app.state.output;
    const corr = sampleCorrespondences(d, { stride: 3, max: 40000 });
    let remaining = corr.cam.map((_, i) => i);
    const total = remaining.length;
    const planes = [];
    for (let k = 0; k < maxPlanes + 3 && remaining.length > total * minFraction; k++) {
      const cam = remaining.map((i) => corr.cam[i]), proj = remaining.map((i) => corr.proj[i]);
      const fit = ransacHomography(cam, proj, { threshold, iterations: 1500, seed: 11 + k, refine: false });
      if (!fit || fit.count < total * minFraction) break;
      const inl = remaining.filter((_, j) => fit.inliers[j]);
      remaining = remaining.filter((_, j) => !fit.inliers[j]);
      const plane = this._planeQuad(fit.H, threshold * 1.6);
      if (!plane) continue;
      const border = plane.proj.reduce((n, [x, y]) => n + (x < 4 || y < 4 || x > PW - 4 || y > PH - 4 ? 1 : 0), 0);
      plane.background = border >= 2;
      plane.points = inl.length;
      planes.push(plane);
      if (planes.filter((p) => !p.background || !rejectBackground).length >= maxPlanes) break;
    }
    // make shared corners coincide so seams between faces close exactly
    const all = planes.filter((p) => !(rejectBackground && p.background));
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
      const x = (i % W) + 0.5, y = Math.floor(i / W) + 0.5;
      const [u, v] = applyH(H, x, y);
      if ((u - d.x[i]) ** 2 + (v - d.y[i]) ** 2 < t2) mask[i] = 1;
    }
    let m = dilate(erode(mask, W, Hh, 1), W, Hh, 1);
    const comp = largestComponent(m, W, Hh);
    if (comp.size < 200) return null;
    m = comp.mask;
    const boundary = maskBoundary(m, W, Hh);
    const hull = convexHull(boundary);
    if (hull.length < 4) return null;
    let quad = orderQuad(maxAreaQuad(hull));
    quad = refineQuadEdges(quad, boundary, { band: 5, iterations: 3 });
    const proj = orderQuad(quad.map(([u, v]) => applyH(H, u, v)));
    if (!quadIsConvex(proj)) return null;
    return { cam: quad, proj, H, area: comp.size };
  }

  /** Projector-space quad from four camera clicks (TL, TR, BR, BL in the camera image). */
  quadFromCameraClicks(points) {
    const proj = points.map(([u, v]) => this.camToProj(u, v));
    if (proj.some((p) => !p)) return null;
    return proj;
  }

  /** Projector-space luminance coverage for display (where did decoding succeed?). */
  stats() {
    const d = this.result; if (!d) return null;
    return { valid: d.validCount, total: d.width * d.height, ms: d.ms, frames: d.plan.frames.length };
  }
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
