// FACADE — the virtual studio: a digital twin of the room. A virtual projector
// throws the real pipeline output onto a virtual object; a virtual webcam
// films it. Every calibration routine runs against this exactly as it would
// against hardware, and because the studio knows the ground truth, it can
// tell you how accurate the calibration really was.

import * as THREE from 'three';
import { LIB } from '../gl/glsl.js';
import { buildModel } from './models.js';
import { intrinsicsFromThrow, lookAtCV, glProjection, glView, projectPoint } from '../math/pose.js';
import { FullscreenPass, makeRT, shaderMat } from '../gl/pipeline.js';

const WOOD = {
  oak: { light: [0.66, 0.48, 0.3], dark: [0.44, 0.29, 0.16] },
  walnut: { light: [0.38, 0.24, 0.15], dark: [0.17, 0.1, 0.06] },
  white: null, paint: null,
};

const LIT_VERT = /* glsl */ `
out vec3 vW; out vec3 vN;
void main(){ vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; vN = normalize(mat3(modelMatrix) * normal); gl_Position = projectionMatrix * viewMatrix * w; }
`;
const LIT_FRAG = /* glsl */ `
precision highp float;
in vec3 vW; in vec3 vN;
${LIB}
uniform sampler2D tProj, tProjDepth;
uniform mat4 uProjVP; uniform vec3 uProjPos;
uniform float uGain, uBlack, uAmbient, uGamma, uRefDist, uProjOn;
uniform float uFocus, uDefocus, uBounce; uniform vec2 uProjRes;
uniform vec3 uColor; uniform float uWood, uSeed, uGloss; uniform vec3 uGrain, uLight, uDark;
uniform vec3 uViewPos;
layout(location = 0) out vec4 o;
vec3 woodAlbedo(vec3 p){
  vec3 g = normalize(uGrain);
  vec3 q = p + vec3(uSeed * 3.1, uSeed * 1.7, uSeed * 2.3);
  float along = dot(q, g);
  vec3 perp = q - g * along + vec3(0.37, 0.21, 0.53) * 0.7;
  float r = length(perp);
  float warp = snoise(vec3(along * 1.3, perp.x * 5.0, (perp.y + perp.z) * 5.0));
  float rings = fract(r * 48.0 + 2.2 * warp);
  float late = smoothstep(0.55, 0.92, rings) * (1.0 - smoothstep(0.92, 1.0, rings));
  float fiber = snoise(vec3(along * 3.0, r * 420.0, uSeed));
  float fig = fbm3(vec3(along * 0.8, r * 30.0, uSeed * 2.0));
  vec3 c = mix(uLight, uDark, late * 0.75 + 0.15 * fig);
  // the occasional knot
  float knot = smoothstep(0.035, 0.0, length(vec2(along - floor(along * 1.7 + uSeed) / 1.7 - 0.2, r - 0.5)) - 0.0);
  c = mix(c, uDark * 0.6, knot * 0.6);
  return c * (0.93 + 0.07 * fiber);
}
void main(){
  vec3 n = normalize(vN) * (gl_FrontFacing ? 1.0 : -1.0);
  vec3 alb = uWood > 0.5 ? woodAlbedo(vW) : uColor * (0.97 + 0.03 * snoise(vW * 40.0));
  vec3 E = vec3(uAmbient) * (0.55 + 0.45 * max(n.y, 0.0) + 0.2 * max(n.z, 0.0));
  vec3 spec = vec3(0.0);
  if (uProjOn > 0.5) {
    vec4 c = uProjVP * vec4(vW, 1.0);
    if (c.w > 0.0) {
      vec3 ndc = c.xyz / c.w;
      if (abs(ndc.x) <= 1.0 && abs(ndc.y) <= 1.0) {
        vec2 uv = ndc.xy * 0.5 + 0.5;
        float dist = length(vW - uProjPos);
        float inv = texture(tProjDepth, uv).r;
        float occ = inv > 0.0 ? 1.0 / inv : 1e6;
        float lit = dist < occ + 0.004 + dist * 0.002 ? 1.0 : 0.0;
        // a real lens has one focal plane; blur grows with distance from it
        float blurPx = uDefocus > 0.0 ? 0.35 + uDefocus * abs(dist - uFocus) / max(uFocus, 0.1) / 0.1 : 0.0;
        vec3 lin;
        if (blurPx > 0.01) {
          lin = pow(texture(tProj, uv).rgb, vec3(uGamma)) * 0.2;
          for (int k = 0; k < 8; k++) { float a = float(k) * 0.7854; lin += pow(texture(tProj, uv + vec2(cos(a), sin(a)) * blurPx / uProjRes).rgb, vec3(uGamma)) * 0.1; }
        } else lin = pow(texture(tProj, uv).rgb, vec3(uGamma));
        lin += uBlack;
        vec3 L = normalize(uProjPos - vW);
        float cosi = max(dot(n, L), 0.0);
        vec3 irr = lin * uGain * cosi * (uRefDist * uRefDist) / (dist * dist) * lit;
        E += irr;
        vec3 V = normalize(uViewPos - vW);
        spec = irr * pow(max(dot(n, normalize(L + V)), 0.0), 60.0) * uGloss;
      }
    }
  }
  // light bouncing around the room: every surface gets a little of the mean projected light
  if (uBounce > 0.0 && uProjOn > 0.5) {
    vec3 m = vec3(0.0);
    for (int j = 0; j < 4; j++) for (int i = 0; i < 4; i++) m += pow(texture(tProj, (vec2(i, j) + 0.5) / 4.0).rgb, vec3(uGamma));
    E += m / 16.0 * uGain * uBounce;
  }
  o = vec4(alb * E + spec, 1.0);
}
`;
const DEPTH_FRAG = /* glsl */ `
precision highp float;
in vec3 vW; in vec3 vN;
uniform vec3 uProjPos;
layout(location = 0) out vec4 o;
void main(){ o = vec4(1.0 / max(length(vW - uProjPos), 1e-4)); } // 1/d so clearing to 0 means "nothing there"
`;
const TONEMAP_FRAG = /* glsl */ `
precision highp float;
in vec2 vUv;
${LIB}
uniform sampler2D tSrc; uniform float uExposure, uNoise, uSeed, uAces;
layout(location = 0) out vec4 o;
void main(){
  vec3 c = texture(tSrc, vUv).rgb * uExposure;
  if (uAces > 0.5) c = aces(c);
  c = lin2srgb(clamp(c, 0.0, 1.0));
  if (uNoise > 0.0) { float n = hash21(gl_FragCoord.xy + uSeed * 91.7) - 0.5; c += n * uNoise * 2.0; }
  o = vec4(clamp(c, 0.0, 1.0), 1.0);
}
`;

