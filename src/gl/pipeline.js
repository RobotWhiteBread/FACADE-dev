// FACADE — the output pipeline. One instance per WebGL context (the operator
// view and the projector window each own one; they share the project state
// and every DataTexture, so they always show the same thing).
//
//   1. G-buffer   (on change) per projector pixel: world position, normal,
//                 uv, surface id, edge distance. Quads write it through the
//                 inverse homography; the 3D model writes it by rendering
//                 from the solved projector pose.
//   2. Geometry   (on change) ambient occlusion, convexity, creases, and
//                 jump-flood distance fields to silhouettes and features.
//   3. Masks      (on change) feathered polygons, signed distance per pixel.
//   4. Content    (per frame) each layer shades the G-buffer and blends.
//   5. Post       (per frame) coverage, masks, radiometric compensation,
//                 closed-loop correction, projector gamma.
//   6. Overlay    (per frame, edit mode) 1-px outlines and crosshairs.

import * as THREE from 'three';
import { LIB, SURF, FULLSCREEN_VERT } from './glsl.js';
import { squareToQuad, invertH, quadIsConvex } from '../math/homography.js';
import { glProjection, glView } from '../math/pose.js';

const FS_GEO = (() => {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
  return g;
})();
const FS_CAM = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

export class FullscreenPass {
  constructor() {
    this.mesh = new THREE.Mesh(FS_GEO);
    this.mesh.frustumCulled = false;
    this.scene = new THREE.Scene();
    this.scene.add(this.mesh);
  }
  render(renderer, material, target, clear = true) {
    this.mesh.material = material;
    renderer.setRenderTarget(target);
    if (clear) renderer.clear();
    renderer.render(this.scene, FS_CAM);
  }
}

export function makeRT(w, h, { type = THREE.UnsignedByteType, filter = THREE.LinearFilter, count = 1, depth = false } = {}) {
  return new THREE.WebGLRenderTarget(w, h, {
    type, format: THREE.RGBAFormat, minFilter: filter, magFilter: filter,
    depthBuffer: depth, stencilBuffer: false, generateMipmaps: false, count,
  });
}

export function shaderMat(frag, uniforms, extra = {}) {
  return new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3, vertexShader: FULLSCREEN_VERT, fragmentShader: frag,
    uniforms, depthTest: false, depthWrite: false, ...extra,
  });
}

/** Uniforms shared by every content layer (and both pipelines): one object, mutated in place. */
export function createCommonUniforms() {
  const blackData = (w = 1, h = 1, v = 0) => { const t = new THREE.DataTexture(new Float32Array(w * h * 4).fill(v), w, h, THREE.RGBAFormat, THREE.FloatType); t.needsUpdate = true; return t; };
  return {
    uTime: { value: 0 }, uFrame: { value: 0 },
    uEye: { value: new THREE.Vector3(0, 1.6, 3) },
    uAudio: { value: new THREE.Vector4() },
    tSpectrum: { value: blackData(256, 1) },
    uChan: { value: new Array(8).fill(0) },
    uChanEvent: { value: new Array(8).fill(-1) },
    uSunDir: { value: new THREE.Vector3(0.4, 0.5, 0.75).normalize() },
    uSunColor: { value: new THREE.Vector3(1, 0.9, 0.8) },
    uSkyColor: { value: new THREE.Vector3(0.25, 0.3, 0.4) },
    uWind: { value: new THREE.Vector3(1, 0, 0) },
    uCloud: { value: 0 },
    tK: { value: blackData(1, 1, 1) }, tA: { value: blackData() }, uHasK: { value: 0 },
    tCamP: { value: blackData() }, uHasCam: { value: 0 },
    tObj: { value: blackData() }, uHasObj: { value: 0 },
    tGen: { value: blackData() }, uHasGen: { value: 0 },
    tCanvas: { value: blackData() }, uHasCanvas: { value: 0 },
    tPanels: { value: blackData(3, 1) }, uPanelCount: { value: 0 },
    tParts: { value: blackData(64, 1) },
    uLoads: { value: Array.from({ length: 8 }, () => new THREE.Vector4()) }, uLoadCount: { value: 0 },
    uLight: { value: new THREE.Vector3(0, 1.2, 0.6) },
    uProjVP: { value: new THREE.Matrix4() }, uProjPos: { value: new THREE.Vector3() }, uHasProj: { value: 0 },
    uCompScale: { value: 0.5 }, uResponse: { value: 1 },
    tDigits: { value: null },
    tGobo: { value: blackData() },
    tCorr: { value: blackData(1, 1, 1) }, uHasCorr: { value: 0 },
  };
}

// ---------------------------------------------------------------- shaders

