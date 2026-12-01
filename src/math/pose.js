// FACADE — projector pose: "a projector is a camera running backwards".
//
// A pinhole camera maps a 3D point X to a pixel u by  u ~ K [R | t] X.
// A projector is the same optics with the light going the other way, so the
// same 3×4 matrix tells us which projector pixel lands on which 3D point. If
// we know P = K[R|t] for the projector and have a 3D model of the object, we
// can render the model *from the projector's point of view* and every face,
// bevel and recess lands exactly on its physical counterpart.
//
// Conventions (OpenCV-style): camera frame x right, y down, z forward.
// Pixel coordinates are continuous with pixel i covering [i, i+1), so the
// centre of pixel 0 is 0.5 (GL convention; subtract 0.5 for OpenCV).
// Intrinsics are K = [fx, fy, cx, cy] (zero skew).

import {
  matmul, transpose, inv3, det3, svd, nullVector, rq3, rodrigues, rotationToRodrigues,
  orthonormalize, levenbergMarquardt, sub, cross, normalize, norm, dot, matvec, rng,
} from './linalg.js';

export const Kmat = ([fx, fy, cx, cy]) => [[fx, 0, cx], [0, fy, cy], [0, 0, 1]];

export function projectPoint(K, R, t, X) {
  const xc = R[0][0] * X[0] + R[0][1] * X[1] + R[0][2] * X[2] + t[0];
  const yc = R[1][0] * X[0] + R[1][1] * X[1] + R[1][2] * X[2] + t[1];
  const zc = R[2][0] * X[0] + R[2][1] * X[1] + R[2][2] * X[2] + t[2];
  return [K[0] * xc / zc + K[2], K[1] * yc / zc + K[3], zc];
}

export function reprojectionErrors(K, R, t, p3, p2) {
  return p3.map((X, i) => { const [u, v] = projectPoint(K, R, t, X); return Math.hypot(u - p2[i][0], v - p2[i][1]); });
}

const rmsOf = (e) => Math.sqrt(e.reduce((s, x) => s + x * x, 0) / Math.max(1, e.length));

/** Projector intrinsics from the spec sheet: throw ratio = distance / image width. */
export function intrinsicsFromThrow({ width, height, throwRatio = 1.0, shift = 0.5, shiftX = 0 }) {
  const f = width * throwRatio;
  return [f, f, width / 2 + shiftX * width, height / 2 + shift * height];
}

function centroid(pts) {
  const c = new Array(pts[0].length).fill(0);
  for (const p of pts) for (let i = 0; i < c.length; i++) c[i] += p[i];
  return c.map((v) => v / pts.length);
}

/** Planarity test: smallest principal extent relative to the largest. */
export function planarity(p3) {
  const c = centroid(p3);
  const { S, V } = svd(p3.map((p) => sub(p, c)));
  return { ratio: S[2] / Math.max(S[0], 1e-12), normal: [V[0][2], V[1][2], V[2][2]], axes: [[V[0][0], V[1][0], V[2][0]], [V[0][1], V[1][1], V[2][1]]], centroid: c };
}

/**
 * Normalised DLT for the full 3×4 projection matrix from ≥ 6 non-coplanar
 * 3D↔2D correspondences. Each pair gives two rows of A·p = 0; the solution is
 * the right singular vector with the smallest singular value.
 */
export function dltProjection(p3, p2) {
  const c2 = centroid(p2), c3 = centroid(p3);
  const d2 = p2.reduce((s, p) => s + Math.hypot(p[0] - c2[0], p[1] - c2[1]), 0) / p2.length;
  const d3 = p3.reduce((s, p) => s + Math.hypot(p[0] - c3[0], p[1] - c3[1], p[2] - c3[2]), 0) / p3.length;
  const s2 = Math.SQRT2 / d2, s3 = Math.sqrt(3) / d3;
  const T = [[s2, 0, -s2 * c2[0]], [0, s2, -s2 * c2[1]], [0, 0, 1]];
  const U = [[s3, 0, 0, -s3 * c3[0]], [0, s3, 0, -s3 * c3[1]], [0, 0, s3, -s3 * c3[2]], [0, 0, 0, 1]];
  const A = [];
  for (let i = 0; i < p3.length; i++) {
    const X = [(p3[i][0] - c3[0]) * s3, (p3[i][1] - c3[1]) * s3, (p3[i][2] - c3[2]) * s3, 1];
    const u = (p2[i][0] - c2[0]) * s2, v = (p2[i][1] - c2[1]) * s2;
    A.push([...X, 0, 0, 0, 0, ...X.map((x) => -u * x)]);
    A.push([0, 0, 0, 0, ...X, ...X.map((x) => -v * x)]);
  }
  const p = nullVector(A);
  const Pn = [p.slice(0, 4), p.slice(4, 8), p.slice(8, 12)];
  return matmul(matmul(inv3(T), Pn), U);
}

