// FACADE — 2D geometry helpers: hulls, quad fitting, line fitting, polygons.

export function convexHull(points) {
  const pts = points.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (pts.length < 3) return pts;
  const crossZ = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [], upper = [];
  for (const p of pts) { while (lower.length >= 2 && crossZ(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop(); lower.push(p); }
  for (let i = pts.length - 1; i >= 0; i--) { const p = pts[i]; while (upper.length >= 2 && crossZ(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop(); upper.push(p); }
  upper.pop(); lower.pop();
  return lower.concat(upper);
}

export function polygonArea(poly) {
  let a = 0;
  for (let i = 0; i < poly.length; i++) { const p = poly[i], q = poly[(i + 1) % poly.length]; a += p[0] * q[1] - q[0] * p[1]; }
  return a / 2;
}

export function pointInPolygon([x, y], poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Signed distance from point to polygon edge (positive inside). */
export function polygonSignedDistance(p, poly) {
  let d = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    const abx = b[0] - a[0], aby = b[1] - a[1];
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * abx + (p[1] - a[1]) * aby) / (abx * abx + aby * aby || 1)));
    d = Math.min(d, Math.hypot(p[0] - a[0] - t * abx, p[1] - a[1] - t * aby));
  }
  return pointInPolygon(p, poly) ? d : -d;
}

/**
 * Largest-area quadrilateral with vertices on a convex hull. Start from the
 * four diagonal extremes, then coordinate-ascent each vertex along the hull.
 */
export function maxAreaQuad(hull) {
  const n = hull.length;
  if (n <= 4) return hull.slice();
  const ext = (f) => hull.reduce((bi, p, i) => (f(p) > f(hull[bi]) ? i : bi), 0);
  let idx = [ext((p) => -p[0] - p[1]), ext((p) => p[0] - p[1]), ext((p) => p[0] + p[1]), ext((p) => -p[0] + p[1])];
  idx = [...new Set(idx)];
  while (idx.length < 4) idx.push((idx[idx.length - 1] + Math.floor(n / 4)) % n);
  idx.sort((a, b) => a - b);
  const area = (ids) => Math.abs(polygonArea(ids.map((i) => hull[i])));
  let best = area(idx), changed = true, guard = 0;
  while (changed && guard++ < 100) {
    changed = false;
    for (let k = 0; k < 4; k++) {
      const lo = idx[(k + 3) % 4], hi = idx[(k + 1) % 4];
      for (let j = (lo + 1) % n; j !== hi; j = (j + 1) % n) {
        const trial = idx.slice(); trial[k] = j;
        const a = area(trial);
        if (a > best + 1e-9) { best = a; idx = trial; changed = true; }
      }
    }
  }
  return idx.map((i) => hull[i]);
}

/**
 * Order 4 points as TL, TR, BR, BL (image coords, y down): clockwise around
 * the centroid, starting at the left end of the top edge (the edge with the
 * smallest mean y). Robust for thin, steeply foreshortened faces where "the
 * point with the smallest x + y" is not the top-left corner.
 */
export function orderQuad(pts) {
  const cx = pts.reduce((s, p) => s + p[0], 0) / pts.length, cy = pts.reduce((s, p) => s + p[1], 0) / pts.length;
  const sorted = pts.slice().sort((a, b) => Math.atan2(a[1] - cy, a[0] - cx) - Math.atan2(b[1] - cy, b[0] - cx));
  let start = 0, best = Infinity;
  for (let i = 0; i < 4; i++) {
    const a = sorted[i], b = sorted[(i + 1) % 4];
    if (b[0] <= a[0]) continue; // the top edge runs left -> right in clockwise order
    const my = (a[1] + b[1]) / 2;
    if (my < best) { best = my; start = i; }
  }
  return [0, 1, 2, 3].map((k) => sorted[(start + k) % 4]);
}

/** Total-least-squares line through points: returns { n:[nx,ny], c } with n·p + c = 0. */
export function fitLine(points) {
  const m = points.length;
  let cx = 0, cy = 0;
  for (const [x, y] of points) { cx += x; cy += y; }
  cx /= m; cy /= m;
  let sxx = 0, sxy = 0, syy = 0;
  for (const [x, y] of points) { const dx = x - cx, dy = y - cy; sxx += dx * dx; sxy += dx * dy; syy += dy * dy; }
  // smallest eigenvector of the scatter matrix is the normal
  const th = 0.5 * Math.atan2(2 * sxy, sxx - syy); // direction of major axis
  const n = [-Math.sin(th), Math.cos(th)];
  return { n, c: -(n[0] * cx + n[1] * cy) };
}

export function intersectLines(a, b) {
  const det = a.n[0] * b.n[1] - a.n[1] * b.n[0];
  if (Math.abs(det) < 1e-12) return null;
  return [(a.n[1] * b.c - b.n[1] * a.c) / det, (b.n[0] * a.c - a.n[0] * b.c) / det];
}

/**
 * Refine a rough quad against boundary points: for each edge, gather the
 * boundary points closest to it, robust-fit a line, re-intersect neighbours.
 */
export function refineQuadEdges(quad, boundary, { band = 6, iterations = 2 } = {}) {
  let q = quad.slice();
  for (let it = 0; it < iterations; it++) {
    const lines = [];
    for (let e = 0; e < 4; e++) {
      const a = q[e], b = q[(e + 1) % 4];
      const dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy) || 1;
      const nx = -dy / L, ny = dx / L;
      const pts = boundary.filter(([x, y]) => {
        const t = ((x - a[0]) * dx + (y - a[1]) * dy) / (L * L);
        return t > 0.08 && t < 0.92 && Math.abs((x - a[0]) * nx + (y - a[1]) * ny) < band;
      });
      lines.push(pts.length >= 6 ? fitLine(pts) : { n: [nx, ny], c: -(nx * a[0] + ny * a[1]) });
    }
    const nq = [0, 1, 2, 3].map((k) => intersectLines(lines[(k + 3) % 4], lines[k]) || q[k]);
    q = nq;
    band = Math.max(2, band / 2);
  }
  return q;
}