const GBUF_QUAD_VERT = /* glsl */ `
uniform vec2 uRes;
void main(){ vec2 n = vec2(position.x / uRes.x * 2.0 - 1.0, 1.0 - position.y / uRes.y * 2.0); gl_Position = vec4(n, 0.0, 1.0); }
`;
const GBUF_QUAD_FRAG = /* glsl */ `
precision highp float;
uniform vec2 uRes;
uniform mat3 uHinv;        // projector px (top-left origin) -> surface (s, t)
uniform vec2 uQ[4];        // destination corners, projector px
uniform vec3 uO, uU, uV;   // 3D frame of the surface (world m)
uniform float uId, uFeather, uChoke, uAffine;
layout(location = 0) out vec4 g0;
layout(location = 1) out vec4 g1;
layout(location = 2) out vec4 g2;
float cross2(vec2 a, vec2 b){ return a.x * b.y - a.y * b.x; }
// Naive textured quad: two triangles, each mapped affinely. Shown for teaching.
vec2 affineST(vec2 p){
  vec2 a = uQ[0], b = uQ[1], c = uQ[2], d = uQ[3];
  // triangle (a, b, c) carries (0,0),(1,0),(1,1); triangle (a, c, d) carries (0,0),(1,1),(0,1)
  float side = cross2(c - a, p - a);
  float sref = cross2(c - a, b - a);
  if (sign(side) == sign(sref)) {
    float den = cross2(b - a, c - a); float u = cross2(p - a, c - a) / den; float v = cross2(b - a, p - a) / den;
    return vec2(0.0) * (1.0 - u - v) + vec2(1.0, 0.0) * u + vec2(1.0, 1.0) * v;
  } else {
    float den = cross2(c - a, d - a); float u = cross2(p - a, d - a) / den; float v = cross2(c - a, p - a) / den;
    return vec2(1.0, 1.0) * u + vec2(0.0, 1.0) * v;
  }
}
void main(){
  vec2 px = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
  // Signed distance to the quad boundary (positive inside). Corners are
  // TL, TR, BR, BL, i.e. clockwise in y-down pixel space.
  float area = 0.0;
  for (int i = 0; i < 4; i++) area += cross2(uQ[i], uQ[(i + 1) % 4]);
  float orient = sign(area);
  float d = 1e9;
  for (int i = 0; i < 4; i++) {
    vec2 a = uQ[i], b = uQ[(i + 1) % 4]; vec2 e = b - a;
    d = min(d, orient * cross2(e, px - a) / max(length(e), 1e-6));
  }
  if (d < 0.0) discard;
  vec3 h = uHinv * vec3(px, 1.0);
  vec2 st = uAffine > 0.5 ? affineST(px) : h.xy / h.z;
  float cover = uFeather > 0.01 ? clamp((d - uChoke) / uFeather, 0.0, 1.0) : step(uChoke, d);
  vec3 pos = uO + st.x * uU + st.y * uV;
  vec3 n = normalize(cross(uV, uU));
  g0 = vec4(pos, cover);
  g1 = vec4(n, uId + 1.0);
  g2 = vec4(clamp(st, 0.0, 1.0), 0.0, d);
}
`;

