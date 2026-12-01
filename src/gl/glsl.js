// FACADE — shared GLSL. Everything content programs can call lives here.

export const NOISE = /* glsl */ `
// ---- hashing & noise (Ashima simplex 3D, iq value noise, Voronoi) ----
float hash11(float p){ p = fract(p * .1031); p *= p + 33.33; p *= p + p; return fract(p); }
float hash21(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * .1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
vec2 hash22(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * vec3(.1031, .1030, .0973)); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.xx + p3.yz) * p3.zy); }
vec3 hash33(vec3 p3){ p3 = fract(p3 * vec3(.1031, .1030, .0973)); p3 += dot(p3, p3.yxz + 33.33); return fract((p3.xxy + p3.yxx) * p3.zyx); }
vec4 _perm(vec4 x){ return mod(((x * 34.0) + 1.0) * x, 289.0); }
vec4 _tis(vec4 r){ return 1.79284291400159 - 0.85373472095314 * r; }
float snoise(vec3 v){
  const vec2 C = vec2(1.0/6.0, 1.0/3.0); const vec4 D = vec4(0.0, 0.5, 1.0, 2.0);
  vec3 i = floor(v + dot(v, C.yyy)); vec3 x0 = v - i + dot(i, C.xxx);
  vec3 g = step(x0.yzx, x0.xyz); vec3 l = 1.0 - g; vec3 i1 = min(g.xyz, l.zxy); vec3 i2 = max(g.xyz, l.zxy);
  vec3 x1 = x0 - i1 + C.xxx; vec3 x2 = x0 - i2 + C.yyy; vec3 x3 = x0 - D.yyy;
  i = mod(i, 289.0);
  vec4 p = _perm(_perm(_perm(i.z + vec4(0.0, i1.z, i2.z, 1.0)) + i.y + vec4(0.0, i1.y, i2.y, 1.0)) + i.x + vec4(0.0, i1.x, i2.x, 1.0));
  float n_ = 1.0/7.0; vec3 ns = n_ * D.wyz - D.xzx;
  vec4 j = p - 49.0 * floor(p * ns.z * ns.z); vec4 x_ = floor(j * ns.z); vec4 y_ = floor(j - 7.0 * x_);
  vec4 x = x_ * ns.x + ns.yyyy; vec4 y = y_ * ns.x + ns.yyyy; vec4 h = 1.0 - abs(x) - abs(y);
  vec4 b0 = vec4(x.xy, y.xy); vec4 b1 = vec4(x.zw, y.zw);
  vec4 s0 = floor(b0) * 2.0 + 1.0; vec4 s1 = floor(b1) * 2.0 + 1.0; vec4 sh = -step(h, vec4(0.0));
  vec4 a0 = b0.xzyw + s0.xzyw * sh.xxyy; vec4 a1 = b1.xzyw + s1.xzyw * sh.zzww;
  vec3 p0 = vec3(a0.xy, h.x); vec3 p1 = vec3(a0.zw, h.y); vec3 p2 = vec3(a1.xy, h.z); vec3 p3 = vec3(a1.zw, h.w);
  vec4 norm = _tis(vec4(dot(p0,p0), dot(p1,p1), dot(p2,p2), dot(p3,p3)));
  p0 *= norm.x; p1 *= norm.y; p2 *= norm.z; p3 *= norm.w;
  vec4 m = max(0.6 - vec4(dot(x0,x0), dot(x1,x1), dot(x2,x2), dot(x3,x3)), 0.0); m = m * m;
  return 42.0 * dot(m*m, vec4(dot(p0,x0), dot(p1,x1), dot(p2,x2), dot(p3,x3)));
}
float fbm(vec3 p){ float a = 0.5, s = 0.0; for (int i = 0; i < 5; i++){ s += a * snoise(p); p = p * 2.02 + 17.1; a *= 0.5; } return s; }
float fbm3(vec3 p){ float a = 0.5, s = 0.0; for (int i = 0; i < 3; i++){ s += a * snoise(p); p = p * 2.03 + 11.7; a *= 0.5; } return s; }
float ridged(vec3 p){ float a = 0.5, s = 0.0; for (int i = 0; i < 4; i++){ s += a * (1.0 - abs(snoise(p))); p *= 2.1; a *= 0.5; } return s; }
// Voronoi: x = distance to nearest, y = distance to second nearest, z = cell id
vec3 voronoi3(vec3 p){
  vec3 b = floor(p), f = fract(p); float d1 = 8.0, d2 = 8.0, id = 0.0;
  for (int k = -1; k <= 1; k++) for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++){
    vec3 g = vec3(i, j, k); vec3 o = hash33(b + g); vec3 r = g + o - f; float d = dot(r, r);
    if (d < d1){ d2 = d1; d1 = d; id = dot(b + g, vec3(1.0, 57.0, 113.0)); } else if (d < d2) d2 = d;
  }
  return vec3(sqrt(d1), sqrt(d2), hash11(id));
}
`;