// A real webcam, not an ideal one. The scene is rendered with a wider field of
// view and resampled through a radial lens model; the sensor has a black
// level, shot + read noise, vignetting and a response curve that is not sRGB.
const CAMERA_FRAG = /* glsl */ `
precision highp float;
in vec2 vUv;
${LIB}
uniform sampler2D tSrc; uniform float uExposure, uSeed, uK1, uK2, uMargin, uVignette, uCamGamma, uBlackLevel, uShot, uRead;
uniform vec2 uRes; uniform vec2 uF;
layout(location = 0) out vec4 o;
void main(){
  vec2 px = vec2(vUv.x, 1.0 - vUv.y) * uRes;            // distorted pixel, y down
  vec2 xd = (px - 0.5 * uRes) / uF;                       // normalised image coords
  float r2 = dot(xd, xd);
  vec2 xu = xd * (1.0 + uK1 * r2 + uK2 * r2 * r2);        // where that ray really came from
  vec2 pu = 0.5 * uRes + xu * uF / uMargin;               // in the wider undistorted render
  vec2 uv = vec2(pu.x / uRes.x, 1.0 - pu.y / uRes.y);
  vec3 c = (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) ? vec3(0.0) : texture(tSrc, uv).rgb;
  float ru2 = dot(xu, xu);
  c *= mix(1.0, 1.0 / ((1.0 + ru2) * (1.0 + ru2)), uVignette);
  c = c * uExposure;
  float n1 = hash21(gl_FragCoord.xy + uSeed * 91.7) - 0.5, n2 = hash21(gl_FragCoord.yx * 1.31 + uSeed * 17.3) - 0.5;
  c += (n1 + n2) * (uRead + uShot * sqrt(max(c, 0.0)));
  c = uBlackLevel + (1.0 - uBlackLevel) * pow(clamp(c, 0.0, 1.0), vec3(1.0 / uCamGamma));
  o = vec4(clamp(c, 0.0, 1.0), 1.0);
}
`;

