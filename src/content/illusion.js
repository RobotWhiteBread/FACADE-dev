// Head-tracked anamorphosis. For every projector pixel we know the physical
// point P it lands on, and (from head tracking) where the viewer's eye E is.
// Trace the ray E→P on into a virtual scene behind the surface and shade
// whatever it hits: that is exactly what the eye would see through a hole in
// the object. Because rays start at the tracked eye, the parallax is correct
// from anywhere in the room, on every face, around corners.

const PANEL = /* glsl */ `
float panelIndex(Surf s){
  if (s.id >= 0.0 && s.id < 63.5) return s.id;
  if (s.part >= 0.0) return partInfo(s.part).w - 1.0;
  return -1.0;
}
`;

export const recess = {
  id: 'recess', name: 'Hollow (head-tracked)', group: 'Illusion',
  description: 'Each face becomes a deep lit cavity. Walk sideways: the inner walls shift with correct parallax because every pixel is ray-traced from your tracked eye. Window mode opens the cavity onto a sky.',
  needs: ['head'],
  params: {
    mode: { value: 'hollow', options: ['hollow', 'window', 'shelf'] },
    depth: { value: 0.35, min: 0.02, max: 2 },
    margin: { value: 0.03, min: 0, max: 0.2 },
    light: { value: 0.3, min: -1, max: 1 },
    animate: { value: 0.08, min: 0, max: 1 },
    soft: { value: 0.03, min: 0.001, max: 0.2 },
    grid: { value: 0.35, min: 0, max: 1 },
    sphere: { value: true },
    level: { value: 0.9, min: 0, max: 1.5 },
    wall: { type: 'color', value: '#d8d2c8' },
  },
  glsl: PANEL + /* glsl */ `
float boxAO(vec3 H, vec3 bmin, vec3 bmax){
  vec3 a = min(H - bmin, bmax - H);
  // distance to the nearest interior edge on the face we hit: the two smallest of three, ignoring the ~0 one
  float m1 = min(a.x, min(a.y, a.z));
  float m3 = max(a.x, max(a.y, a.z));
  float m2 = a.x + a.y + a.z - m1 - m3;
  return smoothstep(0.0, 0.06, m2);
}
bool hitSphere(vec3 ro, vec3 rd, vec3 c, float r, out float t){
  vec3 oc = ro - c; float b = dot(oc, rd); float cc = dot(oc, oc) - r * r; float h = b * b - cc;
  if (h < 0.0) return false; t = -b - sqrt(h); return t > 0.0;
}
vec3 sky(vec3 rd){
  float up = -rd.y; // local y points down
  vec3 c = mix(vec3(0.75, 0.62, 0.5), vec3(0.32, 0.48, 0.75), smoothstep(-0.05, 0.6, up));
  float hills = 0.08 + 0.05 * sin(rd.x * 9.0) + 0.03 * sin(rd.x * 23.0 + 1.3);
  c = mix(c, vec3(0.12, 0.14, 0.12), step(up, hills - 0.1) * step(-0.6, up));
  c += vec3(1.0, 0.8, 0.55) * pow(max(dot(rd, normalize(vec3(0.4, -0.25, -1.0))), 0.0), 400.0) * 4.0;
  return c;
}
vec4 shade(Surf s){
  float pi = panelIndex(s);
  if (pi < 0.0 || uPanelCount < 0.5) return vec4(vec3(0.05) * s.ao, 1.0);
  vec3 o, u, v; panelFrame(pi, o, u, v);
  float U = length(u), V = length(v);
  vec3 eu = u / U, ev = v / V, n = normalize(cross(v, u));
  vec3 E = uEye - o, Pw = s.pos - o;
  vec3 El = vec3(dot(E, eu), dot(E, ev), dot(E, n));
  vec3 Pl = vec3(dot(Pw, eu), dot(Pw, ev), 0.0);
  float m = p_margin;
  float la = p_light + sin(uTime * p_animate) * 0.6 * step(0.001, p_animate);
  vec3 Ll = vec3(U * (0.5 + 0.45 * sin(la)), -0.3 * V, 0.25 + 0.15 * cos(la));
  vec3 wall = p_wall;
  bool inOpen = Pl.x > m && Pl.x < U - m && Pl.y > m && Pl.y < V - m;
  if (!inOpen || El.z <= 0.01) {
    // the frame around the opening: flat, lit, with a thin bevel shadow
    vec3 Ldir = normalize(Ll - Pl);
    float dEdge = min(min(Pl.x - m, U - m - Pl.x), min(Pl.y - m, V - m - Pl.y));
    float bevel = smoothstep(-0.006, 0.0, dEdge);
    vec3 c = wall * (0.25 + 0.6 * max(Ldir.z, 0.0)) * (0.85 + 0.15 * (1.0 - bevel));
    return vec4(c * 0.6 * p_level, 1.0);
  }
  vec3 rd = normalize(Pl - El);
  vec3 bmin = vec3(m, m, -p_depth), bmax = vec3(U - m, V - m, 0.001);
  vec2 tb = rayBox(El, rd, bmin, bmax);
  float tHit = tb.y;
  vec3 col;
  // optional floating sphere
  vec3 sc = vec3(U * 0.5, V * 0.55, -p_depth * 0.55); float sr = min(min(U, V) * 0.16, p_depth * 0.35);
  float ts;
  bool sph = p_sphere > 0.5 && int(p_mode + 0.5) != 2 && hitSphere(El, rd, sc, sr, ts) && ts < tHit;
  int mode = int(p_mode + 0.5);
  if (sph) {
    vec3 H = El + rd * ts; vec3 N = normalize(H - sc);
    vec3 L = normalize(Ll - H);
    float dif = max(dot(N, L), 0.0);
    float spec = pow(max(dot(reflect(-L, N), -rd), 0.0), 40.0);
    col = vec3(0.85, 0.42, 0.18) * (0.08 + 0.9 * dif) + vec3(1.0) * spec * 0.5;
  } else {
    vec3 H = El + rd * tHit;
    vec3 a = min(H - bmin, bmax - H);
    vec3 N;
    if (a.z < a.x && a.z < a.y) N = vec3(0.0, 0.0, 1.0);
    else if (a.x < a.y) N = vec3(H.x - bmin.x < bmax.x - H.x ? 1.0 : -1.0, 0.0, 0.0);
    else N = vec3(0.0, H.y - bmin.y < bmax.y - H.y ? 1.0 : -1.0, 0.0);
    bool back = N.z > 0.5;
    if (mode == 1 && back) { col = sky(rd); }
    else {
      vec3 L = Ll - H; float Ld = length(L); L /= Ld;
      float dif = max(dot(N, L), 0.0);
      // shadow: the light must pass through the opening (z = 0 plane) to reach H
      float t0 = -H.z / max(L.z, 1e-4);
      vec3 Q = H + L * t0;
      float inside = min(min(Q.x - m, U - m - Q.x), min(Q.y - m, V - m - Q.y));
      float lit = L.z > 0.0 ? smoothstep(-p_soft, p_soft, inside * (1.0 + t0)) : 0.0;
      if (p_sphere > 0.5 && mode != 2) { float tt; if (hitSphere(H + N * 1e-3, L, sc, sr, tt) && tt < Ld) lit *= 0.25; }
      // shelf mode: a horizontal board across the cavity
      vec3 alb = wall * (back ? 1.0 : 0.88);
      float ao = boxAO(H, bmin, bmax);
      float g = 0.0;
      vec2 gp = back ? H.xy : (abs(N.x) > 0.5 ? H.zy : H.xz);
      vec2 gg = abs(fract(gp / 0.025 + 0.5) - 0.5) / max(fwidth(gp / 0.025), vec2(1e-5));
      g = (1.0 - smoothstep(0.0, 1.0, min(gg.x, gg.y))) * p_grid;
      col = alb * (0.06 + 0.25 * ao + 0.95 * dif * lit) * (1.0 - g * 0.35);
      col *= mix(0.55, 1.0, ao);
    }
    if (mode == 2) {
      // a shelf board inside the cavity at 45% height, seen with real parallax
      float y = V * 0.45; float tt = (y - El.y) / rd.y;
      vec3 Hs = El + rd * tt;
      if (tt > 0.0 && tt < tHit && Hs.z > -p_depth && Hs.z < -0.0 && Hs.x > m && Hs.x < U - m) {
        vec3 L = normalize(Ll - Hs);
        col = vec3(0.55, 0.36, 0.2) * (0.15 + 0.8 * max(-L.y, 0.0));
      }
    }
    // depth haze
    col *= exp(-max(tHit - length(Pl - El), 0.0) * 0.4);
  }
  return vec4(col * p_level, 1.0);
}
`,
};