const GBUF_MESH_VERT = /* glsl */ `
out vec3 vPos; out vec3 vNrm; out vec2 vUv;
void main(){
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vPos = wp.xyz; vNrm = normalize(mat3(modelMatrix) * normal); vUv = uv;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;
const HIDDEN_FRAG = /* glsl */ `
precision highp float;
in vec3 vPos; in vec3 vNrm; in vec2 vUv;
uniform float uKind;
layout(location = 0) out vec4 o;
void main(){ vec3 n = normalize(vNrm); o = vec4(uKind, length(vPos - cameraPosition), abs(dot(n, normalize(cameraPosition - vPos))), 1.0); }
`;
const GBUF_MESH_FRAG = /* glsl */ `
precision highp float;
in vec3 vPos; in vec3 vNrm; in vec2 vUv;
uniform float uId, uPart;
layout(location = 0) out vec4 g0;
layout(location = 1) out vec4 g1;
layout(location = 2) out vec4 g2;
void main(){
  vec3 n = normalize(vNrm) * (gl_FrontFacing ? 1.0 : -1.0);
  g0 = vec4(vPos, 1.0); g1 = vec4(n, uId + 1.0); g2 = vec4(vUv, uPart + 1.0, 1e4);
}
`;

// Ambient occlusion / convexity / creases, in projector space from world positions.
const GEO_FRAG = /* glsl */ `
precision highp float;
in vec2 vUv;
uniform sampler2D tG0, tG1;
uniform vec2 uRes; uniform float uRadius, uWorldRadius;
layout(location = 0) out vec4 o;
void main(){
  vec4 g0 = texture(tG0, vUv), g1 = texture(tG1, vUv);
  if (g1.w < 0.5) { o = vec4(1.0, 0.0, 0.0, 0.0); return; }
  vec3 p = g0.xyz, n = normalize(g1.xyz);
  float occ = 0.0, cvx = 0.0, crease = 0.0, wsum = 0.0;
  const int N = 40;
  for (int i = 0; i < N; i++) {
    float fi = float(i) + 0.5;
    float r = sqrt(fi / float(N)) * uRadius;
    float a = fi * 2.39996323;
    vec2 q = vUv + vec2(cos(a), sin(a)) * r / uRes;
    vec4 h0 = texture(tG0, q), h1 = texture(tG1, q);
    if (h1.w < 0.5) { cvx += 0.6; wsum += 1.0; continue; } // looking off the edge of the object
    vec3 d = h0.xyz - p; float L = length(d);
    if (L < 1e-5) continue;
    float fall = 1.0 - smoothstep(uWorldRadius * 0.5, uWorldRadius, L);
    float c = dot(n, d / L);
    occ += max(c - 0.08, 0.0) * fall;
    cvx += max(-c - 0.08, 0.0) * fall;
    crease = max(crease, (1.0 - dot(n, normalize(h1.xyz))) * (1.0 - smoothstep(0.2, 1.0, r / uRadius)));
    wsum += 1.0;
  }
  float ao = clamp(1.0 - 2.2 * occ / max(wsum, 1.0), 0.0, 1.0);
  o = vec4(ao, clamp(2.0 * cvx / max(wsum, 1.0), 0.0, 1.0), clamp(crease * 1.5, 0.0, 1.0), 0.0);
}
`;

// Jump flooding (Rong & Tan 2006): nearest-seed coordinates in log2(N) passes.
const JFA_INIT = /* glsl */ `
precision highp float;
in vec2 vUv;
uniform sampler2D tG0, tG1, tGeo; uniform float uMode; uniform vec2 uRes;
layout(location = 0) out vec4 o;
void main(){
  vec4 g0 = texture(tG0, vUv), g1 = texture(tG1, vUv); float cr = texture(tGeo, vUv).z;
  bool empty = g1.w < 0.5 || g0.w <= 0.0;
  bool seed = empty || (uMode > 0.5 && cr > 0.35);
  o = seed ? vec4(gl_FragCoord.xy, 0.0, 1.0) : vec4(-1e4, -1e4, 0.0, 0.0);
}
`;
const JFA_STEP = /* glsl */ `
precision highp float;
in vec2 vUv;
uniform sampler2D tSrc; uniform float uStep; uniform vec2 uRes;
layout(location = 0) out vec4 o;
void main(){
  vec2 best = texture(tSrc, vUv).xy; float bd = distance(best, gl_FragCoord.xy);
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
    vec2 q = vUv + vec2(i, j) * uStep / uRes;
    if (q.x < 0.0 || q.y < 0.0 || q.x > 1.0 || q.y > 1.0) continue;
    vec2 s = texture(tSrc, q).xy; float d = distance(s, gl_FragCoord.xy);
    if (d < bd) { bd = d; best = s; }
  }
  o = vec4(best, 0.0, 1.0);
}
`;
const GEO_COMBINE = /* glsl */ `
precision highp float;
in vec2 vUv;
uniform sampler2D tRaw, tSil, tFeat, tG1, tG2;
layout(location = 0) out vec4 o;
void main(){
  vec4 raw = texture(tRaw, vUv); vec4 g1 = texture(tG1, vUv), g2 = texture(tG2, vUv);
  float sil = distance(texture(tSil, vUv).xy, gl_FragCoord.xy);
  float feat = distance(texture(tFeat, vUv).xy, gl_FragCoord.xy);
  float silD = g1.w > 64.5 ? sil : min(sil, g2.w);
  // ao, convexity, crease, distance to the nearest silhouette or crease (px)
  o = vec4(raw.x, raw.y, raw.z, min(feat, silD));
}
`;
const EDGE_FRAG = /* glsl */ `
precision highp float;
in vec2 vUv;
uniform sampler2D tSil, tG1, tG2; uniform float uMeshFeather, uMeshChoke;
layout(location = 0) out vec4 o;
void main(){
  vec4 g1 = texture(tG1, vUv), g2 = texture(tG2, vUv);
  float sil = distance(texture(tSil, vUv).xy, gl_FragCoord.xy);
  bool isMesh = g1.w > 64.5;
  float cover = isMesh ? (uMeshFeather > 0.01 ? clamp((sil - 0.5 - uMeshChoke) / uMeshFeather, 0.0, 1.0) : step(uMeshChoke + 0.5, sil)) : 1.0;
  o = vec4(isMesh ? sil : min(sil, g2.w), cover, 0.0, 1.0);
}
`;

const MASK_FRAG = /* glsl */ `
precision highp float;
in vec2 vUv;
uniform vec2 uRes; uniform sampler2D tVerts; uniform float uVertTex;
uniform vec4 uPolys[16]; uniform float uPolyCount;
layout(location = 0) out vec4 o;
vec2 vert(int i){ return texture(tVerts, vec2((float(i) + 0.5) / uVertTex, 0.5)).xy; }
void main(){
  vec2 px = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
  float m = 1.0;
  for (int k = 0; k < 16; k++) {
    if (float(k) >= uPolyCount) break;
    vec4 P = uPolys[k]; int start = int(P.x), n = int(P.y);
    float d = 1e9; bool inside = false;
    for (int i = 0; i < 256; i++) {
      if (i >= n) break;
      vec2 a = vert(start + i), b = vert(start + (i + 1) % n);
      vec2 pa = px - a, ba = b - a; float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-9), 0.0, 1.0);
      d = min(d, length(pa - ba * h));
      if ((a.y > px.y) != (b.y > px.y) && px.x < (b.x - a.x) * (px.y - a.y) / (b.y - a.y) + a.x) inside = !inside;
    }
    float sd = inside ? d : -d;
    float f = P.z > 0.01 ? smoothstep(-0.5 * P.z, 0.5 * P.z, sd) : step(0.0, sd);
    m *= P.w > 0.5 ? f : 1.0 - f;   // w = 1: keep only inside; w = 0: cut inside
  }
  o = vec4(m, m, m, 1.0);
}
`;

const POST_FRAG = /* glsl */ `
precision highp float;
in vec2 vUv;
uniform sampler2D tContent, tMask, tG0, tEdge, tK, tCorr;
uniform float uComp, uCompScale, uHasK, uHasCorr, uMaster, uGamma, uBlackLift, uShowAll, uResponse;
layout(location = 0) out vec4 o;
void main(){
  vec3 D = max(texture(tContent, vUv).rgb, 0.0);
  float cover = texture(tG0, vUv).w * texture(tEdge, vUv).g;
  float mask = texture(tMask, vUv).r;
  vec2 suv = vec2(vUv.x, 1.0 - vUv.y);
  vec3 P = D;
  if (uComp > 0.0 && uHasK > 0.5) {
    // Radiometric compensation. The camera measured K = how much light this
    // projector pixel returns per unit drive (surface colour × falloff).
    // To look like a uniform surface of gain uCompScale: P = D·scale / K.
    vec3 K = max(texture(tK, suv).rgb, 1e-3);
    // invert the measured response too: C = A + K·P^g  =>  P = (D·scale / K)^(1/g)
    vec3 Pc = pow(max(D * uCompScale / K, 0.0), vec3(1.0 / max(uResponse, 0.1)));
    // soft-clip: keep hue when a channel would exceed 1 (dark grain)
    float mx = max(max(Pc.r, Pc.g), Pc.b);
    Pc = mx > 1.0 ? mix(Pc / mx, min(Pc, vec3(1.0)), 0.35) : Pc;
    P = mix(D, Pc, uComp);
  }
  if (uHasCorr > 0.5) P *= texture(tCorr, suv).rgb;
  P = clamp(P * uMaster, 0.0, 1.0) * cover * mask;
  P = max(P, vec3(uBlackLift) * cover * mask);
  o = vec4(pow(P, vec3(1.0 / uGamma)), 1.0);
}
`;

const PATTERN_FRAG = /* glsl */ `
precision highp float;
in vec2 vUv;
uniform vec2 uRes; uniform int uKind, uAxis, uBit, uInv; uniform float uPeriod, uStep, uSteps, uGamma; uniform vec3 uSolid;
uniform sampler2D tMask; uniform float uUseMask;
layout(location = 0) out vec4 o;
void main(){
  ivec2 p = ivec2(floor(vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y)));
  int c = uAxis == 0 ? p.x : p.y;
  vec3 v;
  if (uKind == 0) v = vec3(0.0);
  else if (uKind == 1) v = vec3(1.0);
  else if (uKind == 2) { int g = c ^ (c >> 1); v = vec3(float(((g >> uBit) & 1) ^ uInv)); }
  else if (uKind == 5) { v = vec3((uAxis == 0) == (float(p.x) < uRes.x * 0.5) ? 1.0 : 0.0); }
  else if (uKind == 3) { float x = float(c) + 0.5; v = vec3(pow(0.5 + 0.5 * cos(6.28318530718 * x / uPeriod - 6.28318530718 * uStep / uSteps), 1.0 / uGamma)); }
  else v = pow(clamp(uSolid, 0.0, 1.0), vec3(1.0 / uGamma));
  if (uUseMask > 0.5) v *= texture(tMask, vUv).r;
  o = vec4(v, 1.0);
}
`;

/** Template that wraps a content program's shade() into a full layer shader. */
export function layerFragment(programGLSL, paramDecls) {
  return /* glsl */ `