/** Split P = K[R|t] (RQ on the left 3×3 block). */
export function decomposeProjection(P) {
  let M = P.map((r) => r.slice(0, 3));
  let p4 = P.map((r) => r[3]);
  if (det3(M) < 0) { M = M.map((r) => r.map((v) => -v)); p4 = p4.map((v) => -v); }
  const { K, R } = rq3(M);
  const s = K[2][2];
  const Kn = K.map((r) => r.map((v) => v / s));
  const t = matvec(inv3(K), p4);
  return { K: [Kn[0][0], Kn[1][1], Kn[0][2], Kn[1][2]], skew: Kn[0][1], R, t };
}

/** Pose from ≥ 4 coplanar points with known intrinsics (homography decomposition). */
export function planarPose(K, p3, p2) {
  const pl = planarity(p3);
  const [e1, e2] = pl.axes;
  const C = pl.centroid;
  const ab = p3.map((X) => { const d = sub(X, C); return [dot(d, e1), dot(d, e2)]; });
  const Ki = inv3(Kmat(K));
  const nrm = p2.map(([u, v]) => { const q = matvec(Ki, [u, v, 1]); return [q[0] / q[2], q[1] / q[2]]; });
  // inline normalised DLT (avoid circular import with homography.js)
  const A = [];
  for (let i = 0; i < ab.length; i++) {
    const [x, y] = ab[i], [u, v] = nrm[i];
    A.push([-x, -y, -1, 0, 0, 0, u * x, u * y, u]);
    A.push([0, 0, 0, -x, -y, -1, v * x, v * y, v]);
  }
  const h = nullVector(A);
  let h1 = [h[0], h[3], h[6]], h2 = [h[1], h[4], h[7]], h3 = [h[2], h[5], h[8]];
  let lam = 2 / (norm(h1) + norm(h2));
  if (h3[2] * lam < 0) lam = -lam;
  const c1 = h1.map((v) => v * lam), c2 = h2.map((v) => v * lam), tc = h3.map((v) => v * lam);
  const c3 = cross(c1, c2);
  const e3 = cross(e1, e2);
  const Rcols = [c1, c2, c3];
  const E = [e1, e2, e3];
  // R · [e1 e2 e3] = [c1 c2 c3]  ->  R = [c1 c2 c3] · [e1 e2 e3]ᵀ
  let R = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) R[i][j] += Rcols[k][i] * E[k][j];
  R = orthonormalize(R);
  const t = sub(tc, matvec(R, C));
  return { R, t };
}

function packPose(R, t) { return [...rotationToRodrigues(R), ...t]; }

/**
 * Full projector calibration from 3D↔2D correspondences.
 *   - ≥ 6 non-coplanar points: DLT for everything, then Levenberg–Marquardt.
 *   - coplanar, or `fixIntrinsics`: needs a guess of K (from the throw ratio);
 *     pose from homography decomposition, then LM (optionally refining focal).
 * Options: fixPrincipal (keep cx, cy), fixAspect (fx = fy, true for projectors).
 */
