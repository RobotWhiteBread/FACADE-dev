// Generative bridge client + projector output window.

import * as THREE from 'three';
import { Pipeline, FullscreenPass, shaderMat, makeRT } from '../gl/pipeline.js';

const COND_FRAG = /* glsl */ `
precision highp float;
in vec2 vUv;
uniform sampler2D tG0, tG1; uniform vec3 uProjPos; uniform float uNear, uFar, uMode;
layout(location = 0) out vec4 o;
void main(){
  vec2 uv = vec2(vUv.x, 1.0 - vUv.y);         // write top row first for readPixels
  vec4 g0 = texture(tG0, uv), g1 = texture(tG1, uv);
  if (g1.w < 0.5) { o = vec4(0.0, 0.0, 0.0, 1.0); return; }
  if (uMode < 0.5) { float d = length(g0.xyz - uProjPos); float v = 1.0 - clamp((d - uNear) / (uFar - uNear), 0.0, 1.0); o = vec4(vec3(v), 1.0); }
  else o = vec4(normalize(g1.xyz) * 0.5 + 0.5, 1.0);
}
`;

/**
 * Streams depth + normal maps (rendered from the projector's own viewpoint)
 * to a local diffusion server and shows what comes back. Because the
 * conditioning is in projector space, the generated frame is already aligned.
 */
export class GenerativeBridge {
  constructor(app) {
    this.app = app; this.ws = null; this.status = 'disconnected'; this.inflight = false; this.lastSend = 0; this.fps = 0;
    this.fs = new FullscreenPass();
    this.mat = shaderMat(COND_FRAG, { tG0: { value: null }, tG1: { value: null }, uProjPos: { value: new THREE.Vector3() }, uNear: { value: 0.5 }, uFar: { value: 5 }, uMode: { value: 0 } });
    this.size = [512, 288];
    this.canvas = document.createElement('canvas');
    this.tex = null;
  }
  connect() {
    const url = this.app.state.generative.url;
    this.ws?.close();
    this.status = 'connecting';
    const ws = new WebSocket(url); ws.binaryType = 'arraybuffer';
    ws.onopen = () => { this.status = 'connected'; this.app.log(`Generative bridge connected: ${url}`); };
    ws.onclose = () => { this.status = 'disconnected'; this.inflight = false; };
    ws.onerror = () => { this.status = 'error'; };
    ws.onmessage = async (e) => {
      if (typeof e.data === 'string') { try { const m = JSON.parse(e.data); if (m.info) this.app.log(`Bridge: ${m.info}`); } catch { /* ignore */ } return; }
      const bmp = await createImageBitmap(new Blob([e.data], { type: 'image/jpeg' }));
      if (!this.tex) { this.tex = new THREE.Texture(bmp); this.tex.flipY = false; this.tex.colorSpace = THREE.NoColorSpace; this.tex.minFilter = THREE.LinearFilter; }
      else { this.tex.image?.close?.(); this.tex.image = bmp; }
      this.tex.needsUpdate = true;
      const C = this.app.common; C.tGen.value = this.tex; C.uHasGen.value = 1;
      const now = performance.now(); this.frames = (this.frames || 0) + 1; this.latencyMs = now - this.lastSend;
      this.fps = this.fps ? this.fps * 0.8 + 200 / Math.max(1, this.latencyMs) : 1000 / Math.max(1, this.latencyMs); this.inflight = false;
    };
    this.ws = ws;
  }
  disconnect() { this.ws?.close(); this.ws = null; this.app.common.uHasGen.value = 0; }

  _read(mode) {
    const p = this.app.mainPipeline, r = this.app.renderer;
    const [w, h] = this.size;
    if (!this.rt) this.rt = makeRT(w, h);
    const u = this.mat.uniforms;
    u.tG0.value = p.gbuf.textures[0]; u.tG1.value = p.gbuf.textures[1]; u.uMode.value = mode;
    u.uProjPos.value.copy(this.app.common.uProjPos.value);
    if (this.app.common.uHasProj.value < 0.5) u.uProjPos.value.set(0, 1, 3);
    this.fs.render(r, this.mat, this.rt);
    const buf = new Uint8ClampedArray(w * h * 4);
    r.readRenderTargetPixels(this.rt, 0, 0, w, h, buf);
    return new ImageData(buf, w, h);
  }