/** Boundary pixels of a binary mask (4-neighbour). Returns [[x+0.5, y+0.5]]. */
export function maskBoundary(mask, w, h) {
  const out = [];
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    if (!mask[i]) continue;
    if (!mask[i - 1] || !mask[i + 1] || !mask[i - w] || !mask[i + w]) out.push([x + 0.5, y + 0.5]);
  }
  return out;
}

/** Largest 4-connected component of a binary mask (returns a new mask). */
export function largestComponent(mask, w, h) {
  const label = new Int32Array(w * h);
  let best = 0, bestSize = 0, cur = 0;
  const stack = [];
  for (let s = 0; s < w * h; s++) {
    if (!mask[s] || label[s]) continue;
    cur++; let size = 0; stack.push(s); label[s] = cur;
    while (stack.length) {
      const i = stack.pop(); size++;
      const x = i % w, y = (i / w) | 0;
      if (x > 0 && mask[i - 1] && !label[i - 1]) { label[i - 1] = cur; stack.push(i - 1); }
      if (x < w - 1 && mask[i + 1] && !label[i + 1]) { label[i + 1] = cur; stack.push(i + 1); }
      if (y > 0 && mask[i - w] && !label[i - w]) { label[i - w] = cur; stack.push(i - w); }
      if (y < h - 1 && mask[i + w] && !label[i + w]) { label[i + w] = cur; stack.push(i + w); }
    }
    if (size > bestSize) { bestSize = size; best = cur; }
  }
  const out = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) out[i] = label[i] === best ? 1 : 0;
  return { mask: out, size: bestSize };
}

/** Morphological open/close helpers on binary masks (square kernel radius r). */
export function dilate(mask, w, h, r = 1) {
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let v = 0;
    for (let dy = -r; dy <= r && !v; dy++) { const yy = y + dy; if (yy < 0 || yy >= h) continue; for (let dx = -r; dx <= r; dx++) { const xx = x + dx; if (xx >= 0 && xx < w && mask[yy * w + xx]) { v = 1; break; } } }
    out[y * w + x] = v;
  }
  return out;
}
export function erode(mask, w, h, r = 1) {
  const inv = mask.map((v) => (v ? 0 : 1));
  return dilate(inv, w, h, r).map((v) => (v ? 0 : 1));
}
