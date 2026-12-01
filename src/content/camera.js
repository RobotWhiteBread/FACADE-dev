// Content that uses the camera loop: optical subtraction (editing how the real
// surface looks), scene awareness (reacting to objects placed on it), the
// generative bridge, plain media, and physical-state reactions.
//
// Appearance editing works through radiometric compensation. The camera has
// measured K, the light each projector pixel gets back from the surface. If
// we want the surface to look like it has appearance T instead, we project
// P = T / K: the camera (and eye) then sees K·P = T. So "erase the seam",
// "bend the shelf", "camouflage the mug" are all just choices of T made by
// editing K itself. The post stage divides by K when compensation is on, so
// these programs output D = T / targetGain.

export const appearance = {
  id: 'appearance', name: 'Optical subtraction', group: 'Camera loop',
  description: 'Edit the real surface\'s own appearance (measured by the camera) and project the difference: erase seams between boards, make grain ripple, make a solid shelf look like it sags, or hide an object by continuing the grain over it. Turn on radiometric compensation.',
  needs: ['radiometric'],
  params: {
    mode: { value: 'erase seams', options: ['erase seams', 'ripple', 'sag', 'camouflage', 'mirror'] },
    amount: { value: 1, min: 0, max: 3 },
    seamThreshold: { value: 0.12, min: 0.02, max: 0.5 },
    radius: { value: 6, min: 1, max: 30 },
    speed: { value: 0.3, min: 0, max: 2 },
    level: { value: 0.55, min: 0.1, max: 1 },
  },
  glsl: /* glsl */ `
vec3 Kat(vec2 suv){ return sampleData(tK, clamp(suv, vec2(0.0), vec2(1.0))).rgb; }
vec4 shade(Surf s){
  if (uHasK < 0.5) {
    // nothing measured yet: show a hint pattern so it is obvious why
    float st = step(0.5, fract((s.px.x + s.px.y) / 40.0));
    return vec4(vec3(0.08 + 0.06 * st, 0.03, 0.03), 1.0);
  }
  vec2 px = 1.0 / uRes;
  vec3 K = Kat(s.suv);
  vec3 T = K;
  int mode = int(p_mode + 0.5);
  if (mode == 0) {
    // seams = thin lines darker than their neighbourhood; fill them from the sides
    vec3 ring = vec3(0.0); float wr = 0.0;
    for (int i = 0; i < 12; i++) {
      float a = float(i) * 0.5236;
      vec2 o = vec2(cos(a), sin(a)) * px * p_radius * 4.0;
      ring += Kat(s.suv + o); wr += 1.0;
    }
    ring /= wr;
    float seam = smoothstep(p_seamThreshold * 0.5, p_seamThreshold, (luma(ring) - luma(K)) / max(luma(ring), 1e-3));
    T = mix(K, ring, seam * clamp(p_amount, 0.0, 1.0));
  } else if (mode == 1) {
    // the grain itself appears to flow: displace the measured appearance
    vec2 d = vec2(sin(s.pos.y * 18.0 + uTime * p_speed * 3.0), cos(s.pos.x * 14.0 - uTime * p_speed * 2.0)) * px * 6.0 * p_amount;
    T = Kat(s.suv + d);
  } else if (mode == 2) {
    // sag: shift the surface's own image downward by a beam-like deflection,
    // and darken the bent side as if it tilted away from the room light
    float u = s.uv.x;
    float sag = sin(3.14159 * clamp(u, 0.0, 1.0));
    float shiftPx = sag * 7.0 * p_amount;
    T = Kat(s.suv - vec2(0.0, shiftPx) * px) * (1.0 - 0.05 * p_amount * sag);
  } else if (mode == 3) {
    // camouflage: where the camera sees an object, continue the surrounding surface over it
    float om = objectMask(s);
    if (om > 0.01) {
      vec3 acc = vec3(0.0); float wa = 0.0;
      for (int i = 0; i < 16; i++) {
        float a = float(i) * 0.3927;
        for (int j = 1; j <= 3; j++) {
          vec2 o = vec2(cos(a), sin(a)) * px * (objectDistance(s) + 12.0 * float(j)) * 1.5;
          vec2 q = s.suv + o;
          float qo = sampleData(tObj, q).r;
          if (qo < 0.05) { acc += Kat(q); wa += 1.0; break; }
        }
      }
      if (wa > 0.0) T = mix(K, acc / wa, om * clamp(p_amount, 0.0, 1.0));
    }
  } else {
    // mirror the surface left-right: the wood grain appears flipped in place
    vec2 q = vec2(1.0 - s.suv.x, s.suv.y);
    T = mix(K, Kat(q), clamp(p_amount, 0.0, 1.0));
  }
  // post divides by K and multiplies by the target gain, so hand it T / gain.
  // level < 1 leaves drive headroom: an edit can only brighten a pixel if it isn't already at full drive.
  return vec4(T * p_level / max(uCompScale, 1e-3), 1.0);
}
`,
};

