// FACADE — "fold": infer the 3D layout of detected quads.
//
// A flat rectangular face seen by a pinhole (the projector) gives a
// homography H from the unit square to its corners. With intrinsics K,
//     K⁻¹ H  ~  [ U  V  O ]
// where O is the face's corner in projector coordinates and U, V its edge
// vectors — up to one unknown scale per face. Faces that share a corner share
// a projector ray, which fixes their relative scale. One global scale (a
// measured width) makes it metric. The result: 3D frames for every face, in
// one coordinate system, so world-space content flows continuously across
// the folds of the object.

import { squareToQuad } from '../math/homography.js';
import { inv3, matvec, norm, sub, cross, normalize, dot } from '../math/linalg.js';
import { Kmat } from '../math/pose.js';

/**
 * Single-view focal length from rectangles: for a rectangle, K⁻¹h₁ ⟂ K⁻¹h₂.
 * With square pixels and a known principal point that is one equation in f.
 */
export function focalFromRectangles(quads, [cx, cy], width) {
  const fs = [];
  for (const q of quads) {
    const H = squareToQuad(q);
    const x1 = H[0][0] - cx * H[2][0], y1 = H[1][0] - cy * H[2][0], c1 = H[2][0];
    const x2 = H[0][1] - cx * H[2][1], y2 = H[1][1] - cy * H[2][1], c2 = H[2][1];
    const f2 = -(x1 * x2 + y1 * y2) / (c1 * c2);
    if (Number.isFinite(f2) && f2 > 0) { const f = Math.sqrt(f2); if (f > 0.3 * width && f < 5 * width) fs.push(f); }
  }
  if (!fs.length) return null;
  fs.sort((a, b) => a - b);
  return fs[Math.floor(fs.length / 2)];
}

export function foldQuads(quads, K0, { referenceWidth = 1.0, tol = 8, estimateFocal = true, width = 1920 } = {}) {
  let K = K0;
  const fEst = estimateFocal ? focalFromRectangles(quads, [K0[2], K0[3]], width) : null;
  if (fEst) K = [fEst, fEst, K0[2], K0[3]];
  const Ki = inv3(Kmat(K));
  const faces = quads.map((q) => {
    const H = squareToQuad(q);
    const M = [0, 1, 2].map((r) => [0, 1, 2].map((c) => H[r][c]));
    const col = (c) => matvec(Ki, [M[0][c], M[1][c], M[2][c]]);
    let c1 = col(0), c2 = col(1), c3 = col(2);
    if (c3[2] < 0) { c1 = c1.map((v) => -v); c2 = c2.map((v) => -v); c3 = c3.map((v) => -v); }
    return { q, c1, c2, c3, scale: null, orthogonality: Math.abs(dot(normalize(c1), normalize(c2))) };
  });
  const point = (f, s, t) => f.c3.map((v, i) => (v + s * f.c1[i] + t * f.c2[i]) * f.scale);
  const cornerST = [[0, 0], [1, 0], [1, 1], [0, 1]];
  if (!faces.length) return [];
  faces[0].scale = 1;
  const queue = [0];
  while (queue.length) {
    const a = faces[queue.shift()];
    faces.forEach((b) => {
      if (b.scale !== null) return;
      for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) {
        if (Math.hypot(a.q[i][0] - b.q[j][0], a.q[i][1] - b.q[j][1]) > tol) continue;
        const Pa = point(a, ...cornerST[i]);
        b.scale = 1;
        const Pb = point(b, ...cornerST[j]);
        b.scale = norm(Pa) / norm(Pb);
        queue.push(faces.indexOf(b));
        return;
      }
    });
  }
  faces.forEach((f) => { if (f.scale === null) f.scale = 1; });
  // metric scale: widest face = referenceWidth
  const widths = faces.map((f) => norm(f.c1) * f.scale);
  const k = referenceWidth / Math.max(...widths);
  faces.forEach((f) => { f.scale *= k; });
  // projector camera coords (x right, y down, z forward) -> world (y up, z toward the projector)
  const toWorld = (p) => [p[0], -p[1], -p[2]];
  const frames = faces.map((f) => {
    const O = toWorld(point(f, 0, 0));
    const U = sub(toWorld(point(f, 1, 0)), O), V = sub(toWorld(point(f, 0, 1)), O);
    return { origin: O, u: U, v: V };
  });
  // recentre: lowest point at y = 0, centroid at x = z = 0
  const all = frames.flatMap((f) => [f.origin, f.origin.map((v, i) => v + f.u[i] + f.v[i])]);
  const minY = Math.min(...all.map((p) => p[1]));
  const cx = all.reduce((s, p) => s + p[0], 0) / all.length, cz = all.reduce((s, p) => s + p[2], 0) / all.length;
  frames.forEach((f) => { f.origin = [f.origin[0] - cx, f.origin[1] - minY, f.origin[2] - cz]; });
  return frames.map((f, i) => ({ ...f, normal: normalize(cross(f.v, f.u)), orthogonality: faces[i].orthogonality, focal: K[0], focalEstimated: !!fEst }));
}
