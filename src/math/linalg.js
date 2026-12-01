// FACADE — small dense linear algebra.
// Matrices are arrays of rows (number[][]). Everything here is sized for
// calibration problems (≤ a few hundred rows, ≤ 16 columns), so clarity wins
// over raw speed. No dependencies.

export const identity = (n) => Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? 1 : 0)));
export const zeros = (r, c) => Array.from({ length: r }, () => new Array(c).fill(0));
export const clone = (A) => A.map((r) => r.slice());
export const transpose = (A) => A[0].map((_, j) => A.map((r) => r[j]));

export function matmul(A, B) {
  const n = A.length, m = B[0].length, k = B.length;
  const C = zeros(n, m);
  for (let i = 0; i < n; i++) for (let p = 0; p < k; p++) {
    const a = A[i][p]; if (a === 0) continue;
    const Bp = B[p], Ci = C[i];
    for (let j = 0; j < m; j++) Ci[j] += a * Bp[j];
  }
  return C;
}

export const matvec = (A, v) => A.map((r) => r.reduce((s, a, j) => s + a * v[j], 0));
export const dot = (a, b) => a.reduce((s, x, i) => s + x * b[i], 0);
export const norm = (a) => Math.sqrt(dot(a, a));
export const sub = (a, b) => a.map((x, i) => x - b[i]);
export const add = (a, b) => a.map((x, i) => x + b[i]);
export const scale = (a, s) => a.map((x) => x * s);
export const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const normalize = (a) => { const n = norm(a) || 1; return a.map((x) => x / n); };

