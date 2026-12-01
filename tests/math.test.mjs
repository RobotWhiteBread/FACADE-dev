// Run: node --test tests/
import test from 'node:test';
import assert from 'node:assert/strict';
import { svd, rq3, rodrigues, rotationToRodrigues, matmul, det3, rng, transpose } from '../src/math/linalg.js';
import { homographyFrom4, homographyDLT, applyH, ransacHomography, invertH, squareToQuad, jacobianDet, quadIsConvex } from '../src/math/homography.js';
import { calibrateProjector, projectPoint, lookAtCV, glProjection, glView, cameraCenter, intrinsicsFromThrow } from '../src/math/pose.js';
import { makePlan, patternValue, StructuredLightDecoder, grayEncode, grayDecode, projectorToCamera } from '../src/math/graycode.js';
import { sunPosition } from '../src/math/solar.js';
import { simplySupported, rectI } from '../src/math/beam.js';
import { convexHull, maxAreaQuad, orderQuad, fitLine, refineQuadEdges } from '../src/math/geometry2d.js';
import { OneEuro } from '../src/math/filters.js';

const close = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ''} expected ${b}, got ${a} (tol ${tol})`);

test('svd reconstructs and finds null vectors', () => {
  const r = rng(3);
  const A = Array.from({ length: 7 }, () => Array.from({ length: 4 }, () => r() - 0.5));
  const { U, S, V } = svd(A);
  const US = U.map((row) => row.map((v, j) => v * S[j]));
  const B = matmul(US, transpose(V));
  for (let i = 0; i < 7; i++) for (let j = 0; j < 4; j++) close(B[i][j], A[i][j], 1e-10);
  for (let k = 1; k < S.length; k++) assert.ok(S[k - 1] >= S[k]);
});

test('rq3 splits K·R', () => {
  const K = [[1500, 0, 960], [0, 1500, 1080], [0, 0, 1]];
  const R = rodrigues([0.2, -0.4, 0.1]);
  const M = matmul(K, R);
  const d = rq3(M);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) { close(d.K[i][j], K[i][j], 1e-6); close(d.R[i][j], R[i][j], 1e-9); }
  close(det3(d.R), 1, 1e-9);
});

test('rodrigues round-trip', () => {
  for (const rv of [[0.1, 0.2, 0.3], [-1.2, 0.4, 2.0], [0, 0, 3.0]]) {
    const back = rotationToRodrigues(rodrigues(rv));
    rv.forEach((v, i) => close(back[i], v, 1e-8));
  }
});

test('4-point homography is exact and DLT agrees', () => {
  const src = [[0, 0], [1, 0], [1, 1], [0, 1]];
  const dst = [[102.5, 88], [1830, 140], [1700, 990.25], [210, 1010]];
  const H = homographyFrom4(src, dst);
  src.forEach(([x, y], i) => { const [u, v] = applyH(H, x, y); close(u, dst[i][0], 1e-9); close(v, dst[i][1], 1e-9); });
  const H2 = homographyDLT(src, dst);
  src.forEach(([x, y], i) => { const [u, v] = applyH(H2, x, y); close(u, dst[i][0], 1e-7); close(v, dst[i][1], 1e-7); });
  const Hi = invertH(H);
  const [x, y] = applyH(Hi, ...applyH(H, 0.3, 0.7));
  close(x, 0.3, 1e-9); close(y, 0.7, 1e-9);
  assert.ok(quadIsConvex(dst));
  assert.ok(!quadIsConvex([dst[0], dst[2], dst[1], dst[3]]));
});

test('affine cannot fit a keystone but a homography can', () => {
  // A trapezoid: top edge narrower than bottom (the projector-below-the-wall case).
  const dst = [[600, 100], [1320, 100], [1700, 1000], [220, 1000]];
  const H = squareToQuad(dst);
  // Midpoint of the square's left edge does NOT land at the midpoint of the quad's
  // left edge: perspective foreshortening. An affine map would put it exactly there.
  const [, my] = applyH(H, 0, 0.5);
  assert.ok(Math.abs(my - 550) > 20, `projective midpoint ${my} should differ from affine midpoint 550`);
  // Pixel density differs across the surface: near (bottom) side is larger.
  assert.ok(Math.abs(jacobianDet(H, 0.5, 0.95)) > Math.abs(jacobianDet(H, 0.5, 0.05)));
});

test('RANSAC rejects outliers', () => {
  const H = squareToQuad([[300, 200], [1500, 260], [1420, 900], [260, 980]]);
  const r = rng(11);
  const src = [], dst = [];
  for (let i = 0; i < 800; i++) {
    const x = r(), y = r();
    let [u, v] = applyH(H, x, y);
    u += (r() - 0.5) * 0.6; v += (r() - 0.5) * 0.6;
    if (i % 5 === 0) { u = r() * 1920; v = r() * 1080; } // 20% garbage
    src.push([x, y]); dst.push([u, v]);
  }
  const res = ransacHomography(src, dst, { threshold: 2 });
  assert.ok(res.count >= 620 && res.count <= 660, `inliers ${res.count}`);
  for (const [x, y] of [[0, 0], [1, 1], [0.5, 0.5]]) {
    const [a, b] = applyH(H, x, y), [c, d] = applyH(res.H, x, y);
    assert.ok(Math.hypot(a - c, b - d) < 0.15, `corner error ${Math.hypot(a - c, b - d)}`);
  }
});

test('GL matrices reproduce the pinhole projection (lens shift included)', () => {
  const W = 1920, H = 1080;
  const K = intrinsicsFromThrow({ width: W, height: H, throwRatio: 0.8, shift: 0.45 });
  const { R, t } = lookAtCV([0.4, 0.3, 2.5], [0, 0.5, 0], [0, 1, 0]);
  const P = glProjection(K, W, H, 0.1, 20), V = glView(R, t);
  const mul = (M, v) => [0, 1, 2, 3].map((i) => M[i * 4] * v[0] + M[i * 4 + 1] * v[1] + M[i * 4 + 2] * v[2] + M[i * 4 + 3] * v[3]);
  for (const X of [[0, 0.5, 0], [0.3, 0.9, -0.2], [-0.4, 0.2, 0.1]]) {
    const [u, v] = projectPoint(K, R, t, X);
    const clip = mul(P, mul(V, [...X, 1]));
    const nx = clip[0] / clip[3], ny = clip[1] / clip[3];
    close((nx + 1) / 2 * W, u, 1e-6, 'u');
    close((1 - ny) / 2 * H, v, 1e-6, 'v');
  }
  const C = cameraCenter(R, t);
  [0.4, 0.3, 2.5].forEach((c, i) => close(C[i], c, 1e-9));
});

test('projector calibration recovers K, R, t from noisy 3D↔2D points', () => {
  const W = 1920, H = 1080;
  const Ktrue = [1650, 1650, 975, 1010];
  const { R, t } = lookAtCV([0.35, 0.55, 2.2], [0, 0.45, 0], [0, 1, 0]);
  const r = rng(5);
  // corners of a cabinet with a recessed bay: non-coplanar
  const p3 = [];
  for (const x of [-0.45, 0, 0.45]) for (const y of [0, 0.45, 0.9]) for (const z of [0, 0.35]) p3.push([x, y, z]);
  p3.push([-0.2, 0.3, 0.1], [0.2, 0.6, 0.15]);
  const p2 = p3.map((X) => { const [u, v] = projectPoint(Ktrue, R, t, X); return [u + (r() - 0.5) * 0.5, v + (r() - 0.5) * 0.5]; });
  const sol = calibrateProjector(p3, p2, { width: W, height: H });
  assert.ok(sol.rms < 0.5, `rms ${sol.rms}`);
  close(sol.K[0], 1650, 25, 'fx');
  close(sol.K[3], 1010, 25, 'cy');
  const C = cameraCenter(sol.R, sol.t);
  close(C[0], 0.35, 0.02); close(C[1], 0.55, 0.02); close(C[2], 2.2, 0.03);
});

test('coplanar pose with known intrinsics', () => {
  const K = [1500, 1500, 960, 1000];
  const { R, t } = lookAtCV([-0.3, 0.2, 1.8], [0, 0.4, 0], [0, 1, 0]);
  const p3 = [[-0.5, 0, 0], [0.5, 0, 0], [0.5, 0.8, 0], [-0.5, 0.8, 0], [0, 0.4, 0], [0.25, 0.1, 0]];
  const p2 = p3.map((X) => projectPoint(K, R, t, X).slice(0, 2));
  const sol = calibrateProjector(p3, p2, { guessK: [1400, 1400, 960, 1000], fixPrincipal: true });
  assert.equal(sol.method, 'planar');
  assert.ok(sol.rms < 0.05, `rms ${sol.rms}`);
  close(sol.K[0], 1500, 5);
});

test('gray code encode/decode', () => {
  for (let i = 0; i < 5000; i++) assert.equal(grayDecode(grayEncode(i)), i);
});

// Simulate a camera looking at a projector-lit plane through a homography,
// with blur and noise, and check the decoded correspondences.
function simulate({ phase }) {
  const PW = 256, PH = 160, CW = 200, CH = 150;
  const plan = makePlan({ width: PW, height: PH, minStripe: 2, phase });
  const Hcp = squareToQuad([[30, 12], [230, 30], [215, 150], [18, 140]]); // unit square -> projector
  const Hcam = squareToQuad([[10, 8], [190, 4], [196, 146], [4, 140]]); // unit square -> camera
  const camToProj = (u, v) => applyH(Hcp, ...applyH(invertH(Hcam), u, v));
  const dec = new StructuredLightDecoder(plan, CW, CH);
  const r = rng(9);
  const albedo = new Float32Array(CW * CH).map((_, i) => 0.35 + 0.5 * (0.5 + 0.5 * Math.sin(i * 0.013))); // wood-ish
  for (const f of plan.frames) {
    const lum = new Float32Array(CW * CH);
    for (let y = 0; y < CH; y++) for (let x = 0; x < CW; x++) {
      // 4-sample supersampling = optical blur of the camera pixel footprint
      let acc = 0;
      for (const [ox, oy] of [[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]]) {
        const [px, py] = camToProj(x + ox, y + oy);
        acc += px >= 0 && py >= 0 && px < PW && py < PH ? patternValue(f, Math.floor(px), Math.floor(py)) : 0;
      }
      lum[y * CW + x] = 0.02 + albedo[y * CW + x] * 0.8 * (acc / 4) + (r() - 0.5) * 0.01;
    }
    dec.add(f, lum);
  }
  return { dec: dec.finish(), camToProj, PW, PH };
}

test('structured light decodes a plane to the right projector pixels (gray only)', () => {
  const { dec, camToProj } = simulate({ phase: null });
  assert.ok(dec.validCount > 15000, `valid ${dec.validCount}`);
  let err = 0, n = 0;
  for (let i = 0; i < dec.valid.length; i++) if (dec.valid[i]) {
    const x = i % dec.width, y = (i / dec.width) | 0;
    const [px, py] = camToProj(x + 0.5, y + 0.5);
    err += Math.hypot(dec.x[i] - px, dec.y[i] - py); n++;
  }
  assert.ok(err / n < 1.2, `mean error ${err / n}`);
});

test('phase shifting gives sub-pixel correspondences', () => {
  const { dec, camToProj } = simulate({ phase: { period: 16, steps: 6 } });
  let err = 0, n = 0;
  for (let i = 0; i < dec.valid.length; i++) if (dec.valid[i]) {
    const x = i % dec.width, y = (i / dec.width) | 0;
    const [px, py] = camToProj(x + 0.5, y + 0.5);
    err += Math.hypot(dec.x[i] - px, dec.y[i] - py); n++;
  }
  assert.ok(n > 15000, `valid ${n}`);
  assert.ok(err / n < 0.5, `mean error ${err / n}`);
  const lut = projectorToCamera(dec, 256, 160, 4);
  assert.equal(lut.width, 64);
});

test('quad fitting from a hull', () => {
  const quad = [[100, 80], [520, 120], [500, 400], [90, 380]];
  const pts = [];
  for (let k = 0; k < 4; k++) { const a = quad[k], b = quad[(k + 1) % 4]; for (let s = 0; s <= 1; s += 0.01) pts.push([a[0] + (b[0] - a[0]) * s, a[1] + (b[1] - a[1]) * s]); }
  const hull = convexHull(pts);
  const q = orderQuad(maxAreaQuad(hull));
  q.forEach((p, i) => assert.ok(Math.hypot(p[0] - quad[i][0], p[1] - quad[i][1]) < 1.5));
  const refined = refineQuadEdges(q.map(([x, y]) => [x + 3, y - 2]), pts);
  refined.forEach((p, i) => assert.ok(Math.hypot(p[0] - quad[i][0], p[1] - quad[i][1]) < 0.5, `refined corner ${i}`));
  const L = fitLine([[0, 1], [1, 3], [2, 5]]);
  close(L.n[0] * 3 + L.n[1] * 7 + L.c, 0, 1e-9);
});

test('sun position matches reference values', () => {
  // Equator, June solstice, ~solar noon: elevation ≈ 66.6°, sun to the north.
  const s = sunPosition(new Date(Date.UTC(2024, 5, 21, 12, 2, 0)), 0, 0);
  close(s.elevation, 66.6, 0.5);
  assert.ok(s.azimuth < 5 || s.azimuth > 355);
  // Greenwich, March equinox, noon: elevation ≈ 90 − 51.48 ≈ 38.6°, due south.
  const g = sunPosition(new Date(Date.UTC(2025, 2, 20, 12, 7, 0)), 51.48, 0);
  close(g.elevation, 38.5, 0.8);
  close(g.azimuth, 180, 3);
});

test('beam deflection: PL³/48EI at midspan', () => {
  const L = 0.8, E = 11e9, I = rectI(0.25, 0.019), P = 50;
  const b = simplySupported({ L, E, I, loads: [{ a: L / 2, P }] });
  close(b.y(L / 2), (P * L ** 3) / (48 * E * I), 1e-12);
  close(b.M(L / 2), (P * L) / 4, 1e-9);
});

test('one-euro filter smooths jitter', () => {
  const f = new OneEuro({ minCutoff: 1, beta: 0 });
  const r = rng(2);
  let last = 0;
  for (let i = 0; i < 200; i++) last = f.filter(1 + (r() - 0.5) * 0.2, i / 60);
  close(last, 1, 0.05);
});

test('homology of two face homographies recovers their shared edge', async () => {
  const { homologyFixedLine } = await import('../src/calib/structured.js');
  const Kc = [900, 900, 640, 360], Kp = [1500, 1500, 960, 1000];
  const cam = lookAtCV([-0.4, 1.2, 2.2], [0, 0.3, 0]), proj = lookAtCV([0.3, 1.1, 2.4], [0, 0.35, 0]);
  const h = 0.6;
  // front face z = 0.2 (y in [0, h]) and top face y = h (z in [-0.2, 0.2]) meet along y = h, z = 0.2
  const front = (s, t) => [-0.5 + s, t * h, 0.2], top = (s, t) => [-0.5 + s, h, 0.2 - 0.4 * t];
  const H = (face) => {
    const src = [], dst = [];
    for (const s of [0.05, 0.4, 0.8, 0.95]) for (const t of [0.1, 0.5, 0.9]) {
      const X = face(s, t);
      src.push(projectPoint(Kc, cam.R, cam.t, X).slice(0, 2)); dst.push(projectPoint(Kp, proj.R, proj.t, X).slice(0, 2));
    }
    return homographyDLT(src, dst);
  };
  const L = homologyFixedLine(H(front), H(top));
  assert.ok(L, 'line found');
  for (const s of [0, 0.3, 0.7, 1]) {
    const [u, v] = projectPoint(Kc, cam.R, cam.t, [-0.5 + s, h, 0.2]);
    close(L.n[0] * u + L.n[1] * v + L.c, 0, 1e-3, 'edge point on the homology line');
  }
});

test('robust projector calibration ignores a gross mis-click', async () => {
  const { calibrateProjectorRobust } = await import('../src/math/pose.js');
  const K = [1650, 1650, 975, 1010];
  const { R, t } = lookAtCV([0.35, 0.55, 2.2], [0, 0.45, 0], [0, 1, 0]);
  const r = rng(8);
  const p3 = [];
  for (const x of [-0.45, 0, 0.45]) for (const y of [0, 0.45, 0.9]) p3.push([x, y, (x + y) % 0.35]);
  p3.push([-0.2, 0.3, 0.1], [0.2, 0.6, 0.15], [0.1, 0.1, 0.3]);
  const p2 = p3.map((X) => { const [u, v] = projectPoint(K, R, t, X); return [u + (r() - 0.5) * 0.4, v + (r() - 0.5) * 0.4]; });
  p2[4] = [p2[4][0] + 90, p2[4][1] - 30];   // a click on the wrong side of an edge
  const sol = calibrateProjectorRobust(p3, p2, { width: 1920, height: 1080 });
  assert.deepEqual(sol.outliers, [4]);
  assert.ok(sol.rms < 0.5, `rms ${sol.rms}`);
});

test('head tracking: eye corners in a webcam image give the eye position in the room', async () => {
  const { eyeFromLandmarks } = await import('../src/io/sensing.js');
  const tp = { pos: [0.1, 1.25, 2.4], target: [0, 1.1, 0] }, W = 640, H = 480, hfov = 60;
  const f = W / (2 * Math.tan((hfov * Math.PI) / 360));
  const { R, t } = lookAtCV(tp.pos, tp.target);
  const eye = [0.35, 1.62, 1.1];
  // the two outer eye corners, 90 mm apart, facing the camera
  const toImg = (X) => { const [u, v] = projectPoint([f, f, W / 2, H / 2], R, t, X); return { x: u / W, y: v / H }; };
  const right = R[0]; // camera x axis in world
  const a = toImg(eye.map((v, i) => v - right[i] * 0.045)), b = toImg(eye.map((v, i) => v + right[i] * 0.045));
  const r = eyeFromLandmarks(a, b, W, H, hfov, tp);
  for (let i = 0; i < 3; i++) close(r.world[i], eye[i], 0.01, `axis ${i}`);
});

test('serial sensor lines parse to channel values', async () => {
  const { parseSensorLine } = await import('../src/io/sensing.js');
  const names = ['drawer', 'door', 'knob'];
  assert.deepEqual(parseSensorLine('drawer:0.42,door:1', names), { 0: 0.42, 1: 1 });
  assert.deepEqual(parseSensorLine('512,1023,0', names), { 0: 512 / 1023, 1: 1, 2: 0 });
  assert.deepEqual(parseSensorLine('# closed stored', names), {});
  assert.deepEqual(parseSensorLine('fader:0.5;knob:2.5', names), { 2: 2.5 / 1023 });
});
