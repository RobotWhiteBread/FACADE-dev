// Exposing hidden craft. If you built the piece, you know what is inside it:
// the dovetails behind the drawer front, the tenons in the rails, the grain
// direction of every board. Project it back onto the surface, X-ray style,
// and visualise the bending stress in each shelf from the loads the camera
// sees sitting on it.

export const xray = {
  id: 'xray', name: 'Joinery X-ray + stress', group: 'Craft',
  description: 'Hidden joinery (dovetails, tenons, dowels, screws) traced through the surface from the solved projector pose; grain flow on every board; live bending stress in shelves under the loads detected by the camera.',
  params: {
    xray: { value: 1, min: 0, max: 2 },
    depthFade: { value: 0.05, min: 0.005, max: 0.3 },
    grain: { value: 0.35, min: 0, max: 1 },
    flow: { value: 0.12, min: 0, max: 1 },
    stress: { value: 1, min: 0, max: 2 },
    stressRef: { value: 1.0, min: 0.05, max: 20 },
    contours: { value: true },
  },
  makeUniforms: () => ({ tHidden: { value: null }, uHasHidden: { value: 0 } }),
  uniformDecls: 'uniform sampler2D tHidden; uniform float uHasHidden; uniform sampler2D tBeams;',
  glsl: /* glsl */ `
vec4 beamTexel(float part, float k){ return texture(tBeams, vec2((part * 4.0 + k + 0.5) / 256.0, 0.5)); }
vec3 kindColor(float k){
  if (k < 1.5) return vec3(0.35, 0.85, 1.0);   // dovetail
  if (k < 2.5) return vec3(0.45, 1.0, 0.55);   // tenon / dado
  if (k < 3.5) return vec3(1.0, 0.72, 0.3);    // dowel
  return vec3(0.85, 0.85, 0.95);               // screw
}
vec3 stressPalette(float x){
  x = clamp(x, 0.0, 1.0);
  return mix(mix(vec3(0.02, 0.06, 0.22), vec3(0.05, 0.55, 0.6), smoothstep(0.0, 0.4, x)), mix(vec3(0.95, 0.7, 0.2), vec3(1.0, 0.18, 0.1), smoothstep(0.75, 1.0, x)), smoothstep(0.4, 0.8, x));
}
vec4 shade(Surf s){
  vec3 col = vec3(0.03) * s.ao;
  // grain flow: streamlines along each board's grain direction
  vec3 g = grainDir(s);
  vec3 ac = normalize(cross(g, s.nrm) + vec3(1e-4));
  float along = dot(s.pos, g), across = dot(s.pos, ac);
  float fib = snoise(vec3(along * 3.0 - uTime * p_flow, across * 140.0, max(s.part, 0.0) * 3.7 + s.id));
  col += vec3(0.95, 0.68, 0.38) * smoothstep(0.55, 0.95, fib) * 0.25 * p_grain;
  // X-ray of the hidden parts (rendered separately from the projector pose)
  if (uHasHidden > 0.5) {
    vec4 h = sampleRT(tHidden, s.suv);
    if (h.a > 0.5) {
      float dv = length(s.pos - uProjPos);
      float behind = h.g - dv;
      if (behind > -0.002) {
        vec2 px = 1.0 / uRes;
        float e = 0.0;
        for (int i = 0; i < 4; i++) {
          vec2 o = vec2(i == 0 ? 1.0 : (i == 1 ? -1.0 : 0.0), i == 2 ? 1.0 : (i == 3 ? -1.0 : 0.0)) * px * 1.5;
          vec4 n = sampleRT(tHidden, s.suv + o);
          e = max(e, n.a < 0.5 ? 1.0 : (abs(n.r - h.r) > 0.5 ? 1.0 : smoothstep(0.003, 0.012, abs(n.g - h.g)) + smoothstep(0.15, 0.4, abs(n.b - h.b))));
        }
        float fade = exp(-max(behind, 0.0) / p_depthFade);
        vec3 kc = kindColor(h.r);
        float scan = 0.7 + 0.3 * sin(s.pos.y * 120.0 - uTime * 2.0);
        col += kc * (min(e, 1.0) * 1.1 + 0.12 * scan) * fade * p_xray;
      }
    }
  }
  // bending stress in shelves: closed-form beam theory per part
  if (s.part >= 0.0 && p_stress > 0.0) {
    vec4 b0 = beamTexel(s.part, 0.0);
    if (b0.w > 0.0) {
      vec4 b1 = beamTexel(s.part, 1.0), b2 = beamTexel(s.part, 2.0), b3 = beamTexel(s.part, 3.0);
      vec3 start = b0.xyz, axis = b1.xyz, up = b2.xyz; float L = b0.w, t = b1.w, d = b2.w, E = b3.x, MOR = b3.y, w = b3.z;
      vec3 dax = normalize(cross(axis, up));
      float x = clamp(dot(s.pos - start, axis), 0.0, L);
      float y = clamp(dot(s.pos - start, up), -t * 0.5, t * 0.5);
      float I = d * t * t * t / 12.0;
      float M = w * x * (L - x) * 0.5;
      for (int i = 0; i < 8; i++) {
        if (float(i) >= uLoadCount) break;
        vec4 ld = uLoads[i];
        vec3 rel = ld.xyz - start;
        float a = dot(rel, axis), hgt = dot(rel, up), dd = dot(rel, dax);
        if (a < 0.0 || a > L || hgt < -0.01 || hgt > 0.5 || abs(dd) > d * 0.5 + 0.05) continue;
        M += x <= a ? ld.w * (L - a) * x / L : ld.w * a * (L - x) / L;
      }
      float sigma = M * y / I;                 // Pa, + tension (bottom), − compression (top)
      float mpa = abs(sigma) / 1.0e6;
      float k = sqrt(mpa / p_stressRef);
      vec3 sc = stressPalette(k);
      float iso = 0.0;
      if (p_contours > 0.5) { float q = mpa / (p_stressRef * 0.1); iso = 1.0 - smoothstep(0.0, 1.2, abs(fract(q) - 0.5) / max(fwidth(q), 1e-4) - 0.0); iso *= step(0.02, mpa); }
      col = mix(col, sc * 0.9 + iso * 0.3, 0.85 * p_stress);
    }
  }
  return vec4(col, 1.0);
}
`,
  apply(mat, layer, app) {
    const p = app.currentPipeline;
    mat.uniforms.tHidden.value = p?.hidden?.texture ?? null;
    mat.uniforms.uHasHidden.value = p?.hidden && p.hasHidden ? 1 : 0;
  },
};