/** Solve A x = b with Gaussian elimination + partial pivoting. Returns null if singular. */
export function solve(A, b) {
  const n = A.length;
  const M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c, best = Math.abs(M[c][c]);
    for (let r = c + 1; r < n; r++) { const v = Math.abs(M[r][c]); if (v > best) { best = v; p = r; } }
    if (best < 1e-300) return null;
    if (p !== c) [M[p], M[c]] = [M[c], M[p]];
    const piv = M[c][c];
    for (let r = c + 1; r < n; r++) {
      const f = M[r][c] / piv; if (f === 0) continue;
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  const x = new Array(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = M[r][n];
    for (let k = r + 1; k < n; k++) s -= M[r][k] * x[k];
    x[r] = s / M[r][r];
  }
  return x.every(Number.isFinite) ? x : null;
}

/**
 * Singular value decomposition by one-sided Jacobi (Hestenes).
 * Works for any m×n (rows are zero-padded when m < n so that the null space
 * appears as a zero-norm column). Returns { U, S, V } with S descending,
 * A ≈ U·diag(S)·Vᵀ. For calibration we mostly need V's last column: the unit
 * vector x minimising |A x|, i.e. the least-squares null vector.
 */
export function svd(A) {
  const m0 = A.length, n = A[0].length;
  const m = Math.max(m0, n);
  const U = Array.from({ length: m }, (_, i) => (i < m0 ? Float64Array.from(A[i]) : new Float64Array(n)));
  const V = identity(n).map((r) => Float64Array.from(r));
  for (let sweep = 0; sweep < 80; sweep++) {
    let rotated = false;
    for (let p = 0; p < n - 1; p++) for (let q = p + 1; q < n; q++) {
      let alpha = 0, beta = 0, gamma = 0;
      for (let i = 0; i < m; i++) { const up = U[i][p], uq = U[i][q]; alpha += up * up; beta += uq * uq; gamma += up * uq; }
      if (gamma === 0 || Math.abs(gamma) <= 1e-15 * Math.sqrt(alpha * beta)) continue;
      rotated = true;
      const zeta = (beta - alpha) / (2 * gamma);
      const t = (zeta >= 0 ? 1 : -1) / (Math.abs(zeta) + Math.sqrt(1 + zeta * zeta));
      const c = 1 / Math.sqrt(1 + t * t), s = c * t;
      for (let i = 0; i < m; i++) { const up = U[i][p], uq = U[i][q]; U[i][p] = c * up - s * uq; U[i][q] = s * up + c * uq; }
      for (let i = 0; i < n; i++) { const vp = V[i][p], vq = V[i][q]; V[i][p] = c * vp - s * vq; V[i][q] = s * vp + c * vq; }
    }
    if (!rotated) break;
  }
  const S = new Array(n);
  for (let j = 0; j < n; j++) { let s = 0; for (let i = 0; i < m; i++) s += U[i][j] * U[i][j]; S[j] = Math.sqrt(s); }
  const order = S.map((s, j) => j).sort((a, b) => S[b] - S[a]);
  const Ssorted = order.map((j) => S[j]);
  const Vs = V.map((row) => order.map((j) => row[j]));
  const Us = Array.from({ length: m0 }, (_, i) => order.map((j) => (S[j] > 1e-300 ? U[i][j] / S[j] : 0)));
  return { U: Us, S: Ssorted, V: Vs };
}

/** Unit vector x minimising |A x| (last right singular vector). */
export function nullVector(A) {
  const { V } = svd(A);
  return V.map((r) => r[r.length - 1]);
}

// ---------- 3×3 helpers ----------
export function det3(M) {
  return M[0][0] * (M[1][1] * M[2][2] - M[1][2] * M[2][1])
       - M[0][1] * (M[1][0] * M[2][2] - M[1][2] * M[2][0])
       + M[0][2] * (M[1][0] * M[2][1] - M[1][1] * M[2][0]);
}

export function inv3(M) {
  const d = det3(M);
  if (Math.abs(d) < 1e-300) return null;
  const [[a, b, c], [e, f, g], [h, i, j]] = M;
  return [
    [(f * j - g * i) / d, (c * i - b * j) / d, (b * g - c * f) / d],
    [(g * h - e * j) / d, (a * j - c * h) / d, (c * e - a * g) / d],
    [(e * i - f * h) / d, (b * h - a * i) / d, (a * f - b * e) / d],
  ];
}

/**
 * RQ decomposition of a 3×3 matrix by Givens rotations: M = K·R with K upper
 * triangular (positive diagonal) and R orthonormal. This is how a camera (or
 * projector) matrix P = K[R|t] is split into intrinsics and rotation.
 */
export function rq3(M0) {
  let M = clone(M0);
  const givens = (Q) => { M = matmul(M, Q); return Q; };
  let r = Math.hypot(M[2][1], M[2][2]);
  const Qx = givens(r < 1e-300 ? identity(3) : (() => { const c = M[2][2] / r, s = -M[2][1] / r; return [[1, 0, 0], [0, c, -s], [0, s, c]]; })());
  r = Math.hypot(M[2][0], M[2][2]);
  const Qy = givens(r < 1e-300 ? identity(3) : (() => { const c = M[2][2] / r, s = M[2][0] / r; return [[c, 0, s], [0, 1, 0], [-s, 0, c]]; })());
  r = Math.hypot(M[1][0], M[1][1]);
  const Qz = givens(r < 1e-300 ? identity(3) : (() => { const c = M[1][1] / r, s = -M[1][0] / r; return [[c, -s, 0], [s, c, 0], [0, 0, 1]]; })());
  let K = M;
  let R = matmul(matmul(transpose(Qz), transpose(Qy)), transpose(Qx));
  // Force a positive diagonal on K:  K·D·D·R with D = diag(±1).
  const D = [0, 1, 2].map((i) => (K[i][i] < 0 ? -1 : 1));
  K = K.map((row) => row.map((v, j) => v * D[j]));
  R = R.map((row, i) => row.map((v) => v * D[i]));
  return { K, R };
}

// ---------- rotations ----------
export function rodrigues(rv) {
  const th = norm(rv);
  if (th < 1e-12) return [[1, -rv[2], rv[1]], [rv[2], 1, -rv[0]], [-rv[1], rv[0], 1]];
  const [x, y, z] = rv.map((v) => v / th);
  const c = Math.cos(th), s = Math.sin(th), C = 1 - c;
  return [
    [c + x * x * C, x * y * C - z * s, x * z * C + y * s],
    [y * x * C + z * s, c + y * y * C, y * z * C - x * s],
    [z * x * C - y * s, z * y * C + x * s, c + z * z * C],
  ];
}

export function rotationToRodrigues(R) {
  const tr = R[0][0] + R[1][1] + R[2][2];
  const cos = Math.min(1, Math.max(-1, (tr - 1) / 2));
  const th = Math.acos(cos);
  if (th < 1e-9) return [0, 0, 0];
  if (Math.PI - th < 1e-6) {
    // near 180°: axis from the diagonal
    const x = Math.sqrt(Math.max(0, (R[0][0] + 1) / 2));
    const y = Math.sqrt(Math.max(0, (R[1][1] + 1) / 2)) * (R[0][1] >= 0 ? 1 : -1);
    const z = Math.sqrt(Math.max(0, (R[2][2] + 1) / 2)) * (R[0][2] >= 0 ? 1 : -1);
    return normalize([x, y, z]).map((v) => v * th);
  }
  const k = th / (2 * Math.sin(th));
  return [(R[2][1] - R[1][2]) * k, (R[0][2] - R[2][0]) * k, (R[1][0] - R[0][1]) * k];
}

/** Nearest rotation matrix (polar decomposition via SVD). */
export function orthonormalize(M) {
  const { U, V } = svd(M);
  let R = matmul(U, transpose(V));
  if (det3(R) < 0) { const U2 = U.map((r) => [r[0], r[1], -r[2]]); R = matmul(U2, transpose(V)); }
  return R;
}

// ---------- optimisation ----------
/**
 * Levenberg–Marquardt with a forward-difference Jacobian.
 * residual(params) -> number[]; returns { params, cost, iterations }.
 */
export function levenbergMarquardt(residual, p0, { maxIter = 100, tol = 1e-12, lambda = 1e-3, step = 1e-6 } = {}) {
  let p = p0.slice();
  let r = residual(p);
  let cost = dot(r, r);
  const n = p.length;
  let it = 0;
  for (; it < maxIter; it++) {
    const J = r.map(() => new Array(n));
    for (let j = 0; j < n; j++) {
      const h = step * Math.max(1, Math.abs(p[j]));
      const pj = p.slice(); pj[j] += h;
      const rj = residual(pj);
      for (let i = 0; i < r.length; i++) J[i][j] = (rj[i] - r[i]) / h;
    }
    const JtJ = zeros(n, n), Jtr = new Array(n).fill(0);
    for (let i = 0; i < r.length; i++) {
      const Ji = J[i];
      for (let a = 0; a < n; a++) {
        Jtr[a] += Ji[a] * r[i];
        for (let b = a; b < n; b++) JtJ[a][b] += Ji[a] * Ji[b];
      }
    }
    for (let a = 0; a < n; a++) for (let b = 0; b < a; b++) JtJ[a][b] = JtJ[b][a];
    let improved = false;
    for (let tries = 0; tries < 12; tries++) {
      const A = JtJ.map((row, a) => row.map((v, b) => (a === b ? v * (1 + lambda) + 1e-12 : v)));
      const d = solve(A, Jtr.map((v) => -v));
      if (!d) { lambda *= 10; continue; }
      const pn = p.map((v, j) => v + d[j]);
      const rn = residual(pn);
      const cn = dot(rn, rn);
      if (Number.isFinite(cn) && cn < cost) {
        const rel = (cost - cn) / Math.max(cost, 1e-300);
        p = pn; r = rn; cost = cn; lambda = Math.max(lambda / 10, 1e-12); improved = true;
        if (rel < tol) return { params: p, cost, iterations: it + 1 };
        break;
      }
      lambda *= 10;
    }
    if (!improved) break;
  }
  return { params: p, cost, iterations: it };
}

/** Deterministic PRNG (mulberry32) so RANSAC results are reproducible. */
export function rng(seed = 1) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
