// Glyph atlas for labels inside shaders (test pattern cell numbers, readouts).
import * as THREE from 'three';

export const GLYPHS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ-.:#+/ ';

export function makeGlyphAtlas() {
  const N = 8, cell = 64;
  const c = document.createElement('canvas');
  c.width = c.height = N * cell;
  const g = c.getContext('2d');
  g.fillStyle = '#000'; g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = '#fff'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.font = `600 ${cell * 0.78}px ui-monospace, "SFMono-Regular", Consolas, monospace`;
  [...GLYPHS].forEach((ch, i) => g.fillText(ch, (i % N) * cell + cell / 2, Math.floor(i / N) * cell + cell / 2 + 2));
  const t = new THREE.CanvasTexture(c);
  t.flipY = false; t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter;
  t.anisotropy = 4;
  return t;
}

/** GLSL: glyph(code, p) where p is in glyph units (0..0.6 wide, 0..1 tall, y down). */
export const GLYPH_GLSL = /* glsl */ `
float glyph(float code, vec2 p){
  if (p.x < 0.0 || p.y < 0.0 || p.x > 0.6 || p.y > 1.0) return 0.0;
  vec2 cell = vec2(mod(code, 8.0), floor(code / 8.0));
  vec2 uv = (cell + vec2(0.2 + p.x, p.y)) / 8.0;
  return texture(tDigits, uv).r;
}
// Print a non-negative integer (up to 4 digits), right-aligned at x = o.x.
float printInt(vec2 p, vec2 o, float h, float v){
  float a = 0.0; v = floor(v + 0.5);
  for (int i = 0; i < 4; i++) {
    float d = mod(v, 10.0);
    a = max(a, glyph(d, (p - o + vec2(0.62 * h * float(i + 1), 0.0)) / h));
    v = floor(v / 10.0);
    if (v < 0.5) break;
  }
  return a;
}
`;
