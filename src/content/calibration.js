// Content for alignment: the test pattern, flat fields, and a crisp grid.
import { GLYPH_GLSL } from './atlas.js';

export const testPattern = {
  id: 'test-pattern', name: 'Alignment test pattern', group: 'Calibrate',
  description: 'Numbered cells, a bright 1-px border, corner brackets and diagonals. Misalignment shows as a broken border or bent diagonal; 1-px lines reveal sub-pixel error at the edges.',
  params: {
    cols: { value: 8, min: 2, max: 24, step: 1 },
    brightness: { value: 0.85, min: 0.1, max: 1 },
    labels: { value: true },
  },
  glsl: GLYPH_GLSL + /* glsl */ `
vec4 shade(Surf s){
  vec2 uv = s.uv;
  float aspect = 1.0;
  if (s.id >= 0.0 && s.id < 64.0 && uPanelCount > s.id) { vec3 o, u, v; panelFrame(s.id, o, u, v); aspect = length(v) / max(length(u), 1e-4); }
  float cols = p_cols, rows = max(1.0, floor(p_cols * aspect + 0.5));
  vec2 g = uv * vec2(cols, rows);
  vec2 cell = floor(min(g, vec2(cols, rows) - 0.001));
  float checker = mod(cell.x + cell.y, 2.0);
  float hue = fract(max(s.id, 0.0) * 0.137 + max(s.part, 0.0) * 0.071 + 0.58);
  vec3 tint = hsv2rgb(vec3(hue, 0.55, 1.0));
  vec3 col = mix(vec3(0.05), vec3(0.11), checker) + tint * 0.05;
  // 1-px grid lines (screen-space derivatives keep them exactly one projector pixel wide)
  vec2 gd = abs(fract(g + 0.5) - 0.5) / max(fwidth(g), 1e-5);
  float grid = 1.0 - smoothstep(0.0, 1.0, min(gd.x, gd.y));
  col = mix(col, vec3(0.55), grid * 0.8);
  // centre cross and circle (the circle looks round only if the frame aspect is right)
  vec2 c = (uv - 0.5) * vec2(1.0, aspect);
  float ring = abs(length(c) - 0.18) / max(fwidth(length(c)), 1e-5);
  col = mix(col, tint, (1.0 - smoothstep(0.5, 1.5, ring)) * 0.9);
  // diagonals: a perfect homography keeps them straight and through the centre
  float d1 = abs(uv.x - uv.y) / max(fwidth(uv.x - uv.y), 1e-5);
  float d2 = abs(uv.x + uv.y - 1.0) / max(fwidth(uv.x + uv.y), 1e-5);
  col = mix(col, vec3(0.35), (1.0 - smoothstep(0.5, 1.5, min(d1, d2))) * 0.6);
  // labels: row letter + column number in every cell
  if (p_labels > 0.5) {
    // rows are chosen so cells are roughly square on the physical surface
    vec2 f = fract(g);
    float h = 0.3;
    float nd = cell.x + 1.0 >= 10.0 ? 2.0 : 1.0;
    float wtxt = 0.62 * (1.0 + nd);
    vec2 q = (f - vec2(0.5 - 0.5 * wtxt * h, 0.5 - 0.5 * h)) / h; // glyph units
    float L = glyph(10.0 + mod(cell.y, 26.0), q);
    float n = printInt(q, vec2(wtxt, 0.0), 1.0, cell.x + 1.0);
    col = mix(col, vec3(0.8), max(L, n) * 0.7);
  }
  // border: bright 1-px outline plus a coloured inner band (edge bleed is obvious against it)
  float ed = s.edge;
  if (s.id < 63.5) ed = min(min(uv.x, 1.0 - uv.x) / max(fwidth(uv.x), 1e-5), min(uv.y, 1.0 - uv.y) / max(fwidth(uv.y), 1e-5));
  col = mix(col, tint * 0.8, step(ed, 7.0) * step(2.0, ed));
  col = mix(col, vec3(1.0), step(ed, 1.5));
  // corner brackets
  vec2 k = min(uv, 1.0 - uv);
  float br = step(min(k.x, k.y), 0.012) * step(max(k.x, k.y), 0.08);
  col = mix(col, vec3(1.0, 0.85, 0.3), br);
  return vec4(col * p_brightness, 1.0);
}
`,
};

export const solid = {
  id: 'solid', name: 'Flat field', group: 'Calibrate',
  description: 'A uniform colour. With radiometric compensation on, this is "make the wood disappear": the camera-measured grain is divided out.',
  params: { color: { type: 'color', value: '#bfbfbf' }, level: { value: 0.6, min: 0, max: 1 } },
  glsl: /* glsl */ `vec4 shade(Surf s){ return vec4(p_color * p_level, 1.0); }`,
};

export const worldGrid = {
  id: 'world-grid', name: 'World grid', group: 'Calibrate',
  description: 'A 3D lattice of planes every N cm. Lines must run straight across corners between faces — the quickest check that surfaces share one coordinate system.',
  params: { spacing: { value: 0.05, min: 0.01, max: 0.3 }, width: { value: 1.2, min: 0.5, max: 4 }, glow: { value: 0.12, min: 0, max: 0.6 } },
  glsl: /* glsl */ `
vec4 shade(Surf s){
  vec3 g = s.pos / p_spacing;
  vec3 d = abs(fract(g + 0.5) - 0.5) / max(fwidth(g), vec3(1e-5));
  // ignore the axis that runs along the normal (it would flood the face)
  vec3 w = 1.0 - abs(s.nrm);
  float l = 0.0;
  for (int i = 0; i < 3; i++) l = max(l, (1.0 - smoothstep(0.0, p_width, d[i])) * step(0.2, w[i]));
  vec3 col = mix(vec3(p_glow * 0.3, p_glow * 0.5, p_glow), vec3(0.85, 0.95, 1.0), l);
  return vec4(col, 1.0);
}
`,
};