precision highp float;
precision highp int;
in vec2 vUv;
${LIB}
${SURF}
uniform sampler2D tDigits, tGobo;
uniform int uSurfBits; uniform float uIncludeMesh, uOpacity, uBlend;
${paramDecls}
layout(location = 0) out vec4 fragColor;
${programGLSL}
void main(){
  Surf s = readSurf(gl_FragCoord.xy);
  if (s.id < -0.5) discard;
  bool on = s.id >= 63.5 ? uIncludeMesh > 0.5 : (int(s.id) < 31 && ((uSurfBits >> int(s.id)) & 1) == 1);
  if (!on) discard;
  vec4 c = shade(s);
  c.rgb = max(c.rgb, 0.0);
  float a = clamp(c.a, 0.0, 1.0) * uOpacity;
  if (uBlend > 1.5 && uBlend < 2.5) fragColor = vec4(mix(vec3(1.0), c.rgb, a), 1.0); // multiply
  else fragColor = vec4(c.rgb * (uBlend < 0.5 ? 1.0 : a), a);
}
`;
}

// ---------------------------------------------------------------- pipeline

export class Pipeline {
  constructor(renderer, app, { label = 'main' } = {}) {
    this.r = renderer; this.app = app; this.label = label;
    this.fs = new FullscreenPass();
    this.common = app.common;
    this.layerMats = new Map();
    this.floatType = renderer.extensions.has('EXT_color_buffer_float') ? THREE.FloatType : THREE.HalfFloatType;
    this.dirty = { gbuffer: true, mask: true };
    this.pattern = null;
    this.gbufScene = new THREE.Scene();
    this.overlay = new THREE.Scene();
    this.overlayCam = new THREE.OrthographicCamera(0, 1, 0, 1, -1, 1);
    this.projCam = new THREE.Camera();
    this.projCam.matrixAutoUpdate = false; this.projCam.matrixWorldAutoUpdate = false;
    this._buildMaterials();
    this.resize(app.state.output.width, app.state.output.height);
  }

  _buildMaterials() {
    const C = this.common;
    this.geoMat = shaderMat(GEO_FRAG, { tG0: { value: null }, tG1: { value: null }, uRes: { value: new THREE.Vector2() }, uRadius: { value: 40 }, uWorldRadius: { value: 0.12 } });
    this.jfaInit = shaderMat(JFA_INIT, { tG0: { value: null }, tG1: { value: null }, tGeo: { value: null }, uMode: { value: 0 }, uRes: { value: new THREE.Vector2() } });
    this.jfaStep = shaderMat(JFA_STEP, { tSrc: { value: null }, uStep: { value: 1 }, uRes: { value: new THREE.Vector2() } });
    this.geoCombine = shaderMat(GEO_COMBINE, { tRaw: { value: null }, tSil: { value: null }, tFeat: { value: null }, tG1: { value: null }, tG2: { value: null } });
    this.edgeMat = shaderMat(EDGE_FRAG, { tSil: { value: null }, tG1: { value: null }, tG2: { value: null }, uMeshFeather: { value: 2 }, uMeshChoke: { value: 0 } });
    const vt = new THREE.DataTexture(new Float32Array(4), 1, 1, THREE.RGBAFormat, THREE.FloatType); vt.needsUpdate = true;
    this.maskMat = shaderMat(MASK_FRAG, { uRes: { value: new THREE.Vector2() }, tVerts: { value: vt }, uVertTex: { value: 1 }, uPolys: { value: Array.from({ length: 16 }, () => new THREE.Vector4()) }, uPolyCount: { value: 0 } });
    this.postMat = shaderMat(POST_FRAG, {
      tContent: { value: null }, tMask: { value: null }, tG0: { value: null }, tEdge: { value: null },
      tK: C.tK, tCorr: C.tCorr, uHasK: C.uHasK, uHasCorr: C.uHasCorr, uResponse: C.uResponse,
      uComp: { value: 0 }, uCompScale: { value: 0.5 }, uMaster: { value: 1 }, uGamma: { value: 2.2 }, uBlackLift: { value: 0 }, uShowAll: { value: 0 },
    });
    this.patternMat = shaderMat(PATTERN_FRAG, {
      uRes: { value: new THREE.Vector2() }, uKind: { value: 0 }, uAxis: { value: 0 }, uBit: { value: 0 }, uInv: { value: 0 },
      uPeriod: { value: 16 }, uStep: { value: 0 }, uSteps: { value: 4 }, uGamma: { value: 2.2 }, uSolid: { value: new THREE.Vector3(1, 1, 1) },
      tMask: { value: null }, uUseMask: { value: 0 },
    });
    this.quadMat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: GBUF_QUAD_VERT, fragmentShader: GBUF_QUAD_FRAG,
      uniforms: { uRes: { value: new THREE.Vector2() }, uHinv: { value: new THREE.Matrix3() }, uQ: { value: [0, 1, 2, 3].map(() => new THREE.Vector2()) }, uO: { value: new THREE.Vector3() }, uU: { value: new THREE.Vector3() }, uV: { value: new THREE.Vector3() }, uId: { value: 0 }, uFeather: { value: 0 }, uChoke: { value: 0 }, uAffine: { value: 0 } },
      depthTest: false, depthWrite: false, side: THREE.DoubleSide,
    });
    this.meshMatBase = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: GBUF_MESH_VERT, fragmentShader: GBUF_MESH_FRAG,
      uniforms: { uId: { value: 64 }, uPart: { value: 0 } }, side: THREE.DoubleSide,
    });
    this.hiddenMat = new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: GBUF_MESH_VERT, fragmentShader: HIDDEN_FRAG, uniforms: { uKind: { value: 1 } }, side: THREE.DoubleSide });
    this.hiddenScene = new THREE.Scene();
    // overlay lines
    this.lineMat = new THREE.LineBasicMaterial({ vertexColors: true, depthTest: false, transparent: false });
    this.overlayLines = new THREE.LineSegments(new THREE.BufferGeometry(), this.lineMat);
    this.overlayLines.frustumCulled = false;
    this.overlay.add(this.overlayLines);
  }

  resize(w, h) {
    if (this.w === w && this.h === h) return;
    this.w = w; this.h = h;
    for (const k of ['hidden', 'gbuf', 'geoRaw', 'geo', 'edge', 'jfaA', 'jfaB', 'sil', 'feat', 'mask', 'content', 'output']) this[k]?.dispose();
    const F = this.floatType;
    this.gbuf = makeRT(w, h, { type: F, filter: THREE.NearestFilter, count: 3, depth: true });
    this.geoRaw = makeRT(w, h, { type: THREE.HalfFloatType, filter: THREE.NearestFilter });
    this.geo = makeRT(w, h, { type: THREE.HalfFloatType, filter: THREE.NearestFilter });
    this.edge = makeRT(w, h, { type: THREE.HalfFloatType, filter: THREE.NearestFilter });
    this.jfaA = makeRT(w, h, { type: F, filter: THREE.NearestFilter });
    this.jfaB = makeRT(w, h, { type: F, filter: THREE.NearestFilter });
    this.sil = makeRT(w, h, { type: F, filter: THREE.NearestFilter });
    this.feat = makeRT(w, h, { type: F, filter: THREE.NearestFilter });
    this.mask = makeRT(w, h, { type: THREE.UnsignedByteType, filter: THREE.LinearFilter });
    this.hidden = makeRT(w, h, { type: F, filter: THREE.NearestFilter, depth: true });
    this.content = makeRT(w, h, { type: THREE.HalfFloatType, filter: THREE.LinearFilter });
    this.output = makeRT(w, h, { type: THREE.UnsignedByteType, filter: THREE.LinearFilter });
    this.output.texture.colorSpace = THREE.NoColorSpace;
    const res = new THREE.Vector2(w, h);
    for (const m of [this.geoMat, this.jfaInit, this.jfaStep, this.maskMat, this.patternMat, this.quadMat]) m.uniforms.uRes.value.copy(res);
    this.overlayCam.right = w; this.overlayCam.bottom = h; this.overlayCam.top = 0; this.overlayCam.left = 0; this.overlayCam.updateProjectionMatrix();
    this.overlayCam.updateMatrixWorld();
    this.dirty.gbuffer = this.dirty.mask = true;
  }

  invalidate(what = 'all') {
    if (what === 'all' || what === 'gbuffer') this.dirty.gbuffer = true;
    if (what === 'all' || what === 'mask') this.dirty.mask = true;
  }

  // ------------------------------------------------------------ G-buffer
  _rebuildGBuffer() {
    const st = this.app.state, r = this.r;
    this.gbufScene.clear();
    const quadsEnabled = st.mapping.mode !== 'model' || st.mapping.quadsWithModel;
    if (quadsEnabled) st.surfaces.forEach((s, idx) => {
      if (!s.visible || !quadIsConvex(s.dst)) return;
      const corners = this.app.rigs ? this.app.rigs.surfaceCorners(s) : s.dst;
      if (!quadIsConvex(corners)) return;
      const H = squareToQuad(corners);
      const Hi = invertH(H);
      if (!Hi) return;
      const m = this.quadMat.clone();
      const u = m.uniforms;
      u.uRes.value.set(this.w, this.h);
      u.uHinv.value.set(...Hi.flat());
      corners.forEach((c, i) => u.uQ.value[i].set(c[0], c[1]));
      const f = s.frame;
      u.uO.value.fromArray(f.origin); u.uU.value.fromArray(f.u); u.uV.value.fromArray(f.v);
      u.uId.value = idx; u.uFeather.value = s.feather || 0; u.uChoke.value = s.choke || 0;
      u.uAffine.value = st.view.affineDemo ? 1 : 0;
      const g = new THREE.BufferGeometry();
      // pad the quad by 2 px so the boundary is never clipped by rasterisation rules
      const cx = corners.reduce((a, c) => a + c[0], 0) / 4, cy = corners.reduce((a, c) => a + c[1], 0) / 4;
      const pad = corners.map(([x, y]) => { const dx = x - cx, dy = y - cy, L = Math.hypot(dx, dy) || 1; return [x + dx / L * 2, y + dy / L * 2]; });
      g.setAttribute('position', new THREE.Float32BufferAttribute([...pad[0], 0, ...pad[1], 0, ...pad[2], 0, ...pad[0], 0, ...pad[2], 0, ...pad[3], 0], 3));
      const mesh = new THREE.Mesh(g, m); mesh.frustumCulled = false; mesh.renderOrder = 0;
      this.gbufScene.add(mesh);
    });
    const model = this.app.model;
    const usePose = st.mapping.mode === 'model' && model?.group && st.model.pose;
    if (usePose) {
      const { K, R, t } = st.model.pose;
      this.projCam.projectionMatrix.set(...glProjection(K, this.w, this.h, 0.02, 60));
      this.projCam.projectionMatrixInverse.copy(this.projCam.projectionMatrix).invert();
      this.projCam.matrixWorldInverse.set(...glView(R, t));
      this.projCam.matrixWorld.copy(this.projCam.matrixWorldInverse).invert();
      const proxy = this.app.model.gbufferProxy(this.meshMatBase);
      proxy.traverse((o) => { if (o.isMesh) o.renderOrder = 1; });
      this.gbufScene.add(proxy);
    } else {
      this.projCam.projectionMatrix.identity(); this.projCam.matrixWorldInverse.identity(); this.projCam.matrixWorld.identity();
    }
    r.setRenderTarget(this.gbuf);
    r.setClearColor(0x000000, 0);
    r.clear(true, true, false);
    r.render(this.gbufScene, this.projCam);
    this.gbufScene.traverse((o) => { if (!o.isMesh) return; o.material.dispose(); if (!o.userData.shared) o.geometry.dispose(); });
    // hidden parts (joinery) rendered from the same projector pose, for the X-ray view
    this.hasHidden = false;
    if (usePose && model.hidden.children.length) {
      this.hiddenScene.clear();
      const hp = model.hiddenProxy(this.hiddenMat);
      this.hiddenScene.add(hp);
      r.setRenderTarget(this.hidden); r.setClearColor(0x000000, 0); r.clear(true, true, false);
      r.render(this.hiddenScene, this.projCam);
      hp.traverse((o) => { if (o.isMesh) o.material.dispose(); });
      this.hasHidden = true;
    }
    this._analyseGeometry();
    this.dirty.gbuffer = false;
  }

  _jfa(mode) {
    const r = this.r, [G0, G1] = this.gbuf.textures;
    this.jfaInit.uniforms.tG0.value = G0; this.jfaInit.uniforms.tG1.value = G1; this.jfaInit.uniforms.tGeo.value = this.geoRaw.texture; this.jfaInit.uniforms.uMode.value = mode;
    this.fs.render(r, this.jfaInit, this.jfaA);
    let src = this.jfaA, dst = this.jfaB;
    let step = 2 ** Math.ceil(Math.log2(Math.max(this.w, this.h)) - 1);
    while (step >= 1) {
      this.jfaStep.uniforms.tSrc.value = src.texture; this.jfaStep.uniforms.uStep.value = step;
      this.fs.render(r, this.jfaStep, dst);
      [src, dst] = [dst, src]; step = Math.floor(step / 2);
    }
    // one extra pass at step 1 fixes most JFA errors (JFA+1)
    this.jfaStep.uniforms.tSrc.value = src.texture; this.jfaStep.uniforms.uStep.value = 1;
    const out = mode > 0.5 ? this.feat : this.sil;
    this.fs.render(r, this.jfaStep, out);
  }

  _analyseGeometry() {
    const r = this.r, [G0, G1, G2] = this.gbuf.textures;
    const u = this.geoMat.uniforms;
    u.tG0.value = G0; u.tG1.value = G1; u.uRadius.value = Math.max(12, this.h / 27);
    this.fs.render(r, this.geoMat, this.geoRaw);
    this._jfa(0); this._jfa(1);
    const mf = this.app.state.mapping.meshFeather ?? 2, mc = this.app.state.mapping.meshChoke ?? 0;
    this.geoCombine.uniforms.tRaw.value = this.geoRaw.texture;
    this.geoCombine.uniforms.tSil.value = this.sil.texture; this.geoCombine.uniforms.tFeat.value = this.feat.texture;
    this.geoCombine.uniforms.tG1.value = G1; this.geoCombine.uniforms.tG2.value = G2;
    this.fs.render(r, this.geoCombine, this.geo);
    const e = this.edgeMat.uniforms;
    e.tSil.value = this.sil.texture; e.tG1.value = G1; e.tG2.value = G2; e.uMeshFeather.value = mf; e.uMeshChoke.value = mc;
    this.fs.render(r, this.edgeMat, this.edge);
  }

  // ------------------------------------------------------------ masks
  _rebuildMask() {
    const masks = this.app.state.masks.filter((m) => m.enabled && m.points.length >= 3).slice(0, 16);
    const verts = masks.flatMap((m) => m.points);
    const n = Math.max(1, verts.length);
    const data = new Float32Array(n * 4);
    verts.forEach(([x, y], i) => { data[i * 4] = x; data[i * 4 + 1] = y; });
    const old = this.maskMat.uniforms.tVerts.value;
    const tex = new THREE.DataTexture(data, n, 1, THREE.RGBAFormat, THREE.FloatType); tex.needsUpdate = true;
    this.maskMat.uniforms.tVerts.value = tex; old?.dispose();
    this.maskMat.uniforms.uVertTex.value = n;
    let start = 0;
    masks.forEach((m, k) => { this.maskMat.uniforms.uPolys.value[k].set(start, m.points.length, m.feather || 0, m.invert ? 1 : 0); start += m.points.length; });
    this.maskMat.uniforms.uPolyCount.value = masks.length;
    this.fs.render(this.r, this.maskMat, this.mask);
    this.dirty.mask = false;
  }

  // ------------------------------------------------------------ layers
  _layerMaterial(layer) {
    const prog = this.app.programs.get(layer.program);
    if (!prog) return null;
    let entry = this.layerMats.get(layer.id);
    if (entry && entry.program === layer.program) return entry.mat;
    entry?.mat.dispose();
    const decls = [], uniforms = { ...this.common };
    for (const [name, def] of Object.entries(prog.params || {})) {
      if (def.type === 'text' || def.type === 'button') continue;
      const type = paramType(def);
      decls.push(`uniform ${type} p_${name};`);
      uniforms[`p_${name}`] = { value: paramValueToUniform(def, layer.params?.[name] ?? def.value) };
    }
    for (const [k, v] of Object.entries(prog.uniforms || {})) { uniforms[k] = v; }
    if (prog.makeUniforms) Object.assign(uniforms, prog.makeUniforms(this));
    if (prog.uniformDecls) decls.push(prog.uniformDecls);
    uniforms.tG0 = { value: this.gbuf.textures[0] }; uniforms.tG1 = { value: this.gbuf.textures[1] };
    uniforms.tG2 = { value: this.gbuf.textures[2] }; uniforms.tGeo = { value: this.geo.texture };
    uniforms.tEdgeRT = { value: this.edge.texture };
    uniforms.uRes = { value: new THREE.Vector2(this.w, this.h) };
    uniforms.uSurfBits = { value: 0x7fffffff }; uniforms.uIncludeMesh = { value: 1 }; uniforms.uOpacity = { value: 1 }; uniforms.uBlend = { value: 0 };
    const mat = shaderMat(layerFragment(prog.glsl, decls.join('\n')), uniforms, { transparent: true });
    mat.name = `layer:${layer.program}`;
    this.layerMats.set(layer.id, { program: layer.program, mat });
    return mat;
  }

  _applyLayer(mat, layer, prog) {
    const u = mat.uniforms;
    for (const [name, def] of Object.entries(prog.params || {})) {
      if (def.type === 'text' || def.type === 'button') continue;
      const v = layer.params?.[name] ?? def.value;
      const cur = u[`p_${name}`];
      if (cur) { const nv = paramValueToUniform(def, v); if (cur.value?.copy && nv?.isVector3) cur.value.copy(nv); else cur.value = nv; }
    }
    u.uRes.value.set(this.w, this.h);
    u.tG0.value = this.gbuf.textures[0]; u.tG1.value = this.gbuf.textures[1]; u.tG2.value = this.gbuf.textures[2]; u.tGeo.value = this.geo.texture; u.tEdgeRT.value = this.edge.texture;
    let bits = 0;
    if (layer.surfaces === 'all' || !Array.isArray(layer.surfaces)) bits = 0x7fffffff;
    else for (const sid of layer.surfaces) { const idx = this.app.state.surfaces.findIndex((s) => s.id === sid); if (idx >= 0 && idx < 31) bits |= 1 << idx; }
    u.uSurfBits.value = bits;
    u.uIncludeMesh.value = layer.surfaces === 'all' || layer.includeModel !== false ? 1 : 0;
    u.uOpacity.value = layer.opacity ?? 1;
    const blend = layer.blend || 'normal';
    u.uBlend.value = { replace: 0, normal: 1, multiply: 2, add: 3, screen: 4 }[blend] ?? 1;
    if (blend === 'add') { mat.blending = THREE.CustomBlending; mat.blendEquation = THREE.AddEquation; mat.blendSrc = THREE.OneFactor; mat.blendDst = THREE.OneFactor; }
    else if (blend === 'multiply') { mat.blending = THREE.CustomBlending; mat.blendEquation = THREE.AddEquation; mat.blendSrc = THREE.DstColorFactor; mat.blendDst = THREE.ZeroFactor; }
    else if (blend === 'screen') { mat.blending = THREE.CustomBlending; mat.blendEquation = THREE.AddEquation; mat.blendSrc = THREE.OneFactor; mat.blendDst = THREE.OneMinusSrcColorFactor; }
    else if (blend === 'replace') { mat.blending = THREE.NoBlending; }
    else { mat.blending = THREE.CustomBlending; mat.blendEquation = THREE.AddEquation; mat.blendSrc = THREE.OneFactor; mat.blendDst = THREE.OneMinusSrcAlphaFactor; }
    prog.apply?.(mat, layer, this.app);
  }

  disposeLayer(id) { const e = this.layerMats.get(id); e?.mat.dispose(); this.layerMats.delete(id); }

  // ------------------------------------------------------------ frame
  render() {
    const r = this.r, st = this.app.state;
    this.app.currentPipeline = this;
    this.resize(st.output.width, st.output.height);
    r.autoClear = false;
    if (this.dirty.gbuffer) this._rebuildGBuffer();
    if (this.dirty.mask) this._rebuildMask();

    if (this.pattern) { this._renderPattern(); r.setRenderTarget(null); return; }

    // content
    r.setRenderTarget(this.content);
    r.setClearColor(0x000000, 1); r.clear(true, false, false);
    const test = st.view.testPattern;
    const layers = test ? [{ id: '__test', program: 'test-pattern', params: {}, surfaces: 'all', blend: 'replace', opacity: 1, enabled: true }] : st.layers;
    for (const layer of layers) {
      if (!layer.enabled) continue;
      const prog = this.app.programs.get(layer.program);
      if (!prog) continue;
      const mat = this._layerMaterial(layer);
      if (!mat) continue;
      this._applyLayer(mat, layer, prog);
      this.fs.render(r, mat, this.content, false);
    }
    // post
    const p = this.postMat.uniforms;
    p.tContent.value = this.content.texture; p.tMask.value = this.mask.texture; p.tG0.value = this.gbuf.textures[0]; p.tEdge.value = this.edge.texture;
    const rad = st.radiometric;
    p.uComp.value = rad.enabled && !test ? rad.strength : 0; p.uCompScale.value = rad.targetGain;
    p.uMaster.value = st.output.master; p.uGamma.value = st.output.gamma; p.uBlackLift.value = st.output.blackLift || 0;
    this.fs.render(r, this.postMat, this.output);
    // overlay
    if (st.view.outlines) this._renderOverlay();
    r.setRenderTarget(null);
  }

  _renderPattern() {
    const f = this.pattern, u = this.patternMat.uniforms;
    u.uKind.value = { black: 0, white: 1, gray: 2, phase: 3, solid: 4, half: 5 }[f.kind] ?? 0;
    u.uAxis.value = f.axis === 'y' ? 1 : 0; u.uBit.value = f.bit || 0; u.uInv.value = f.inv ? 1 : 0;
    u.uPeriod.value = f.period || 16; u.uStep.value = f.step || 0; u.uSteps.value = f.steps || 4;
    u.uGamma.value = this.app.state.output.gamma;
    if (f.color) u.uSolid.value.set(...f.color);
    u.tMask.value = this.mask.texture; u.uUseMask.value = f.useMask ? 1 : 0;
    this.fs.render(this.r, this.patternMat, this.output);
  }

  _renderOverlay() {
    const st = this.app.state, sel = this.app.selection;
    const pos = [], col = [];
    const line = (a, b, c) => { pos.push(a[0], a[1], 0, b[0], b[1], 0); col.push(...c, ...c); };
    const snap = (p) => [Math.floor(p[0]) + 0.5, Math.floor(p[1]) + 0.5];
    const quadsOn = st.mapping.mode !== 'model' || st.mapping.quadsWithModel;
    st.surfaces.forEach((s) => {
      if (!s.visible || !quadsOn) return;
      const q = (this.app.rigs ? this.app.rigs.surfaceCorners(s) : s.dst);
      const active = sel.surface === s.id;
      const c = active ? [1, 0.82, 0.2] : [0.35, 0.75, 1];
      for (let i = 0; i < 4; i++) line(q[i], q[(i + 1) % 4], c);
      if (active && sel.corner != null) {
        const p = snap(q[sel.corner]);
        line([p[0], 0], [p[0], this.h], [1, 0.2, 0.3]); line([0, p[1]], [this.w, p[1]], [1, 0.2, 0.3]);
        for (let a = 0; a < 24; a++) { const t0 = (a / 24) * Math.PI * 2, t1 = ((a + 1) / 24) * Math.PI * 2; line([p[0] + 9 * Math.cos(t0), p[1] + 9 * Math.sin(t0)], [p[0] + 9 * Math.cos(t1), p[1] + 9 * Math.sin(t1)], [1, 1, 1]); }
      }
    });
    st.masks.forEach((m) => { if (!m.enabled) return; const pts = m.points; for (let i = 0; i < pts.length; i++) line(pts[i], pts[(i + 1) % pts.length], sel.mask === m.id ? [1, 0.4, 0.9] : [0.7, 0.3, 0.6]); });
    const ph = this.app.poseHelper?.crosshair;
    if (ph) { const p = snap(ph); line([p[0] - 40, p[1]], [p[0] + 40, p[1]], [0.3, 1, 0.5]); line([p[0], p[1] - 40], [p[0], p[1] + 40], [0.3, 1, 0.5]); }
    const g = this.overlayLines.geometry;
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.computeBoundingSphere();
    this.r.setRenderTarget(this.output);
    this.r.render(this.overlay, this.overlayCam);
  }

  /** Read back the G-buffer at one projector pixel (for picking / debugging). */
  readSurface(px, py) {
    const x = Math.floor(px), y = this.h - 1 - Math.floor(py);
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return null;
    const isF = this.floatType === THREE.FloatType;
    const buf = isF ? new Float32Array(4) : new Uint16Array(4);
    const out = [];
    for (let i = 0; i < 3; i++) {
      this.r.readRenderTargetPixels(this.gbuf, x, y, 1, 1, buf, undefined, i);
      out.push(Array.from(buf, (v) => (isF ? v : THREE.DataUtils.fromHalfFloat(v))));
    }
    const [g0, g1, g2] = out;
    if (g1[3] < 0.5) return null;
    return { pos: g0.slice(0, 3), cover: g0[3], nrm: g1.slice(0, 3), id: g1[3] - 1, uv: g2.slice(0, 2), part: g2[2] - 1 };
  }

  /** Read the output at reduced resolution (RGBA8, top row first). */
  readOutput(scale = 4) {
    if (!this._small || this._small.width !== Math.ceil(this.w / scale)) {
      this._small?.dispose();
      this._small = makeRT(Math.ceil(this.w / scale), Math.ceil(this.h / scale), { filter: THREE.LinearFilter });
      this._copyMat = shaderMat(`precision highp float; in vec2 vUv; uniform sampler2D tSrc; layout(location=0) out vec4 o; void main(){ o = texture(tSrc, vec2(vUv.x, 1.0 - vUv.y)); }`, { tSrc: { value: null } });
    }
    const w = this._small.width, h = this._small.height;
    this._copyMat.uniforms.tSrc.value = this.output.texture;
    this.fs.render(this.r, this._copyMat, this._small);
    const buf = new Uint8Array(w * h * 4);
    this.r.readRenderTargetPixels(this._small, 0, 0, w, h, buf);
    return { width: w, height: h, data: buf }; // rows: flipped copy => top row first
  }
}

export function paramType(def) {
  if (def.type === 'color' || def.type === 'vec3') return 'vec3';
  if (def.type === 'vec2') return 'vec2';
  return 'float';
}
export function paramValueToUniform(def, v) {
  if (def.type === 'color') { const c = new THREE.Color(v); return new THREE.Vector3(c.r, c.g, c.b); } // THREE.Color converts sRGB hex -> linear
  if (def.type === 'vec3') return new THREE.Vector3(...v);
  if (def.type === 'vec2') return new THREE.Vector2(...v);
  if (def.options) { const keys = Array.isArray(def.options) ? def.options : Object.values(def.options); const i = keys.indexOf(v); return i >= 0 ? i : Number(v) || 0; }
  if (typeof v === 'boolean') return v ? 1 : 0;
  return Number(v);
}
