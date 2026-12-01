// FACADE — planar homographies.
//
// A homography H is a 3×3 matrix that maps points of one plane to another
// under central projection (a projector or camera is a pinhole):
//
//     [x']   [h00 h01 h02] [x]          x' = (h00·x + h01·y + h02) / w
//     [y'] ~ [h10 h11 h12] [y]   i.e.   y' = (h10·x + h11·y + h12) / w
//     [w ]   [h20 h21 h22] [1]          w  =  h20·x + h21·y + h22
//
// The top-left 2×2 block is the linear part (rotation, scale, shear), the
// right column is translation, and the bottom row (h20, h21) is what makes it
// *projective*: it makes the divisor w vary across the image, so things
// further from the projector get compressed. That bottom row is exactly what
// an affine transform lacks (affine = bottom row fixed at [0 0 1]), which is
// why affine cannot keystone: it preserves parallel lines and equal spacing,
// and a rectangle seen at an angle has neither.
//
// H has 9 entries but is only defined up to scale, so 8 degrees of freedom.
// Each point correspondence gives 2 equations, so 4 corners pin it exactly.
// With more points (structured light gives thousands) we solve the
// over-determined system in the least-squares sense with the normalised DLT.

import { solve, svd, nullVector, inv3, matmul, levenbergMarquardt, rng } from './linalg.js';

/** Apply H to a point. Returns [x', y'] (NaN if the point maps to infinity). */
export function applyH(H, x, y) {
  const w = H[2][0] * x + H[2][1] * y + H[2][2];
  return [(H[0][0] * x + H[0][1] * y + H[0][2]) / w, (H[1][0] * x + H[1][1] * y + H[1][2]) / w];
}

export const invertH = (H) => normalizeH(inv3(H));

/** Scale so h22 = 1 (or the Frobenius norm is 1 if h22 ≈ 0). */
export function normalizeH(H) {
  if (!H) return null;
  const s = Math.abs(H[2][2]) > 1e-12 ? H[2][2] : Math.hypot(...H.flat());
  return H.map((r) => r.map((v) => v / s));
}

/**
 * Exact homography from 4 correspondences (src[i] -> dst[i]).
 * Fix h22 = 1 and solve the 8×8 linear system: for each pair,
 *   h00 x + h01 y + h02 − h20 x x' − h21 y x' = x'
 *   h10 x + h11 y + h12 − h20 x y' − h21 y y' = y'
 */
export function homographyFrom4(src, dst) {
  const A = [], b = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = src[i], [u, v] = dst[i];
    A.push([x, y, 1, 0, 0, 0, -x * u, -y * u]); b.push(u);
    A.push([0, 0, 0, x, y, 1, -x * v, -y * v]); b.push(v);
  }
  const h = solve(A, b);
  if (!h) return null;
  return [[h[0], h[1], h[2]], [h[3], h[4], h[5]], [h[6], h[7], 1]];
}

/** Unit square (0,0),(1,0),(1,1),(0,1) -> quad corners (TL, TR, BR, BL). */
export const squareToQuad = (quad) => homographyFrom4([[0, 0], [1, 0], [1, 1], [0, 1]], quad);
export const quadToSquare = (quad) => invertH(squareToQuad(quad));

/**
 * Hartley normalisation: translate points to their centroid and scale so the
 * mean distance from it is √2. Without this, the DLT matrix mixes entries of
 * ~1 with entries of ~10⁶ (pixel² terms) and the SVD loses precision.
 */
export function normalizationTransform(pts) {
  let cx = 0, cy = 0;
  for (const [x, y] of pts) { cx += x; cy += y; }
  cx /= pts.length; cy /= pts.length;
  let d = 0;
  for (const [x, y] of pts) d += Math.hypot(x - cx, y - cy);
  d /= pts.length;
  const s = d > 0 ? Math.SQRT2 / d : 1;
  return [[s, 0, -s * cx], [0, s, -s * cy], [0, 0, 1]];
}

/**
 * Normalised Direct Linear Transform for N ≥ 4 correspondences.
 * Builds the 2N×9 system A·h = 0 and takes the singular vector with the
 * smallest singular value: the h that best satisfies every equation at once.
 */
export function homographyDLT(src, dst, weights = null) {
  if (src.length < 4) return null;
  const Ts = normalizationTransform(src), Td = normalizationTransform(dst);
  const A = [];
  for (let i = 0; i < src.length; i++) {
    const [x, y] = applyH(Ts, src[i][0], src[i][1]);
    const [u, v] = applyH(Td, dst[i][0], dst[i][1]);
    const w = weights ? weights[i] : 1;
    A.push([-x * w, -y * w, -w, 0, 0, 0, u * x * w, u * y * w, u * w]);
    A.push([0, 0, 0, -x * w, -y * w, -w, v * x * w, v * y * w, v * w]);
  }
  const h = nullVector(A);
  const Hn = [[h[0], h[1], h[2]], [h[3], h[4], h[5]], [h[6], h[7], h[8]]];
  return normalizeH(matmul(matmul(inv3(Td), Hn), Ts));
}

/** Per-point forward transfer error |H·src − dst| in destination units. */
export function transferErrors(H, src, dst) {
  return src.map(([x, y], i) => { const [u, v] = applyH(H, x, y); return Math.hypot(u - dst[i][0], v - dst[i][1]); });
}

export function rms(errs) { return errs.length ? Math.sqrt(errs.reduce((s, e) => s + e * e, 0) / errs.length) : 0; }