/** Radial lens: x_u = x_d (1 + k1 r_d^2 + k2 r_d^4). Solve for x_d given x_u (Newton on r). */
export function distortNormalized([xu, yu], k1, k2) {
  const ru = Math.hypot(xu, yu);
  if (ru < 1e-9 || (!k1 && !k2)) return [xu, yu];
  let r = ru;
  for (let i = 0; i < 20; i++) { const f = r * (1 + k1 * r * r + k2 * r ** 4) - ru, df = 1 + 3 * k1 * r * r + 5 * k2 * r ** 4; r -= f / df; }
  return [xu * r / ru, yu * r / ru];
}

export class Studio {
  constructor(app) {
    this.app = app;
    this.scene = new THREE.Scene();
    this.fs = new FullscreenPass();
    this.mats = [];
    this.projTex = { value: null };
    this.common = {
      tProj: this.projTex, tProjDepth: { value: null }, uProjVP: { value: new THREE.Matrix4() }, uProjPos: { value: new THREE.Vector3() },
      uGain: { value: 1.0 }, uBlack: { value: 0.004 }, uAmbient: { value: 0.03 }, uGamma: { value: 2.2 }, uRefDist: { value: 2.4 }, uProjOn: { value: 1 },
      uViewPos: { value: new THREE.Vector3() },
      uFocus: { value: 2.3 }, uDefocus: { value: 0 }, uBounce: { value: 0 }, uProjRes: { value: new THREE.Vector2(1920, 1080) },
    };
    this.projCam = new THREE.Camera(); this.projCam.matrixAutoUpdate = false; this.projCam.matrixWorldAutoUpdate = false;
    this.webcam = new THREE.Camera(); this.webcam.matrixAutoUpdate = false; this.webcam.matrixWorldAutoUpdate = false;
    this.depthRT = null;
    this.camMat = shaderMat(CAMERA_FRAG, { tSrc: { value: null }, uExposure: { value: 1 }, uSeed: { value: 0 }, uK1: { value: 0 }, uK2: { value: 0 }, uMargin: { value: 1 }, uVignette: { value: 0 }, uCamGamma: { value: 2.2 }, uBlackLevel: { value: 0 }, uShot: { value: 0 }, uRead: { value: 0 }, uRes: { value: new THREE.Vector2() }, uF: { value: new THREE.Vector2() } });
    this.camRing = []; this.camIndex = 0;
    this.toneMat = shaderMat(TONEMAP_FRAG, { tSrc: { value: null }, uExposure: { value: 1 }, uNoise: { value: 0 }, uSeed: { value: 0 }, uAces: { value: 1 } });
    this.depthMat = new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: LIT_VERT, fragmentShader: DEPTH_FRAG, uniforms: { uProjPos: this.common.uProjPos }, side: THREE.DoubleSide });
    this._buildRoom();
    this.rebuildObject();
  }

  material({ color = '#ffffff', wood = null, grain = [1, 0, 0], seed = 0, gloss = 0 } = {}) {
    const w = WOOD[wood];
    const m = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: LIT_VERT, fragmentShader: LIT_FRAG, side: THREE.DoubleSide,
      uniforms: {
        ...this.common,
        uColor: { value: new THREE.Color(color) }, uWood: { value: w ? 1 : 0 }, uSeed: { value: seed }, uGloss: { value: gloss },
        uGrain: { value: new THREE.Vector3(...grain) },
        uLight: { value: new THREE.Vector3(...(w?.light || [1, 1, 1])) }, uDark: { value: new THREE.Vector3(...(w?.dark || [1, 1, 1])) },
      },
    });
    this.mats.push(m);
    return m;
  }

  _buildRoom() {
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(8, 8), this.material({ color: '#3a3733' }));
    floor.rotation.x = -Math.PI / 2;
    const wall = new THREE.Mesh(new THREE.PlaneGeometry(8, 3.2), this.material({ color: '#cfcac1' }));
    wall.position.set(0, 1.6, -0.62);
    this.room = new THREE.Group(); this.room.add(floor, wall);
    this.scene.add(this.room);
    // projector and camera bodies + frusta (visible only in the audience view)
    this.gizmos = new THREE.Group();
    const body = (c) => new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.08, 0.2), new THREE.MeshBasicMaterial({ color: c }));
    this.projBody = body(0x2b2f36); this.camBody = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.05, 0.04), new THREE.MeshBasicMaterial({ color: 0x1d1f22 }));
    this.projFrustum = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0xffc14d, transparent: true, opacity: 0.22 }));
    this.camFrustum = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0x5fd4ff, transparent: true, opacity: 0.18 }));
    this.truthFrustum = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0x7dff9a, transparent: true, opacity: 0.8 }));
    this.gizmos.add(this.projBody, this.camBody, this.projFrustum, this.camFrustum, this.truthFrustum);
    this.scene.add(this.gizmos);
    this.props = new THREE.Group(); this.scene.add(this.props);
  }

  rebuildObject() {
    const sim = this.app.state.sim;
    if (this.object) { this.scene.remove(this.object.group); this.object.dispose(); }
    this.object = buildModel(sim.object, sim.objectParams || {});
    const wood = this.object.spec.wood;
    this.object.parts.forEach((p, i) => {
      p.mesh.material = p.color ? this.material({ color: p.color, gloss: 0.05 }) : this.material({ wood: WOOD[wood] ? wood : null, color: '#ecebe6', grain: p.grain, seed: i * 1.37 });
    });
    this.scene.add(this.object.group);
    this.rebuildProps();
  }

  rebuildProps() {
    this.props.clear();
    for (const pr of this.app.state.sim.props) {
      let m;
      if (pr.type === 'mug') {
        m = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.04, 0.1, 28), this.material({ color: '#f2f0ea', gloss: 0.6 }));
        m.position.set(pr.pos[0], pr.pos[1] + 0.05, pr.pos[2]);
      } else if (pr.type === 'books') {
        m = new THREE.Group();
        ['#7a2a24', '#23415f', '#c7b48a'].forEach((c, i) => {
          const b = new THREE.Mesh(new THREE.BoxGeometry(0.2 - i * 0.015, 0.035, 0.15 - i * 0.01), this.material({ color: c }));
          b.position.y = 0.0175 + i * 0.035; b.rotation.y = (i - 1) * 0.08; m.add(b);
        });
        m.position.fromArray(pr.pos);
      } else if (pr.type === 'paper') {
        // a flat, dark sheet: unmeasured colour, (almost) no geometry change
        m = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.002, 0.12), this.material({ color: pr.color || '#5a3b2a' }));
        m.position.set(pr.pos[0], pr.pos[1] + 0.001, pr.pos[2]);
      } else {
        m = new THREE.Mesh(new THREE.SphereGeometry(0.05, 24, 16), this.material({ color: '#cc8844', gloss: 0.3 }));
        m.position.set(pr.pos[0], pr.pos[1] + 0.05, pr.pos[2]);
      }
      this.props.add(m);
    }
  }

  /** Ground-truth projector intrinsics/extrinsics (OpenCV convention). */
  projectorTruth() {
    const p = this.app.state.sim.projector, { width, height } = this.app.state.output;
    const K = intrinsicsFromThrow({ width, height, throwRatio: p.throwRatio, shift: p.shift });
    const { R, t } = lookAtCV(p.pos, p.target);
    return { K, R, t, width, height };
  }
  cameraTruth() {
    const c = this.app.state.sim.camera;
    const f = c.width / (2 * Math.tan((c.hfov * Math.PI) / 360));
    const K = [f, f, c.width / 2, c.height / 2];
    const { R, t } = lookAtCV(c.pos, c.target);
    const r = this.app.state.sim.realism;
    const dist = r?.enabled ? [r.k1, r.k2] : [0, 0];
    return { K, R, t, width: c.width, height: c.height, dist };
  }

  /** Where the (possibly distorted) webcam sees a world point, in pixels. */
  cameraProject(X) {
    const C = this.cameraTruth();
    const [u, v, z] = projectPoint(C.K, C.R, C.t, X);
    const [xd, yd] = distortNormalized([(u - C.K[2]) / C.K[0], (v - C.K[3]) / C.K[1]], ...C.dist);
    return [C.K[2] + xd * C.K[0], C.K[3] + yd * C.K[1], z];
  }

  _setCam(cam, { K, R, t, width, height }) {
    cam.projectionMatrix.set(...glProjection(K, width, height, 0.02, 30));
    cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert();
    cam.matrixWorldInverse.set(...glView(R, t));
    cam.matrixWorld.copy(cam.matrixWorldInverse).invert();
  }

  update(renderer, outputTexture) {
    const st = this.app.state;
    this.object.setChannels(this.app.channelValues());
    const P = this.projectorTruth();
    this._setCam(this.projCam, P);
    this.common.uProjVP.value.multiplyMatrices(this.projCam.projectionMatrix, this.projCam.matrixWorldInverse);
    this.common.uProjPos.value.setFromMatrixPosition(this.projCam.matrixWorld);
    this.common.uGain.value = st.sim.projector.lumens;
    this.common.uBlack.value = st.sim.projector.black;
    this.common.uAmbient.value = st.sim.ambient;
    this.common.uGamma.value = st.output.gamma;
    const real = st.sim.realism;
    this.common.uDefocus.value = real?.enabled ? real.defocus : 0;
    this.common.uFocus.value = real?.focus ?? 2.3;
    this.common.uBounce.value = real?.enabled ? real.bounce : 0;
    this.common.uProjRes.value.set(P.width, P.height);
    this.projTex.value = outputTexture;
    // projector depth (shadow map): distance from the lens to the first surface
    if (!this.depthRT || this.depthRT.width !== P.width / 2) {
      this.depthRT?.dispose();
      this.depthRT = makeRT(P.width / 2, P.height / 2, { type: THREE.FloatType, filter: THREE.NearestFilter, depth: true });
    }
    this.scene.overrideMaterial = this.depthMat;
    this.gizmos.visible = false;
    renderer.setRenderTarget(this.depthRT);
    renderer.setClearColor(0x000000, 0);
    renderer.clear();
    renderer.render(this.scene, this.projCam);
    this.scene.overrideMaterial = null;
    this.common.tProjDepth.value = this.depthRT.texture;
    this._updateGizmos(P);
  }

  _frustumLines(cam, info, far = 3) {
    const { K, width, height } = info;
    const corners = [[0, 0], [width, 0], [width, height], [0, height]].map(([u, v]) => new THREE.Vector3((u - K[2]) / K[0] * far, -(v - K[3]) / K[1] * far, -far).applyMatrix4(cam.matrixWorld));
    const o = new THREE.Vector3().setFromMatrixPosition(cam.matrixWorld);
    const pts = [];
    for (let i = 0; i < 4; i++) pts.push(o, corners[i], corners[i], corners[(i + 1) % 4]);
    return new THREE.BufferGeometry().setFromPoints(pts);
  }

  _updateGizmos(P) {
    const C = this.cameraTruth();
    this._setCam(this.webcam, C);
    this.projBody.position.setFromMatrixPosition(this.projCam.matrixWorld); this.projBody.quaternion.setFromRotationMatrix(this.projCam.matrixWorld);
    this.projBody.position.add(new THREE.Vector3(0, 0, 0.1).applyQuaternion(this.projBody.quaternion));
    this.camBody.position.setFromMatrixPosition(this.webcam.matrixWorld); this.camBody.quaternion.setFromRotationMatrix(this.webcam.matrixWorld);
    this.projFrustum.geometry.dispose(); this.projFrustum.geometry = this._frustumLines(this.projCam, P, 2.45);
    this.camFrustum.geometry.dispose(); this.camFrustum.geometry = this._frustumLines(this.webcam, C, 2.45);
    const pose = this.app.state.model.pose;
    this.truthFrustum.visible = false;
    if (pose && this.app.state.view.showTruth) {
      const cam = new THREE.Camera();
      cam.matrixWorldInverse.set(...glView(pose.R, pose.t)); cam.matrixWorld.copy(cam.matrixWorldInverse).invert();
      this.truthFrustum.geometry.dispose();
      this.truthFrustum.geometry = this._frustumLines(cam, { K: pose.K, width: P.width, height: P.height }, 2.45);
      this.truthFrustum.visible = true;
    }
  }

  /** Render the room as the audience sees it (linear HDR into rt). */
  renderView(renderer, camera, rt) {
    this.gizmos.visible = true;
    this.common.uViewPos.value.copy(camera.position);
    renderer.setRenderTarget(rt);
    renderer.setClearColor(0x050505, 1); renderer.clear();
    renderer.render(this.scene, camera);
  }

  /**
   * The virtual webcam. Returns a texture and optionally the pixels. With
   * realism on, frames come out of a short delay line, like a USB camera:
   * the frame you get was exposed `latency` captures ago.
   */
  captureCamera(renderer, { read = false, reuse = false } = {}) {
    const c = this.app.state.sim.camera, real = this.app.state.sim.realism;
    if (reuse && this.camOut && this._capFrame === this.app.clock.frame) return { texture: this.camOut.texture, width: c.width, height: c.height };
    this._capFrame = this.app.clock.frame;
    const realOn = !!real?.enabled;
    const margin = realOn ? 1.25 : 1;
    if (!this.camLin || this.camLin.width !== c.width || this.camLin.height !== c.height) {
      this.camLin?.dispose(); this.camRing.forEach((t) => t.dispose()); this.camRing = [];
      this.camLin = makeRT(c.width, c.height, { type: THREE.HalfFloatType, depth: true });
    }
    const latency = this.cameraLatency;
    while (this.camRing.length < latency + 1) this.camRing.push(makeRT(c.width, c.height, { type: THREE.UnsignedByteType }));
    const C = this.cameraTruth();
    // with a distorted lens, render a wider field of view and resample it through the lens model
    this._setCam(this.webcam, { ...C, K: [C.K[0] / margin, C.K[1] / margin, C.K[2], C.K[3]] });
    this.gizmos.visible = false;
    this.common.uViewPos.value.setFromMatrixPosition(this.webcam.matrixWorld);
    renderer.setRenderTarget(this.camLin); renderer.setClearColor(0x000000, 1); renderer.clear();
    renderer.render(this.scene, this.webcam);
    const slot = this.camRing[this.camIndex % this.camRing.length];
    if (realOn) {
      const u = this.camMat.uniforms;
      u.tSrc.value = this.camLin.texture;
      u.uExposure.value = c.exposure; u.uSeed.value = Math.random() * 100; u.uK1.value = real.k1; u.uK2.value = real.k2; u.uMargin.value = margin;
      u.uVignette.value = real.vignette; u.uCamGamma.value = real.camGamma; u.uBlackLevel.value = real.blackLevel; u.uShot.value = real.shot; u.uRead.value = c.noise;
      u.uRes.value.set(c.width, c.height); u.uF.value.set(C.K[0], C.K[1]);
      this.fs.render(renderer, this.camMat, slot);
    } else {
      const u = this.toneMat.uniforms;
      u.tSrc.value = this.camLin.texture; u.uExposure.value = c.exposure; u.uNoise.value = c.noise; u.uSeed.value = Math.random() * 100; u.uAces.value = 0;
      this.fs.render(renderer, this.toneMat, slot);
    }
    this.camIndex++;
    const n = this.camRing.length;
    const out = this.camRing[(((this.camIndex - 1 - latency) % n) + n) % n];
    this.camOut = out;
    if (!read) return { texture: out.texture, width: c.width, height: c.height };
    const buf = new Uint8Array(c.width * c.height * 4);
    renderer.readRenderTargetPixels(out, 0, 0, c.width, c.height, buf);
    // GL rows are bottom-up; flip to top-row-first like a real camera frame
    const row = c.width * 4, flipped = new Uint8Array(buf.length);
    for (let y = 0; y < c.height; y++) flipped.set(buf.subarray((c.height - 1 - y) * row, (c.height - y) * row), y * row);
    return { texture: out.texture, width: c.width, height: c.height, data: flipped };
  }

  get cameraLatency() { const r = this.app.state.sim.realism; return r?.enabled ? Math.max(0, Math.round(r.latency)) : 0; }

  /** Display a linear RT through the tone mapper into the current viewport. */
  display(renderer, rt, exposure = 1.6, target = null) {
    const u = this.toneMat.uniforms;
    u.tSrc.value = rt.texture; u.uExposure.value = exposure; u.uNoise.value = 0; u.uAces.value = 1;
    this.fs.render(renderer, this.toneMat, target, false);
  }

  /** Where the true projector would put a world point (for ground-truth error). */
  truthProject(X) { const P = this.projectorTruth(); return projectPoint(P.K, P.R, P.t, X); }
}