export function calibrateProjector(p3, p2, opts = {}) {
  const { width = 1920, height = 1080, guessK = null, fixPrincipal = false, fixAspect = true, fixIntrinsics = false } = opts;
  const n = p3.length;
  if (n < 4) throw new Error('need at least 4 correspondences');
  const pl = planarity(p3);
  const coplanar = pl.ratio < 0.02;
  let K, R, t, method;
  const K0 = guessK || intrinsicsFromThrow({ width, height });

  if (!coplanar && n >= 6 && !fixIntrinsics) {
    const d = decomposeProjection(dltProjection(p3, p2));
    K = d.K; R = d.R; t = d.t; method = 'dlt';
    if (fixAspect) { const f = (K[0] + K[1]) / 2; K = [f, f, K[2], K[3]]; }
    if (fixPrincipal) K = [K[0], K[1], K0[2], K0[3]];
  } else {
    K = K0.slice();
    if (coplanar) { ({ R, t } = planarPose(K, p3, p2)); method = 'planar'; }
    else if (n >= 6) {
      const d = decomposeProjection(dltProjection(p3, p2));
      R = d.R; t = d.t; method = 'dlt-fixedK';
    } else { ({ R, t } = multiStartPose(K, p3, p2)); method = 'multistart'; }
  }

  // Parameterise what is free.
  const refineFocal = !fixIntrinsics;
  const refinePrincipal = !fixIntrinsics && !fixPrincipal && !coplanar && n >= 6;
  const build = (p) => {
    let i = 0;
    let fx = K[0], fy = K[1], cx = K[2], cy = K[3];
    if (refineFocal) { if (fixAspect) { fx = fy = p[i++]; } else { fx = p[i++]; fy = p[i++]; } }
    if (refinePrincipal) { cx = p[i++]; cy = p[i++]; }
    const Rr = rodrigues([p[i], p[i + 1], p[i + 2]]);
    const tt = [p[i + 3], p[i + 4], p[i + 5]];
    return { K: [fx, fy, cx, cy], R: Rr, t: tt };
  };
  const p0 = [];
  if (refineFocal) { if (fixAspect) p0.push((K[0] + K[1]) / 2); else p0.push(K[0], K[1]); }
  if (refinePrincipal) p0.push(K[2], K[3]);
  p0.push(...packPose(R, t));
  const residual = (p) => {
    const s = build(p), r = [];
    for (let k = 0; k < n; k++) { const [u, v] = projectPoint(s.K, s.R, s.t, p3[k]); r.push(u - p2[k][0], v - p2[k][1]); }
    return r;
  };
  const { params } = levenbergMarquardt(residual, p0, { maxIter: 200 });
  const sol = build(params);
  const errors = reprojectionErrors(sol.K, sol.R, sol.t, p3, p2);
  return { ...sol, errors, rms: rmsOf(errors), method, coplanar };
}

/**
 * RANSAC over minimal 6-point DLT solutions, then the full LM solve on the
 * consensus set. One mis-click (a corner taken from the wrong side of an
 * edge) can be off by 100 px; least squares would smear that over every
 * other point, and a median-based test is fooled because the outlier
 * inflates the median. Consensus is not.
 */
export function calibrateProjectorRobust(p3, p2, opts = {}) {
  const n = p3.length;
  const all = p3.map((_, i) => i);
  if (n < 8) return { ...calibrateProjector(p3, p2, opts), inliers: all, outliers: [] };
  const thr = opts.threshold ?? 4;
  const rand = rng(opts.seed ?? 17);
  let best = null;
  for (let it = 0; it < (opts.iterations ?? 500); it++) {
    const idx = new Set(); while (idx.size < 6) idx.add(Math.floor(rand() * n));
    const s = [...idx];
    const q3 = s.map((i) => p3[i]);
    if (planarity(q3).ratio < 0.04) continue;
    let d;
    try { d = decomposeProjection(dltProjection(q3, s.map((i) => p2[i]))); } catch { continue; }
    if (!d.K.every(Number.isFinite) || d.K[0] <= 0) continue;
    const err = reprojectionErrors(d.K, d.R, d.t, p3, p2);
    const inl = all.filter((i) => err[i] < thr);
    const cost = inl.reduce((a, i) => a + err[i], 0);
    if (!best || inl.length > best.inl.length || (inl.length === best.inl.length && cost < best.cost)) best = { inl, cost };
  }
  const use = best && best.inl.length >= 6 ? best.inl : all;
  let sol = calibrateProjector(use.map((i) => p3[i]), use.map((i) => p2[i]), opts);
  // final consensus with the refined pose (may re-admit points the minimal fits were too noisy for)
  const err = reprojectionErrors(sol.K, sol.R, sol.t, p3, p2);
  const med = use.map((i) => err[i]).sort((a, b) => a - b)[Math.floor(use.length / 2)];
  const inliers = all.filter((i) => err[i] < Math.max(1.5, 5 * med));
  if (inliers.length !== use.length && inliers.length >= 6) sol = calibrateProjector(inliers.map((i) => p3[i]), inliers.map((i) => p2[i]), opts);
  return { ...sol, inliers, outliers: all.filter((i) => !inliers.includes(i)) };
}