export const COLOR = /* glsl */ `
vec3 srgb2lin(vec3 c){ return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
vec3 lin2srgb(vec3 c){ c = max(c, 0.0); return mix(c * 12.92, 1.055 * pow(c, vec3(1.0/2.4)) - 0.055, step(0.0031308, c)); }
float luma(vec3 c){ return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
vec3 hsv2rgb(vec3 c){ vec3 p = abs(fract(c.xxx + vec3(1.0, 2.0/3.0, 1.0/3.0)) * 6.0 - 3.0); return c.z * mix(vec3(1.0), clamp(p - 1.0, 0.0, 1.0), c.y); }
vec3 cosPalette(float t, vec3 a, vec3 b, vec3 c, vec3 d){ return a + b * cos(6.28318 * (c * t + d)); }
// Planckian locus approximation, linear RGB, normalised so max = 1
vec3 blackbody(float K){
  K = clamp(K, 1000.0, 40000.0) / 100.0; vec3 c;
  c.r = K <= 66.0 ? 1.0 : clamp(1.292936 * pow(K - 60.0, -0.1332047592), 0.0, 1.0);
  c.g = K <= 66.0 ? clamp(0.3900816 * log(K) - 0.6318414, 0.0, 1.0) : clamp(1.1298909 * pow(K - 60.0, -0.0755148492), 0.0, 1.0);
  c.b = K >= 66.0 ? 1.0 : (K <= 19.0 ? 0.0 : clamp(0.5432068 * log(K - 10.0) - 1.1962541, 0.0, 1.0));
  return srgb2lin(c);
}
vec3 aces(vec3 x){ return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }
`;

export const UTIL = /* glsl */ `
#define PI 3.14159265359
#define TAU 6.28318530718
float sat(float x){ return clamp(x, 0.0, 1.0); }
float remap(float x, float a, float b){ return clamp((x - a) / (b - a), 0.0, 1.0); }
mat2 rot2(float a){ float c = cos(a), s = sin(a); return mat2(c, -s, s, c); }
float sdBox2(vec2 p, vec2 b){ vec2 d = abs(p) - b; return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0); }
float sdSegment(vec2 p, vec2 a, vec2 b){ vec2 pa = p - a, ba = b - a; float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0); return length(pa - ba * h); }
// Anti-aliased line of width w (in the same units as d), using screen derivatives
float aaLine(float d, float w){ float fw = max(fwidth(d), 1e-5); return 1.0 - smoothstep(w * 0.5 - fw * 0.5, w * 0.5 + fw * 0.5, abs(d)); }
float aaStep(float edge, float x){ float fw = max(fwidth(x), 1e-5); return smoothstep(edge - fw * 0.5, edge + fw * 0.5, x); }
// Ray / axis-aligned box. Returns (tNear, tFar); miss if tNear > tFar.
vec2 rayBox(vec3 ro, vec3 rd, vec3 bmin, vec3 bmax){
  vec3 inv = 1.0 / rd; vec3 t0 = (bmin - ro) * inv, t1 = (bmax - ro) * inv;
  vec3 tmin = min(t0, t1), tmax = max(t0, t1);
  return vec2(max(max(tmin.x, tmin.y), tmin.z), min(min(tmax.x, tmax.y), tmax.z));
}
`;