/** Gold-standard-lite: refine the 8 free parameters by minimising transfer error. */
export function refineHomography(H0, src, dst, { maxIter = 30 } = {}) {
  const H = normalizeH(H0);
  const p0 = [H[0][0], H[0][1], H[0][2], H[1][0], H[1][1], H[1][2], H[2][0], H[2][1]];
  const toH = (p) => [[p[0], p[1], p[2]], [p[3], p[4], p[5]], [p[6], p[7], 1]];
  const res = (p) => {
    const Hp = toH(p), r = new Array(src.length * 2);
    for (let i = 0; i < src.length; i++) {
      const [u, v] = applyH(Hp, src[i][0], src[i][1]);
      r[2 * i] = u - dst[i][0]; r[2 * i + 1] = v - dst[i][1];
    }
    return r;
  };
  const { params } = levenbergMarquardt(res, p0, { maxIter, step: 1e-7 });
  return toH(params);
}

function collinear(a, b, c) {
  return Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) < 1e-6 * (1 + Math.abs(b[0] - a[0]) + Math.abs(c[1] - a[1]));
}

/**
 * RANSAC: repeatedly fit H to 4 random correspondences, count how many of the
 * others agree within `threshold`, keep the best, then re-fit to all inliers.
 * This is what makes structured-light decoding usable: a few percent of the
 * decoded pixels are always wrong (specular glints, shadow edges, the floor).
 */
export function ransacHomography(src, dst, { threshold = 2, iterations = 2000, confidence = 0.999, seed = 7, refine = true } = {}) {
  const n = src.length;
  if (n < 4) return null;
  const rand = rng(seed);
  let best = null, bestCount = 0;
  let maxIt = iterations;
  const thr2 = threshold * threshold;
  for (let it = 0; it < maxIt; it++) {
    const idx = new Set();
    while (idx.size < 4) idx.add(Math.floor(rand() * n));
    const [a, b, c, d] = [...idx];
    const s = [src[a], src[b], src[c], src[d]], t = [dst[a], dst[b], dst[c], dst[d]];
    if (collinear(s[0], s[1], s[2]) || collinear(s[0], s[1], s[3]) || collinear(s[0], s[2], s[3]) || collinear(s[1], s[2], s[3])) continue;
    const H = homographyFrom4(s, t);
    if (!H) continue;
    let count = 0;
    for (let i = 0; i < n; i++) {
      const [u, v] = applyH(H, src[i][0], src[i][1]);
      const du = u - dst[i][0], dv = v - dst[i][1];
      if (du * du + dv * dv < thr2) count++;
    }
    if (count > bestCount) {
      bestCount = count; best = H;
      const w = count / n;
      const need = Math.log(1 - confidence) / Math.log(Math.max(1e-12, 1 - w ** 4));
      maxIt = Math.min(iterations, Math.max(30, Math.ceil(need)));
    }
  }
  if (!best) return null;
  const inliers = new Uint8Array(n);
  const s2 = [], d2 = [];
  for (let i = 0; i < n; i++) {
    const [u, v] = applyH(best, src[i][0], src[i][1]);
    if ((u - dst[i][0]) ** 2 + (v - dst[i][1]) ** 2 < thr2) { inliers[i] = 1; s2.push(src[i]); d2.push(dst[i]); }
  }
  let H = homographyDLT(s2, d2) || best;
  if (refine && s2.length <= 4000) H = refineHomography(H, s2, d2);
  return { H, inliers, count: s2.length, rms: rms(transferErrors(H, s2, d2)) };
}

/**
 * Local area scale of the mapping at (x, y): |det J|. For the inverse of a
 * surface->projector homography this is "surface area per projector pixel";
 * its reciprocal is the projector pixel density, which is what makes a
 * keystoned surface brighter on its near side. Used for brightness uniformity.
 */
export function jacobianDet(H, x, y) {
  const w = H[2][0] * x + H[2][1] * y + H[2][2];
  const u = (H[0][0] * x + H[0][1] * y + H[0][2]) / w;
  const v = (H[1][0] * x + H[1][1] * y + H[1][2]) / w;
  const a = (H[0][0] - u * H[2][0]) / w, b = (H[0][1] - u * H[2][1]) / w;
  const c = (H[1][0] - v * H[2][0]) / w, d = (H[1][1] - v * H[2][1]) / w;
  return a * d - b * c;
}

/**
 * Explain a homography in words: where the bottom row puts the horizon
 * (the image of the line at infinity), and how much it keystones.
 */
export function describeH(H) {
  const [g, h, i] = H[2];
  const affine = Math.abs(g) < 1e-9 && Math.abs(h) < 1e-9;
  const det = H[0][0] * H[1][1] - H[0][1] * H[1][0];
  return {
    affine,
    perspectiveRow: [g, h],
    // Points where w = g·x + h·y + i = 0 map to infinity: the vanishing line.
    vanishingLine: affine ? null : { a: g, b: h, c: i },
    linearDet: det,
  };
}

/** Is a quad convex and non-self-intersecting? (Required for a valid mapping.) */
export function quadIsConvex(q) {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = q[i], b = q[(i + 1) % 4], c = q[(i + 2) % 4];
    const z = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
    if (Math.abs(z) < 1e-9) return false;
    const s = Math.sign(z);
    if (sign === 0) sign = s; else if (s !== sign) return false;
  }
  return true;
}

export { svd };
