// Material synthesiser: "prompt" the object into frost, driftwood, wet slate,
// embers, moss, verdigris or kintsugi. No neural network: each material is a
// procedural shader conditioned on the object's real geometry (edges,
// creases, occlusion, up-facing faces, grain direction), so frost starts at
// the edges, moss gathers in the recesses, embers glow in the crevices and
// water runs downhill. Growth is animated, so "slowly frost over" is literal.

const MATERIALS = ['frost', 'driftwood', 'slate', 'ember', 'moss', 'verdigris', 'kintsugi', 'bare'];
const LEXICON = [
  [0, /fros|ice|icy|snow|winter|freez|rime|hoar|glacier|cold|crystal/],
  [1, /drift|weather|bleach|aged|salt|sea|beach|barn|sun-?baked|old wood|silver/],
  [2, /slate|wet|rain|stone|storm|damp|river|shale|drench|dew/],
  [3, /smo?ld|ember|fire|burn|char|ash|lava|coal|heat|scorch|kiln|glow/],
  [4, /moss|forest|lichen|fern|overgrown|green|ivy|garden|wild|grow/],
  [5, /verdigris|patina|copper|bronze|rust|oxid|brass|metal|corrod/],
  [6, /kintsugi|gold|gild|crack|broken|repair|mend|shatter/],
];

export function parsePrompt(text = '') {
  const t = text.toLowerCase();
  const w = new Array(8).fill(0);
  for (const [i, re] of LEXICON) { const m = t.match(new RegExp(re, 'g')); if (m) w[i] += m.length; }
  let sum = w.reduce((a, b) => a + b, 0);
  if (!sum) { w[7] = 1; sum = 1; }
  let duration = 14;
  if (/slow|gradual|over (an? )?(hour|minute)|creep|gentle|quiet/.test(t)) duration = 45;
  if (/quick|sudden|fast|instant|flash|snap/.test(t)) duration = 3;
  return { weights: w.map((x) => x / sum), duration, names: MATERIALS.filter((_, i) => w[i] > 0) };
}

const runtime = new Map();