export const presence = {
  id: 'presence', name: 'Presence (scene-aware)', group: 'Camera loop',
  description: 'Objects placed on the surface are found by comparing what the camera sees with what the projection predicts. They are left dark, cast a soft virtual shadow, and slow ripples spread from them. No sensors in the furniture.',
  needs: ['camloop'],
  params: {
    shadow: { value: 0.75, min: 0, max: 1 },
    shadowOffset: { value: 22, min: 0, max: 80 },
    ripples: { value: 0.6, min: 0, max: 2 },
    glow: { value: 0.35, min: 0, max: 2 },
    base: { type: 'color', value: '#6f6a62' },
    accent: { type: 'color', value: '#ffd8a0' },
  },
  glsl: /* glsl */ `
vec4 shade(Surf s){
  vec3 col = p_base * s.ao;
  if (uHasObj > 0.5) {
    vec2 px = 1.0 / uRes;
    vec2 off = normalize(vec2(-0.6, -1.0)) * p_shadowOffset * px;
    float sh = 0.0;
    for (int i = 0; i < 9; i++) { vec2 j = vec2(float(i % 3) - 1.0, float(i / 3) - 1.0) * px * 6.0; sh += sampleData(tObj, s.suv - off + j).r; }
    sh /= 9.0;
    col *= 1.0 - sh * p_shadow;
    float d = objectDistance(s);
    float rip = sin(d * 0.25 - uTime * 2.0) * exp(-d * 0.012);
    col += p_accent * smoothstep(0.6, 1.0, rip) * 0.25 * p_ripples;
    col += p_accent * exp(-d * 0.08) * p_glow * 0.5;
    col *= 1.0 - objectMask(s);
  }
  return vec4(col, 1.0);
}
`,
};

export const generativeRemote = {
  id: 'generative', name: 'Generative video (bridge)', group: 'Generative',
  description: 'Frames from a local diffusion server (StreamDiffusion / ControlNet), conditioned on depth and normal maps rendered from the projector\'s own viewpoint, so the generated image is already aligned to the object. See python/facade_gen.',
  needs: ['generative'],
  params: { level: { value: 0.9, min: 0, max: 1.5 }, edgeFade: { value: 3, min: 0, max: 20 } },
  glsl: /* glsl */ `
vec4 shade(Surf s){
  if (uHasGen < 0.5) {
    float pulse = 0.5 + 0.5 * sin(uTime * 2.0);
    return vec4(vec3(0.02, 0.03, 0.05) + vec3(0.05, 0.08, 0.12) * pulse * s.ao, 1.0);
  }
  vec3 c = srgb2lin(sampleData(tGen, s.suv).rgb);
  float f = p_edgeFade > 0.0 ? smoothstep(0.0, p_edgeFade, s.edge) * 0.3 + 0.7 : 1.0;
  return vec4(c * p_level * f, 1.0);
}
`,
};

export const media = {
  id: 'media', name: 'Media / camera feed', group: 'Generative',
  description: 'A video, image or live camera mapped through each surface\'s uv (one copy per face), across the whole projector frame, or projected flat through world space.',
  needs: ['canvas'],
  params: { mapping: { value: 'surface', options: ['surface', 'projector', 'world'] }, scale: { value: 1, min: 0.1, max: 4 }, level: { value: 1, min: 0, max: 2 } },
  glsl: /* glsl */ `
vec4 shade(Surf s){
  if (uHasCanvas < 0.5) return vec4(vec3(0.0), 1.0);
  int m = int(p_mapping + 0.5);
  vec2 uv = m == 0 ? s.uv : (m == 1 ? s.suv : vec2(s.pos.x, -s.pos.y) / p_scale + 0.5);
  vec3 c = srgb2lin(texture(tCanvas, vec2(uv.x, 1.0 - uv.y)).rgb);
  return vec4(c * p_level, 1.0);
}
`,
};

export const drawerLight = {
  id: 'drawer-light', name: 'Light spill (sensor)', group: 'Physical',
  description: 'Bound to a sensor channel (a Hall-effect sensor on a drawer, a reed switch on a door). Opening it spills warm light from the opening onto nearby surfaces, with a soft flare at the moment it opens.',
  needs: ['channels'],
  params: {
    channel: { value: 0, min: 0, max: 7, step: 1 },
    position: { type: 'vec3', value: [0.3, 0.55, 0.22] },
    kelvin: { value: 2700, min: 1500, max: 6500 },
    intensity: { value: 1.2, min: 0, max: 4 },
    reach: { value: 0.45, min: 0.05, max: 2 },
    ambient: { value: 0.05, min: 0, max: 0.4 },
  },
  glsl: /* glsl */ `
vec4 shade(Surf s){
  int ch = int(p_channel + 0.5);
  float open = 0.0, ev = -1.0;
  for (int i = 0; i < 8; i++) if (i == ch) { open = uChan[i]; ev = uChanEvent[i]; }
  vec3 Lp = p_position + vec3(0.0, 0.0, open * 0.25);
  vec3 L = Lp - s.pos; float d = length(L); L /= d;
  float fall = exp(-d / p_reach) / (1.0 + d * d * 4.0);
  float lam = max(dot(s.nrm, L), 0.0) * 0.8 + 0.2;
  float flare = ev >= 0.0 ? exp(-ev * 3.0) * 0.8 : 0.0;
  vec3 warm = blackbody(p_kelvin);
  vec3 col = vec3(p_ambient) * s.ao + warm * (open * open) * fall * lam * p_intensity + warm * flare * exp(-d * 3.0);
  return vec4(col, 1.0);
}
`,
};