/** For 4–5 non-coplanar points with known K: try a ring of initial poses. */
function multiStartPose(K, p3, p2) {
  const c = centroid(p3);
  const spread = Math.max(...p3.map((p) => norm(sub(p, c)))) || 1;
  const d = spread * K[0] / 400;
  let best = null;
  for (let a = 0; a < 8; a++) for (const el of [-0.4, 0, 0.4]) {
    const az = (a / 8) * Math.PI * 2;
    const eye = [c[0] + d * Math.sin(az) * Math.cos(el), c[1] + d * Math.sin(el), c[2] + d * Math.cos(az) * Math.cos(el)];
    const { R, t } = lookAtCV(eye, c, [0, 1, 0]);
    const residual = (p) => {
      const Rr = rodrigues(p.slice(0, 3)), tt = p.slice(3);
      return p3.flatMap((X, k) => { const [u, v] = projectPoint(K, Rr, tt, X); return [u - p2[k][0], v - p2[k][1]]; });
    };
    const { params, cost } = levenbergMarquardt(residual, packPose(R, t), { maxIter: 80 });
    const tt = params.slice(3), Rr = rodrigues(params.slice(0, 3));
    const inFront = p3.every((X) => projectPoint(K, Rr, tt, X)[2] > 0);
    if (inFront && (!best || cost < best.cost)) best = { cost, R: Rr, t: tt };
  }
  return best;
}

/** OpenCV-convention extrinsics for a camera at `eye` looking at `target`. World up is +Y. */
export function lookAtCV(eye, target, up = [0, 1, 0]) {
  const z = normalize(sub(target, eye));
  let x = normalize(cross(z, up));
  if (!Number.isFinite(x[0])) x = [1, 0, 0];
  const y = cross(z, x); // y points "down" in image terms when up is +Y
  const R = [x, y, z];
  const t = matvec(R, eye).map((v) => -v);
  return { R, t };
}

/** Camera centre in world coordinates: C = −Rᵀ t. */
export const cameraCenter = (R, t) => matvec(transpose(R), t).map((v) => -v);

/**
 * OpenGL projection matrix (row-major 16) reproducing the pinhole model with
 * an off-centre principal point. Projectors almost always have lens shift
 * (the image sits above the lens axis), which a symmetric frustum cannot model.
 */
export function glProjection([fx, fy, cx, cy], width, height, near = 0.05, far = 50) {
  return [
    2 * fx / width, 0, 1 - 2 * cx / width, 0,
    0, 2 * fy / height, 2 * cy / height - 1, 0,
    0, 0, -(far + near) / (far - near), -2 * far * near / (far - near),
    0, 0, -1, 0,
  ];
}

/** World->GL-camera view matrix (row-major 16): flip y and z of the CV frame. */
export function glView(R, t) {
  return [
    R[0][0], R[0][1], R[0][2], t[0],
    -R[1][0], -R[1][1], -R[1][2], -t[1],
    -R[2][0], -R[2][1], -R[2][2], -t[2],
    0, 0, 0, 1,
  ];
}

/** Field of view (degrees) and lens shift fractions, for display. */
export function describeIntrinsics([fx, fy, cx, cy], width, height) {
  return {
    hfov: 2 * Math.atan(width / (2 * fx)) * 180 / Math.PI,
    vfov: 2 * Math.atan(height / (2 * fy)) * 180 / Math.PI,
    throwRatio: fx / width,
    shiftX: (cx - width / 2) / width,
    shiftY: (cy - height / 2) / height,
  };
}

export { rodrigues, rotationToRodrigues };
