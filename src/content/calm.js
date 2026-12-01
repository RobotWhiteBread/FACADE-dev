// Calm technology: light that could plausibly be real. Projected afternoon
// sun at the sun's actual angle for your location and time, filtered through
// a window and swaying leaves whose motion follows the live wind outside.

export const sunlight = {
  id: 'sunlight', name: 'Afternoon sun', group: 'Calm',
  description: 'Real sun position (NOAA algorithm) for your latitude/longitude and time; leaf shadows sway with live wind from Open-Meteo; clouds dim and soften it. Self-shadowing from the object when a projector pose is solved.',
  needs: ['sun'],
  params: {
    intensity: { value: 0.9, min: 0, max: 2 },
    window: { value: true },
    pane: { value: 0.45, min: 0.15, max: 1.2 },
    leaves: { value: 0.55, min: 0, max: 1 },
    softness: { value: 0.12, min: 0.01, max: 0.5 },
    fill: { value: 0.05, min: 0, max: 0.3 },
    shadows: { value: true },
  },
  glsl: /* glsl */ `
float leafGobo(vec2 g, float t){
  float wind = length(uWind.xz);
  vec2 sway = vec2(sin(t * (0.6 + wind * 0.25) + g.y * 1.7), cos(t * (0.45 + wind * 0.2) + g.x * 1.3)) * (0.01 + 0.012 * wind) * (1.0 + uWind.y);
  vec2 q = g + sway;
  float canopy = fbm3(vec3(q * 2.1, 0.0)) + 0.5 * fbm3(vec3(q * 6.3 + 4.0, t * 0.02));
  float soft = p_softness * 0.5;
  float gaps = smoothstep(p_leaves - 0.25 - soft, p_leaves - 0.25 + soft, -canopy);
  // branches: thin dark curves
  float br = ridged(vec3(q.x * 1.6 + 0.3 * sin(q.y * 2.0), q.y * 0.9, 2.0));
  gaps *= 1.0 - smoothstep(0.86, 0.96, br) * 0.85 * step(0.05, p_leaves);
  return mix(1.0, gaps, step(0.01, p_leaves));
}
float windowGobo(vec2 g){
  vec2 c = abs(fract(g / p_pane + 0.5) - 0.5) * p_pane;
  float m = min(c.x, c.y);
  return smoothstep(0.012, 0.012 + p_softness * 0.08, m);
}
vec4 shade(Surf s){
  vec3 L = normalize(uSunDir);
  float up = L.y;
  vec3 sunCol = uSunColor * (1.0 - 0.85 * uCloud);
  float lambert = max(dot(s.nrm, L), 0.0);
  vec3 e1 = normalize(cross(L, vec3(0.0, 1.0, 0.0)) + vec3(1e-4, 0.0, 0.0));
  vec3 e2 = cross(e1, L);
  vec2 g = vec2(dot(s.pos, e1), dot(s.pos, e2));
  float gobo = leafGobo(g, uTime);
  if (p_window > 0.5) gobo *= windowGobo(g + vec2(0.13, 0.31));
  // passing clouds: slow intensity drift
  gobo *= 1.0 - uCloud * 0.6 * smoothstep(0.0, 0.6, fbm3(vec3(uTime * 0.01, 3.0, 1.0)) + 0.3);
  float shadow = p_shadows > 0.5 ? ssShadow(s, L) : 1.0;
  vec3 direct = sunCol * lambert * gobo * shadow * step(0.0, up);
  vec3 sky = uSkyColor * p_fill * (0.5 + 0.5 * s.nrm.y) * s.ao;
  return vec4((direct + sky) * p_intensity, 1.0);
}
`,
};

export const caustics = {
  id: 'caustics', name: 'Water light', group: 'Calm',
  description: 'Barely-there caustics, as if light bounced off a basin of water. The room\'s sound gently disturbs the surface — conversation ripples it, silence stills it.',
  needs: ['audio'],
  params: {
    intensity: { value: 0.9, min: 0, max: 2 },
    scale: { value: 3.0, min: 0.5, max: 12 },
    speed: { value: 0.25, min: 0, max: 2 },
    react: { value: 0.8, min: 0, max: 3 },
    tint: { type: 'color', value: '#9fe7ff' },
  },
  glsl: /* glsl */ `
float caustic(vec2 p, float t){
  vec2 i = p; float c = 1.0; float inten = 0.005;
  for (int n = 0; n < 5; n++) {
    float tt = t * (1.0 - (3.5 / float(n + 1)));
    i = p + vec2(cos(tt - i.x) + sin(tt + i.y), sin(tt - i.y) + cos(tt + i.x));
    c += 1.0 / length(vec2(p.x / (sin(i.x + tt) / inten), p.y / (cos(i.y + tt) / inten)));
  }
  c /= 5.0; c = 1.17 - pow(c, 1.4);
  return pow(abs(c), 8.0);
}
vec4 shade(Surf s){
  float stir = 1.0 + uAudio.x * p_react * 2.0;
  vec2 p = (s.pos.xz + s.pos.yy * vec2(0.35, -0.25)) * p_scale;
  p += vec2(snoise(vec3(p * 0.3, uTime * 0.2)), snoise(vec3(p * 0.3 + 7.0, uTime * 0.2))) * 0.15 * uAudio.x * p_react;
  float c = caustic(mod(p, 6.2831) + 6.2831, uTime * p_speed * stir);
  vec3 col = p_tint * (0.06 + c * 1.2) * p_intensity * (0.5 + 0.5 * s.ao);
  return vec4(col, 1.0);
}
`,
};
