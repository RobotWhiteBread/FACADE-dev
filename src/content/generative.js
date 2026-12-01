// Phase-2 sources: an organic field, hard geometry, and audio. All evaluated
// in world space, so they flow continuously around the object's corners.

export const organic = {
  id: 'organic', name: 'Organic field', group: 'Generative',
  description: 'Slow domain-warped noise in world space. Forgiving of calibration error (no hard edges), and continuous across corners because it lives in 3D, not in each face\'s uv.',
  params: {
    speed: { value: 0.03, min: 0, max: 0.3 },
    scale: { value: 1.6, min: 0.2, max: 8 },
    warp: { value: 1.4, min: 0, max: 4 },
    hue: { value: 0.08, min: 0, max: 1 },
    saturation: { value: 0.55, min: 0, max: 1 },
    level: { value: 0.75, min: 0, max: 1 },
    shadows: { value: 0.6, min: 0, max: 1 },
  },
  glsl: /* glsl */ `
vec4 shade(Surf s){
  float t = uTime * p_speed;
  vec3 p = s.pos * p_scale;
  vec3 q = vec3(fbm(p + vec3(0.0, 0.0, t)), fbm(p + vec3(5.2, 1.3, -t)), fbm(p + vec3(-3.1, 7.7, t * 0.7)));
  vec3 r = vec3(fbm(p + p_warp * q + vec3(1.7, 9.2, t * 0.5)), fbm(p + p_warp * q + vec3(8.3, 2.8, -t * 0.4)), 0.0);
  float f = fbm(p + p_warp * r);
  float v = 0.5 + 0.5 * f;
  vec3 a = hsv2rgb(vec3(p_hue, p_saturation, 1.0));
  vec3 b = hsv2rgb(vec3(fract(p_hue + 0.45), p_saturation * 0.7, 1.0));
  vec3 col = mix(a * 0.08, a, smoothstep(0.15, 0.85, v));
  col = mix(col, b, smoothstep(0.55, 1.0, length(q)) * 0.6);
  col *= mix(1.0, s.ao, p_shadows);
  return vec4(col * p_level, 1.0);
}
`,
};

export const geometric = {
  id: 'geometric', name: 'Hard geometry', group: 'Generative',
  description: 'Crisp 1-px edges in world space: sweeping planes, a 3D checker, expanding shells. Any calibration error shows as a kink where a line crosses from one face to the next.',
  params: {
    mode: { value: 'slice', options: ['slice', 'checker', 'shells', 'stripes'] },
    size: { value: 0.08, min: 0.01, max: 0.5 },
    speed: { value: 0.15, min: 0, max: 1 },
    width: { value: 1.5, min: 0.5, max: 6 },
    color: { type: 'color', value: '#dff6ff' },
    accent: { type: 'color', value: '#ff5a36' },
  },
  glsl: /* glsl */ `
vec4 shade(Surf s){
  float t = uTime * p_speed;
  vec3 P = s.pos;
  vec3 col = vec3(0.0);
  int mode = int(p_mode + 0.5);
  if (mode == 0) {
    // a plane sweeping through the object: its intersection with every face is a line
    vec3 n = normalize(vec3(sin(t * 0.7), 0.55, cos(t * 0.7)));
    float d = dot(P, n) - (fract(t * 0.25) * 2.4 - 0.4);
    float g = abs(fract(dot(P, n) / p_size) - 0.5) / max(fwidth(dot(P, n) / p_size), 1e-5);
    col += p_color * (1.0 - smoothstep(0.0, p_width, g)) * 0.35;
    float front = abs(d) / max(fwidth(d), 1e-5);
    col += p_accent * (1.0 - smoothstep(0.0, p_width * 2.0, front)) * 1.2;
    col += p_accent * 0.25 * exp(-max(d, 0.0) * 18.0) * step(0.0, d);
  } else if (mode == 1) {
    vec3 c = floor(P / p_size + vec3(0.0, t, 0.0));
    float par = mod(c.x + c.y + c.z, 2.0);
    vec3 g = abs(fract(P / p_size + vec3(0.0, t, 0.0) + 0.5) - 0.5) / max(fwidth(P / p_size), vec3(1e-5));
    vec3 w = 1.0 - abs(s.nrm);
    float e = 1e3; for (int i = 0; i < 3; i++) if (w[i] > 0.2) e = min(e, g[i]);
    col = mix(p_color * 0.06, p_color * 0.5, par);
    col = mix(col, p_accent, 1.0 - smoothstep(0.0, p_width, e));
  } else if (mode == 2) {
    float r = length(P - vec3(0.0, 0.4, 0.0));
    float k = r / p_size - t * 2.0;
    float g = abs(fract(k) - 0.5) / max(fwidth(k), 1e-5);
    col = p_color * (1.0 - smoothstep(0.0, p_width, g)) * (0.4 + 0.6 * step(0.5, fract(floor(k) * 0.37)));
    col += p_accent * 0.15 * smoothstep(0.4, 0.0, abs(fract(k * 0.25) - 0.5));
  } else {
    float k = (P.x + P.y * 0.35 + P.z * 0.8) / p_size + t * 3.0;
    float fw = max(fwidth(k), 1e-5);
    float sq = smoothstep(0.5 - fw, 0.5 + fw, fract(k)) * (1.0 - smoothstep(1.0 - fw, 1.0, fract(k)));
    col = mix(p_color * 0.04, p_color * 0.7, sq);
  }
  return vec4(col, 1.0);
}
`,
};

export const audioField = {
  id: 'audio', name: 'Audio resonance', group: 'Generative',
  description: 'Microphone spectrum mapped onto the object: height on the object is frequency, brightness is energy, bass pushes slow shells outward from the centre. Calm by default — turn up "drive" for a club.',
  needs: ['audio'],
  params: {
    drive: { value: 0.6, min: 0, max: 2 },
    lowHz: { value: 0.0, min: 0, max: 0.5 },
    height: { value: 0.9, min: 0.2, max: 3 },
    color: { type: 'color', value: '#77d7ff' },
    bass: { type: 'color', value: '#ff9a3c' },
  },
  glsl: /* glsl */ `
vec4 shade(Surf s){
  float h = clamp(s.pos.y / p_height, 0.0, 1.0);
  float bin = mix(p_lowHz, 1.0, h);
  float mag = texture(tSpectrum, vec2(bin, 0.5)).r;
  float contour = abs(fract(s.pos.y * 40.0) - 0.5) / max(fwidth(s.pos.y * 40.0), 1e-5);
  float line = 1.0 - smoothstep(0.0, 1.2, contour);
  vec3 col = p_color * (0.04 + line * mag * 1.4 * p_drive);
  col += p_color * mag * mag * 0.35 * p_drive;
  float r = length(s.pos - vec3(0.0, 0.4, 0.0));
  float shell = sin(r * 18.0 - uTime * 2.5);
  col += p_bass * smoothstep(0.92, 1.0, shell) * uAudio.y * 1.5 * p_drive;
  col *= mix(0.5, 1.0, s.ao);
  return vec4(col, 1.0);
}
`,
};