export const grainFollow = {
  id: 'grain-follow', name: 'Follow the grain', group: 'Craft',
  description: 'Uses the camera\'s measurement of the real surface: light pulses travel along the actual dark grain lines, knots and medullary rays of the wood rather than along a procedural guess.',
  params: {
    intensity: { value: 0.8, min: 0, max: 2 },
    contrast: { value: 6, min: 1, max: 30 },
    speed: { value: 0.25, min: 0, max: 2 },
    wavelength: { value: 0.12, min: 0.02, max: 1 },
    color: { type: 'color', value: '#ffb36b' },
    base: { value: 0.12, min: 0, max: 0.6 },
  },
  glsl: /* glsl */ `
vec4 shade(Surf s){
  vec3 g = grainDir(s);
  float along = dot(s.pos, g);
  float ridge;
  if (uHasK > 0.5) {
    // dark lines in the measured gain map = real grain, knots, joints
    vec2 px = 4.0 / uRes;
    float k0 = luma(sampleData(tK, s.suv).rgb);
    float kb = 0.0;
    for (int i = 0; i < 8; i++) { float a = float(i) * 0.785398; kb += luma(sampleData(tK, s.suv + vec2(cos(a), sin(a)) * px * 2.0).rgb); }
    kb /= 8.0;
    ridge = clamp((kb - k0) / max(kb, 1e-3) * p_contrast, 0.0, 1.0);
  } else {
    vec3 ac = normalize(cross(g, s.nrm) + vec3(1e-4));
    float across = dot(s.pos, ac);
    ridge = smoothstep(0.6, 0.95, sin(across * 220.0 + 4.0 * fbm3(vec3(along * 2.0, across * 10.0, 0.0))) * 0.5 + 0.5);
  }
  float wave = 0.5 + 0.5 * sin(6.2831 * (along / p_wavelength - uTime * p_speed));
  vec3 col = p_color * (p_base * 0.2 + ridge * wave * p_intensity);
  return vec4(col, 1.0);
}
`,
};