/** The surface record every content program receives. */
export const SURF = /* glsl */ `
uniform sampler2D tG0, tG1, tG2, tGeo, tEdgeRT;
uniform vec2 uRes;          // projector resolution (px)
uniform float uTime, uFrame;
uniform vec3 uEye;          // viewer eye position (world, m) — head tracking
uniform vec4 uAudio;        // level, bass, mid, treble (0..1, smoothed)
uniform sampler2D tSpectrum; // 256×1 log-frequency magnitudes
uniform float uChan[8];     // sensor / control channels 0..1
uniform float uChanEvent[8];// seconds since channel crossed its threshold (or −1)
uniform vec3 uSunDir, uSunColor, uSkyColor; // toward sun; linear
uniform vec3 uWind;         // xz direction * speed (m/s), y = gust 0..1
uniform float uCloud;       // 0..1
uniform sampler2D tK, tA;   // projector-space radiometric gain / ambient (from camera)
uniform float uHasK;
uniform sampler2D tCamP;    // live camera warped into projector space (linear)
uniform float uHasCam;
uniform sampler2D tObj;     // r: object mask, g: distance to nearest object (px/256), b: object height proxy
uniform float uHasObj;
uniform sampler2D tGen;     // generative bridge frame (projector space, sRGB)
uniform float uHasGen;
uniform sampler2D tCanvas;  // 2D media (video / image / camera)
uniform float uHasCanvas;
uniform sampler2D tPanels;  // 3 texels per panel: origin, u, v (world m)
uniform float uPanelCount;
uniform sampler2D tParts;   // per-part: grain dir (xyz) + kind (w)
uniform vec4 uLoads[8];     // world xyz + newtons
uniform float uLoadCount;
uniform vec3 uLight;        // a movable virtual point light (world)
uniform mat4 uProjVP;       // projector view-projection (when a pose is solved)
uniform vec3 uProjPos;      // projector centre (world)
uniform float uHasProj;
uniform float uCompScale;   // radiometric target gain (for appearance editing)

struct Surf {
  vec3 pos;     // world position (m)
  vec3 nrm;     // world normal
  vec2 uv;      // surface-local uv (quads: 0..1, top-left origin) or mesh uv
  float id;     // surface index (quads 0..63, mesh parts 64+)
  float part;   // model part index (−1 for quads)
  float cover;  // 0..1 coverage after edge feather/choke
  float edge;   // distance to nearest physical edge or crease, projector px
  float ao;     // ambient occlusion 1 = open, 0 = buried
  float convex; // 0..1 convex-edge strength
  float crease; // 0..1 any crease (convex or concave)
  vec2 px;      // projector pixel, top-left origin
  vec2 suv;     // projector uv, top-left origin
  vec3 view;    // unit vector from surface toward the eye
};

vec2 glUV(vec2 suv){ return vec2(suv.x, 1.0 - suv.y); }      // for sampling render targets
vec4 sampleRT(sampler2D t, vec2 suv){ return texture(t, glUV(suv)); }
vec4 sampleData(sampler2D t, vec2 suv){ return texture(t, suv); } // DataTextures are stored top-row-first

Surf readSurf(vec2 fragCoord){
  Surf s;
  vec2 uv = fragCoord / uRes;
  vec4 g0 = texture(tG0, uv), g1 = texture(tG1, uv), g2 = texture(tG2, uv), ge = texture(tGeo, uv);
  s.pos = g0.xyz; s.cover = g0.w * texture(tEdgeRT, uv).g;
  s.nrm = normalize(g1.xyz + 1e-6); s.id = g1.w - 1.0;
  s.uv = g2.xy; s.part = g2.z - 1.0; s.edge = ge.w;
  s.ao = ge.x; s.convex = ge.y; s.crease = ge.z;
  s.px = vec2(fragCoord.x, uRes.y - fragCoord.y);
  s.suv = s.px / uRes;
  s.view = normalize(uEye - s.pos);
  return s;
}

// Radiometric helpers: what the camera measured for this projector pixel.
vec3 surfaceGain(Surf s){ return uHasK > 0.5 ? sampleData(tK, s.suv).rgb : vec3(1.0); }
vec3 surfaceAmbient(Surf s){ return uHasK > 0.5 ? sampleData(tA, s.suv).rgb : vec3(0.0); }
float objectMask(Surf s){ return uHasObj > 0.5 ? sampleData(tObj, s.suv).r : 0.0; }
float objectDistance(Surf s){ return uHasObj > 0.5 ? sampleData(tObj, s.suv).g * 256.0 : 1e4; }

// Panel frames (quads and model faces) for geometry-aware effects.
void panelFrame(float i, out vec3 o, out vec3 u, out vec3 v){
  float w = max(uPanelCount * 3.0, 1.0);
  o = texture(tPanels, vec2((i * 3.0 + 0.5) / w, 0.5)).xyz;
  u = texture(tPanels, vec2((i * 3.0 + 1.5) / w, 0.5)).xyz;
  v = texture(tPanels, vec2((i * 3.0 + 2.5) / w, 0.5)).xyz;
}
vec4 partInfo(float part){ return texture(tParts, vec2((part + 0.5) / 64.0, 0.5)); }
// Grain direction: parts carry it; quads default to their own u axis (horizontal boards).
vec3 grainDir(Surf s){
  if (s.part >= 0.0) { vec4 p = partInfo(s.part); if (dot(p.xyz, p.xyz) > 0.01) return normalize(p.xyz); }
  if (s.id >= 0.0 && s.id < 64.0 && uPanelCount > 0.0) { vec3 o, u, v; panelFrame(s.id, o, u, v); return normalize(u); }
  return vec3(1.0, 0.0, 0.0);
}
float channel(int i){ return uChan[i]; }

// Screen-space shadows in projector space: march toward the light and ask the
// G-buffer whether something the projector can see sits in the way. Only
// occluders visible to the projector count, which for a cabinet lit from the
// front (lips of cubbies, the top overhang) is exactly the set that matters.
float ssShadow(Surf s, vec3 L){
  if (uHasProj < 0.5) return 1.0;
  vec3 P = s.pos + s.nrm * 0.004;
  for (int i = 1; i <= 28; i++) {
    float d = 0.003 * float(i) + 0.0011 * float(i * i);
    vec3 q = P + L * d;
    vec4 c = uProjVP * vec4(q, 1.0);
    if (c.w <= 0.0) break;
    vec2 ndc = c.xy / c.w;
    if (abs(ndc.x) > 1.0 || abs(ndc.y) > 1.0) break;
    vec2 uv = ndc * 0.5 + 0.5;
    vec4 g1 = texture(tG1, uv);
    if (g1.w < 0.5) continue;
    vec3 gp = texture(tG0, uv).xyz;
    float dq = length(q - uProjPos), dg = length(gp - uProjPos);
    if (dq > dg + 0.006 && dq < dg + 0.45) return 0.0;
  }
  return 1.0;
}
`;

export const LIB = NOISE + COLOR + UTIL;

export const FULLSCREEN_VERT = /* glsl */ `
out vec2 vUv;
void main(){ vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;