  async _png(img) {
    this.canvas.width = img.width; this.canvas.height = img.height;
    this.canvas.getContext('2d').putImageData(img, 0, 0);
    return new Promise((res) => this.canvas.toBlob((b) => res(b), 'image/png'));
  }

  async update() {
    const g = this.app.state.generative;
    if (!g.enabled || this.status !== 'connected' || this.inflight) return;
    if (performance.now() - this.lastSend < 60) return;
    this.inflight = true; this.lastSend = performance.now();
    const depth = await this._png(this._read(0));
    const normal = await this._png(this._read(1));
    const header = JSON.stringify({ prompt: g.prompt, strength: g.strength, seed: g.seed ?? 42, t: this.app.clock.time, width: this.size[0], height: this.size[1] });
    const enc = new TextEncoder().encode(header);
    const parts = [new Uint32Array([enc.length]), enc, new Uint32Array([depth.size]), await depth.arrayBuffer(), new Uint32Array([normal.size]), await normal.arrayBuffer()];
    this.ws.send(new Blob(parts));
  }
}

const BLIT_FRAG = /* glsl */ `
precision highp float;
in vec2 vUv; uniform sampler2D tSrc;
layout(location = 0) out vec4 o;
void main(){ o = vec4(texture(tSrc, vUv).rgb, 1.0); }
`;

/** A second window on the projector: its own WebGL context, its own pipeline, the same state. */
export class ProjectorWindow {
  constructor(app) { this.app = app; this.win = null; }
  get open() { return !!this.win && !this.win.closed && !!this.pipeline; }
  launch() {
    if (this.open) { this.win.focus(); return; }
    const { width, height } = this.app.state.output;
    this.win = window.open('output.html', 'facade-projector', `popup=yes,width=${Math.min(width, 1280)},height=${Math.min(height, 720)}`);
    if (!this.win) { this.app.log('Pop-up blocked: allow pop-ups for the projector window.', 'warn'); return; }
    // the pop-up starts as about:blank and then loads output.html; wait for its canvas
    const t0 = performance.now();
    const tryInit = () => {
      if (this.pipeline || !this.win || this.win.closed) return;
      let c = null;
      try { c = this.win.document.readyState !== 'loading' ? this.win.document.querySelector('canvas') : null; } catch { /* cross-document race */ }
      if (c) this._init(c); else if (performance.now() - t0 < 8000) setTimeout(tryInit, 50);
    };
    tryInit();
  }
  _init(canvas) {
    if (this.pipeline) return;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(1);
    this.pipeline = new Pipeline(this.renderer, this.app, { label: 'projector' });
    this.fs = new FullscreenPass();
    this.blit = shaderMat(BLIT_FRAG, { tSrc: { value: null } });
    this.win.addEventListener('beforeunload', () => { this.pipeline = null; this.renderer?.dispose(); });
    this.app.log('Projector window open — drag it to the projector display and double-click for full screen.');
  }
  render() {
    if (!this.open) return;
    const p = this.pipeline, r = this.renderer;
    this.app.currentPipeline = p;
    const doc = this.win.document, dpr = this.win.devicePixelRatio || 1;
    const cw = doc.documentElement.clientWidth, ch = doc.documentElement.clientHeight;
    if (cw !== this._w || ch !== this._h || dpr !== this._dpr) { r.setPixelRatio(dpr); r.setSize(cw, ch, false); this._w = cw; this._h = ch; this._dpr = dpr; }
    p.pattern = this.app.mainPipeline.pattern;
    p.render();
    this.blit.uniforms.tSrc.value = p.output.texture;
    this.fs.render(r, this.blit, null);
  }
  invalidate(what) { this.pipeline?.invalidate(what); }
}