export const materialSynth = {
  id: 'material-synth', name: 'Material synthesiser', group: 'Generative',
  description: 'Type what the object should become. Procedural materials grow over the real geometry: frost from the edges, moss into recesses, embers in crevices, rivulets downhill, gold along the seams.',
  params: {
    prompt: { type: 'text', value: 'driftwood' },
    level: { value: 0.85, min: 0, max: 1.5 },
    base: { value: 0.35, min: 0, max: 1 },
    aroundObjects: { value: true },
    restart: { type: 'button' },
  },
  makeUniforms: () => ({ uW: { value: new Array(8).fill(0) }, uP: { value: new Array(8).fill(0) } }),
  uniformDecls: 'uniform float uW[8]; uniform float uP[8];',
  apply(mat, layer, app) {
    let rt = runtime.get(layer.id);
    const prompt = layer.params?.prompt ?? 'driftwood';
    const now = app.clock.time, dt = Math.min(0.1, app.clock.dt);
    if (!rt) { rt = { w: new Array(8).fill(0), p: new Array(8).fill(0), prompt: null, parsed: null }; runtime.set(layer.id, rt); }
    if (rt.prompt !== prompt || layer._restart) {
      rt.prompt = prompt; rt.parsed = parsePrompt(prompt);
      if (layer._restart) { rt.p.fill(0); layer._restart = false; }
    }
    const { weights, duration } = rt.parsed;
    const k = 1 - Math.exp(-dt / Math.max(0.5, duration / 4));
    for (let i = 0; i < 8; i++) {
      rt.w[i] += (weights[i] - rt.w[i]) * k;
      const dir = weights[i] > 0 ? 1 : -1.5;
      rt.p[i] = Math.min(1, Math.max(0, rt.p[i] + (dir * dt) / duration));
    }
    if (app.state.view.freezeGrowth) rt.p.fill(1);
    mat.uniforms.uW.value = rt.w; mat.uniforms.uP.value = rt.p;
    void now;
  },
  glsl: /* glsl */ `
float edgeFrac(Surf s){ return s.edge / uRes.y; }
float growth(Surf s, float prog, float bias, float nscale){
  float seed = edgeFrac(s) * 5.0 - s.convex * 0.3 + bias + 0.35 * fbm3(s.pos * nscale);
  if (uHasObj > 0.5 && p_aroundObjects > 0.5) seed = min(seed, objectDistance(s) / uRes.y * 5.0 - 0.1);
  return smoothstep(0.0, 0.08, prog * 1.6 - seed);
}
vec3 Hvec(Surf s){ return normalize(normalize(uLight - s.pos) + s.view); }

vec3 frostM(Surf s, out float cov){
  cov = growth(s, uP[0], 0.0, 6.0);
  vec3 v = voronoi3(s.pos * 55.0);
  float facet = smoothstep(0.0, 0.06, v.y - v.x);
  float fern = ridged(s.pos * 28.0 + vec3(0.0, 3.0, 0.0));
  float dens = smoothstep(0.4, 1.0, fern) * 0.7 + 0.3;
  vec3 c = mix(vec3(0.16, 0.24, 0.36), vec3(0.95, 0.98, 1.0), pow(dens, 1.6));
  c *= 0.6 + 0.4 * facet;
  float glint = step(0.982, hash11(v.z * 91.7 + floor(uTime * 0.7))) * pow(max(dot(s.nrm, Hvec(s)), 0.0), 6.0);
  c += vec3(1.2) * glint;
  c *= mix(0.55, 1.0, s.ao);
  c *= 0.85 + 0.3 * smoothstep(0.05, 0.0, edgeFrac(s));
  return c;
}
vec3 driftM(Surf s, out float cov){
  cov = growth(s, uP[1], -0.1, 3.0);
  vec3 g = grainDir(s);
  vec3 a1 = normalize(cross(g, s.nrm) + vec3(1e-4));
  float along = dot(s.pos, g), across = dot(s.pos, a1);
  float ring = sin(across * 160.0 + fbm3(vec3(along * 2.0, across * 12.0, 0.0)) * 6.0);
  float fiber = snoise(vec3(along * 6.0, across * 260.0, 0.3));
  float crack = smoothstep(0.93, 0.99, ridged(vec3(along * 3.0, across * 90.0, 1.7)));
  vec3 c = vec3(0.62, 0.6, 0.56) * (0.82 + 0.08 * ring + 0.07 * fiber);
  c = mix(c, vec3(0.16, 0.15, 0.14), crack * 0.85);
  c *= mix(0.5, 1.0, s.ao);
  c += vec3(0.12) * s.convex;
  return c;
}
vec3 slateM(Surf s, out float cov){
  cov = growth(s, uP[2], 0.05, 2.0);
  float layers = fbm3(vec3(s.pos.x * 2.0, s.pos.y * 22.0, s.pos.z * 2.0));
  vec3 c = vec3(0.09, 0.1, 0.12) * (0.8 + 0.4 * layers);
  float nh = max(dot(s.nrm, Hvec(s)), 0.0);
  float spec = pow(nh, 80.0) * 1.6 + pow(nh, 12.0) * 0.12;
  vec3 tang = normalize(cross(vec3(0.0, 1.0, 0.0), s.nrm) + vec3(1e-4));
  vec2 rp = vec2(dot(s.pos, tang) * 40.0, s.pos.y * 3.0 + uTime * 0.35);
  float riv = smoothstep(0.75, 0.95, snoise(vec3(rp, 0.0)) * 0.5 + 0.5) * (1.0 - abs(s.nrm.y));
  vec3 dv = voronoi3(vec3(s.pos.x * 30.0, s.pos.y * 30.0 + uTime * 0.6, s.pos.z * 30.0));
  float drop = smoothstep(0.14, 0.05, dv.x) * step(0.72, dv.z);
  c += vec3(0.6, 0.65, 0.7) * (spec + riv * 0.25 + drop * 0.5);
  c *= mix(0.6, 1.0, s.ao);
  return c;
}
vec3 emberM(Surf s, out float cov){
  cov = growth(s, uP[3], -0.05, 4.0);
  vec3 v = voronoi3(s.pos * 18.0);
  float crack = smoothstep(0.08, 0.0, v.y - v.x);
  float heat = 0.5 + 0.5 * fbm3(s.pos * 6.0 + vec3(0.0, -uTime * 0.25, uTime * 0.1));
  heat *= mix(0.65, 1.35, 1.0 - s.ao) * (1.0 + 0.5 * s.crease);
  float flick = 0.75 + 0.25 * sin(uTime * 7.0 + v.z * 40.0) * sin(uTime * 3.1 + v.z * 13.0);
  vec3 glow = blackbody(900.0 + 900.0 * heat) * heat * heat * flick;
  vec3 c = vec3(0.012, 0.01, 0.009) + glow * crack * 1.8 + glow * 0.1 * (1.0 - s.ao);
  return c;
}
vec3 mossM(Surf s, out float cov){
  float habitat = (1.0 - s.ao) * 1.4 + max(s.nrm.y, 0.0) * 0.5 + s.crease * 0.6;
  float n = fbm(s.pos * 9.0);
  cov = smoothstep(0.0, 0.1, uP[4] * 1.4 * habitat - (0.35 + 0.25 * n));
  float fuzz = snoise(s.pos * 180.0) * 0.5 + 0.5;
  vec3 c = mix(vec3(0.05, 0.13, 0.03), vec3(0.22, 0.36, 0.08), smoothstep(-0.3, 0.6, n));
  c *= 0.75 + 0.35 * fuzz;
  return c * mix(0.7, 1.0, s.ao);
}
vec3 verdM(Surf s, out float cov){
  cov = growth(s, uP[5], 0.0, 3.0);
  float streak = fbm3(vec3(s.pos.x * 30.0, s.pos.y * 3.0, s.pos.z * 30.0));
  float pat = smoothstep(-0.2, 0.5, streak + (1.0 - s.ao) * 1.2 - s.convex * 0.8);
  vec3 bronze = vec3(0.42, 0.26, 0.11) * (0.8 + 0.4 * snoise(s.pos * 90.0));
  vec3 patina = vec3(0.22, 0.5, 0.44) * (0.85 + 0.3 * fbm3(s.pos * 25.0));
  vec3 c = mix(bronze, patina, pat);
  c += vec3(0.9, 0.6, 0.3) * pow(max(dot(s.nrm, Hvec(s)), 0.0), 40.0) * (1.0 - pat) * 0.8;
  return c;
}
vec3 kintM(Surf s, out float cov){
  cov = smoothstep(0.0, 0.05, uP[6]);
  vec3 v = voronoi3(s.pos * 3.5);
  float crack = smoothstep(0.035, 0.0, v.y - v.x);
  float seam = (1.0 - smoothstep(1.5, 4.0, s.edge)) * step(0.5, s.crease + (1.0 - step(3.0, s.edge)));
  float reveal = smoothstep(0.0, 0.1, uP[6] * 1.3 - hash11(v.z * 7.3) * 0.8);
  float gold = max(crack * reveal, seam * smoothstep(0.0, 0.3, uP[6]));
  float sh = 0.55 + 0.45 * pow(max(dot(s.nrm, Hvec(s)), 0.0), 6.0) + 0.15 * sin(uTime + s.pos.x * 20.0);
  return mix(vec3(0.06, 0.06, 0.065), vec3(1.0, 0.72, 0.28) * sh, gold);
}

// Each material prefers a habitat; where several are active they compete for
// territory instead of averaging into mud.
vec4 shade(Surf s){
  vec3 base = vec3(0.42, 0.4, 0.37) * mix(0.6, 1.0, s.ao) * p_base;
  float open = s.ao, recess = 1.0 - s.ao;
  vec3 acc = vec3(0.0); float tot = 0.0, coverMax = 0.0, cov; vec3 m;
  #define ADD(i, fn, habitat) if (uW[i] > 0.002) { m = fn(s, cov); float w = uW[i] * cov * (habitat); w = w * w * w * w; acc += m * w; tot += w; coverMax = max(coverMax, cov); }
  ADD(0, frostM, mix(0.35, 1.0, open) * (0.7 + 0.6 * s.convex))
  ADD(1, driftM, mix(0.5, 1.0, open))
  ADD(2, slateM, 1.0)
  ADD(3, emberM, mix(0.6, 1.3, recess) + s.crease)
  ADD(4, mossM, mix(0.25, 1.6, recess) + max(s.nrm.y, 0.0) * 0.4)
  ADD(5, verdM, mix(0.6, 1.2, recess))
  ADD(6, kintM, 1.0)
  vec3 col = tot > 0.0 ? mix(base, acc / tot, coverMax) : base;
  return vec4(col * p_level, 1.0);
}
`,
};