export const lenticular = {
  id: 'parallax-tiles', name: 'Parallax tiles', group: 'Illusion',
  description: 'Tiles that seem to stand proud of the surface at different heights; their sides appear and disappear as you move. A cheap way to make a flat panel read as carved relief.',
  needs: ['head'],
  params: { tiles: { value: 6, min: 2, max: 20, step: 1 }, height: { value: 0.03, min: 0, max: 0.15 }, level: { value: 0.8, min: 0, max: 1.5 }, color: { type: 'color', value: '#e9e2d6' } },
  glsl: PANEL + /* glsl */ `
vec4 shade(Surf s){
  float pi = panelIndex(s);
  if (pi < 0.0) return vec4(0.0, 0.0, 0.0, 1.0);
  vec3 o, u, v; panelFrame(pi, o, u, v);
  float U = length(u), V = length(v); vec3 eu = u / U, ev = v / V, n = normalize(cross(v, u));
  vec3 E = uEye - o, Pw = s.pos - o;
  vec3 El = vec3(dot(E, eu), dot(E, ev), dot(E, n)), Pl = vec3(dot(Pw, eu), dot(Pw, ev), 0.0);
  vec3 rd = normalize(Pl - El);
  if (rd.z > -1e-3) return vec4(p_color * 0.3, 1.0);
  float cs = U / p_tiles;
  // march the heightfield from where the eye ray enters the tallest tile height down to P
  float tTop = (p_height - El.z) / rd.z, tP = -El.z / rd.z;
  vec2 prev = floor((El + rd * tTop).xy / cs);
  vec3 col = p_color * 0.3;
  vec3 L = normalize(vec3(0.35, -0.75, 0.55));
  for (int i = 0; i < 64; i++) {
    float t = mix(tTop, tP, float(i) / 63.0);
    vec3 X = El + rd * t;
    vec2 c = floor(X.xy / cs);
    float h = p_height * (0.2 + 0.8 * hash21(c + pi * 17.0));
    if (X.z <= h) {
      vec3 N = vec3(0.0, 0.0, 1.0);
      if (i > 0 && c.x != prev.x) N = vec3(c.x > prev.x ? -1.0 : 1.0, 0.0, 0.0);
      else if (i > 0 && c.y != prev.y) N = vec3(0.0, c.y > prev.y ? -1.0 : 1.0, 0.0);
      vec2 f = fract(X.xy / cs);
      float bevel = N.z > 0.5 ? smoothstep(0.0, 0.03, min(min(f.x, f.y), min(1.0 - f.x, 1.0 - f.y))) : 1.0;
      col = p_color * (0.12 + 0.85 * max(dot(N, L), 0.0)) * mix(0.6, 1.0, bevel);
      break;
    }
    prev = c;
  }
  return vec4(col * s.ao * p_level, 1.0);
}
`,
};
