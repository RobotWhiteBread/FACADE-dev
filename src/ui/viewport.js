// The stage: one WebGL canvas split into panes (studio / projector output /
// camera) plus an SVG overlay for handles. All mapping interaction lives here:
// corner dragging, zoom, keyboard nudges, mask drawing, pose crosshair,
// camera clicks.

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { FullscreenPass, makeRT, shaderMat } from '../gl/pipeline.js';
import { svg } from './dom.js';
import { makeMask, makeQuad } from '../state.js';

const BLIT = /* glsl */ `
precision highp float;
in vec2 vUv; uniform sampler2D tSrc; uniform float uFlip, uGamma;
layout(location = 0) out vec4 o;
void main(){ vec2 uv = uFlip > 0.5 ? vec2(vUv.x, 1.0 - vUv.y) : vUv; vec3 c = texture(tSrc, uv).rgb; o = vec4(uGamma > 0.0 ? pow(c, vec3(uGamma)) : c, 1.0); }
`;

export class Viewport {
  constructor(app, stage) {
    this.app = app; this.stage = stage;
    this.canvas = app.renderer.domElement;
    this.overlay = stage.querySelector('#overlay');
    this.fs = new FullscreenPass();
    this.blit = shaderMat(BLIT, { tSrc: { value: null }, uFlip: { value: 0 }, uGamma: { value: 0 } });
    this.panes = {};
    this.zoom = { s: 1, x: 0, y: 0 };
    this.cam = new THREE.PerspectiveCamera(38, 1, 0.05, 60);
    this.cam.position.set(1.45, 1.2, 2.55);
    this.controls = new OrbitControls(this.cam, this.canvas);
    this.controls.target.set(-0.05, 0.42, 0); this.controls.enableDamping = true; this.controls.dampingFactor = 0.08;
    this.controls.update();
    app.audienceCamera = this.cam;
    this.camClicks = [];
    this.drag = null;
    this._bind();
  }

  // ------------------------------------------------------------ layout
  layout() {
    const r = this.stage.getBoundingClientRect();
    const W = Math.max(50, Math.floor(r.width)), H = Math.max(50, Math.floor(r.height));
    if (W !== this.W || H !== this.H) { this.app.renderer.setSize(W, H, false); this.canvas.style.width = `${W}px`; this.canvas.style.height = `${H}px`; this.W = W; this.H = H; this.overlay.setAttribute('viewBox', `0 0 ${W} ${H}`); }
    const mode = this.app.state.view.mode, g = 6;
    const P = {};
    if (mode === 'output') P.output = [0, 0, W, H];
    else if (mode === 'studio') P.studio = [0, 0, W, H];
    else if (mode === 'camera') P.camera = [0, 0, W, H];
    else {
      const lw = Math.floor(W * 0.58);
      P.studio = [0, 0, lw - g / 2, H];
      const rh = Math.floor(H / 2);
      P.output = [lw + g / 2, 0, W - lw - g / 2, rh - g / 2];
      P.camera = [lw + g / 2, rh + g / 2, W - lw - g / 2, H - rh - g / 2];
    }
    this.panes = Object.fromEntries(Object.entries(P).map(([k, [x, y, w, h]]) => [k, { x, y, w, h }]));
    // letterboxed content rects
    const { width: OW, height: OH } = this.app.state.output;
    if (this.panes.output) this.panes.output.content = this._fit(this.panes.output, OW, OH, this.zoom);
    const cs = this.app.camera.size();
    if (this.panes.camera && cs.width) this.panes.camera.content = this._fit(this.panes.camera, cs.width, cs.height);
  }

  _fit(p, w, h, z = { s: 1, x: 0, y: 0 }) {
    const pad = 10;
    const s = Math.min((p.w - 2 * pad) / w, (p.h - 2 * pad) / h) * z.s;
    const cw = w * s, ch = h * s;
    return { x: p.x + (p.w - cw) / 2 + z.x, y: p.y + (p.h - ch) / 2 + z.y, w: cw, h: ch, s, srcW: w, srcH: h };
  }

  outToScreen([x, y]) { const c = this.panes.output.content; return [c.x + x * c.s, c.y + y * c.s]; }
  screenToOut(x, y) { const c = this.panes.output.content; return [(x - c.x) / c.s, (y - c.y) / c.s]; }
  camToScreen([u, v]) { const c = this.panes.camera.content; return [c.x + u * c.s, c.y + v * c.s]; }
  screenToCam(x, y) { const c = this.panes.camera.content; return [(x - c.x) / c.s, (y - c.y) / c.s]; }
  paneAt(x, y) { for (const [k, p] of Object.entries(this.panes)) if (x >= p.x && y >= p.y && x < p.x + p.w && y < p.y + p.h) return k; return null; }

  // ------------------------------------------------------------ drawing
  _setViewport(rect, clip = null) {
    const r = this.app.renderer, H = this.H;
    r.setRenderTarget(null);
    r.setViewport(rect.x, H - rect.y - rect.h, rect.w, rect.h);
    const c = clip || rect;
    r.setScissor(c.x, H - c.y - c.h, c.w, c.h); r.setScissorTest(true);
  }

  draw() {
    this.layout();
    const app = this.app, r = app.renderer;
    r.setRenderTarget(null); r.setScissorTest(false); r.setViewport(0, 0, this.W, this.H);
    r.setClearColor(0x0b0c0e, 1); r.clear();
    const dpr = r.getPixelRatio();
    if (this.panes.studio) {
      const p = this.panes.studio;
      if (this.autoOrbit) {
        const t = performance.now() / 1000, tg = this.controls.target;
        if (!this._orbit) { const d = this.cam.position.clone().sub(tg); this._orbit = { r: Math.hypot(d.x, d.z), y: d.y, az: Math.atan2(d.x, d.z), t0: t }; }
        const o = this._orbit, az = o.az + 0.42 * Math.sin((t - o.t0) * 0.16);
        this.cam.position.set(tg.x + o.r * Math.sin(az), tg.y + o.y + 0.12 * Math.sin((t - o.t0) * 0.11), tg.z + o.r * Math.cos(az));
      } else this._orbit = null;
      this.controls.enabled = true; this.controls.update();
      this.cam.aspect = p.w / p.h; this.cam.updateProjectionMatrix();
      const w = Math.max(16, Math.floor(p.w * dpr)), h = Math.max(16, Math.floor(p.h * dpr));
      if (!this.audRT || this.audRT.width !== w || this.audRT.height !== h) { this.audRT?.dispose(); this.audRT = makeRT(w, h, { type: THREE.HalfFloatType, depth: true }); this.audRT.samples = 4; }
      if (app.state.sim.enabled) app.studio.renderView(r, this.cam, this.audRT);
      this._setViewport(p);
      r.setClearColor(0x101114, 1); r.clear();
      if (app.state.sim.enabled) app.studio.display(r, this.audRT, app.state.sim.viewExposure ?? 2.4, null);
    }
    if (this.panes.output) {
      const p = this.panes.output;
      this._setViewport(p); r.setClearColor(0x15161a, 1); r.clear();
      this._setViewport(p.content, p);
      r.setClearColor(0x000000, 1); r.clear();
      this.blit.uniforms.tSrc.value = app.mainPipeline.output.texture; this.blit.uniforms.uFlip.value = 0; this.blit.uniforms.uGamma.value = 0;
      this.fs.render(r, this.blit, null, false);
    }
    if (this.panes.camera) {
      const p = this.panes.camera;
      if (app.camera.isSim && app.state.sim.enabled && !app.sl.busy && !app._radBusy && app.clock.frame % 2 === 0) app.studio.captureCamera(r, { reuse: true });
      this._setViewport(p); r.setClearColor(0x121316, 1); r.clear();
      const tex = app.camera.texture();
      if (tex && p.content) {
        this._setViewport(p.content, p);
        this.blit.uniforms.tSrc.value = tex; this.blit.uniforms.uFlip.value = 0; this.blit.uniforms.uGamma.value = 0;
        this.fs.render(r, this.blit, null, false);
      }
    }
    r.setScissorTest(false);
    this.drawOverlay();
  }

  drawOverlay() {
    const app = this.app, o = this.overlay, sel = app.selection;
    while (o.firstChild) o.removeChild(o.firstChild);
    const add = (el) => { o.appendChild(el); return el; };
    const label = (x, y, text, cls = 'pane-label') => { const t = add(svg('text', { x, y, class: cls })); t.textContent = text; return t; };
    for (const [k, p] of Object.entries(this.panes)) {
      const names = { studio: 'STUDIO · virtual room (drag to orbit)', output: `PROJECTOR OUTPUT · ${app.state.output.width}×${app.state.output.height}${this.zoom.s > 1.01 ? ` · ${this.zoom.s.toFixed(1)}×` : ''}`, camera: `CAMERA · ${app.camera.label}` };
      if (k === 'studio' && !app.state.sim.enabled) label(p.x + p.w / 2, p.y + p.h / 2, 'Studio simulation is off (Studio tab)', 'empty-label');
      label(p.x + 10, p.y + 18, names[k]);
    }
    const P = this.panes.output;
    if (P) {
      const clip = add(svg('clipPath', { id: 'clip-out' }));
      clip.appendChild(svg('rect', { x: P.x, y: P.y, width: P.w, height: P.h }));
      const g = add(svg('g', { 'clip-path': 'url(#clip-out)' }));
      const quadsOn = app.state.mapping.mode !== 'model' || app.state.mapping.quadsWithModel;
      app.state.surfaces.forEach((s) => {
        if (!s.visible || (!quadsOn && app.selection.surface !== s.id)) return;
        const q = app.surfaceCorners(s).map((c) => this.outToScreen(c));
        const active = sel.surface === s.id;
        g.appendChild(svg('polygon', { points: q.map((p) => p.join(',')).join(' '), class: active ? 'quad active' : 'quad' }));
        const cx = q.reduce((a, p) => a + p[0], 0) / 4, cy = q.reduce((a, p) => a + p[1], 0) / 4;
        const t = svg('text', { x: cx, y: cy, class: active ? 'quad-name active' : 'quad-name', 'text-anchor': 'middle' }); t.textContent = s.name + (s.rig ? (sel.poseEdit === 'open' && active ? ' (open pose)' : ' ⇄') : ''); g.appendChild(t);
        if (!s.locked) q.forEach((p, i) => {
          const isSel = active && sel.corner === i;
          g.appendChild(svg('circle', { cx: p[0], cy: p[1], r: isSel ? 7 : 5, class: isSel ? 'handle sel' : active ? 'handle active' : 'handle' }));
          if (active) { const n = svg('text', { x: p[0] + 9, y: p[1] - 8, class: 'handle-num' }); n.textContent = String(i + 1); g.appendChild(n); }
        });
      });
      app.state.masks.forEach((m) => {
        if (!m.points.length) return;
        const q = m.points.map((c) => this.outToScreen(c));
        const active = sel.mask === m.id;
        g.appendChild(svg(m.points.length > 2 ? 'polygon' : 'polyline', { points: q.map((p) => p.join(',')).join(' '), class: active ? 'mask active' : 'mask' }));
        if (active) q.forEach((p) => g.appendChild(svg('rect', { x: p[0] - 4, y: p[1] - 4, width: 8, height: 8, class: 'mask-pt' })));
      });
      const ph = app.poseHelper?.crosshair;
      if (ph) { const [x, y] = this.outToScreen(ph); g.appendChild(svg('circle', { cx: x, cy: y, r: 10, class: 'pose-cross' })); g.appendChild(svg('line', { x1: x - 16, y1: y, x2: x + 16, y2: y, class: 'pose-cross' })); g.appendChild(svg('line', { x1: x, y1: y - 16, x2: x, y2: y + 16, class: 'pose-cross' })); }
      for (const pt of app.state.model.points) { const [x, y] = this.outToScreen(pt.p2); g.appendChild(svg('circle', { cx: x, cy: y, r: 3.5, class: 'pose-pt' })); }
      for (const b of app.camloop.blobs || []) { const [x, y] = this.outToScreen([b.x, b.y]); g.appendChild(svg('circle', { cx: x, cy: y, r: Math.max(6, Math.sqrt(b.area) * P.content.s * 0.6), class: 'blob' })); }
    }
    const Cp = this.panes.camera;
    if (Cp?.content) {
      const g = add(svg('g', {}));
      for (const pl of app.sl.lastPlanes || []) {
        const q = (pl.camView || pl.cam).map((c) => this.camToScreen(c));
        g.appendChild(svg('polygon', { points: q.map((p) => p.join(',')).join(' '), class: pl.background ? 'plane bg' : 'plane' }));
      }
      this.camClicks.forEach((c, i) => { const [x, y] = this.camToScreen(c); g.appendChild(svg('circle', { cx: x, cy: y, r: 5, class: 'cam-click' })); const t = svg('text', { x: x + 8, y: y - 6, class: 'handle-num' }); t.textContent = String(i + 1); g.appendChild(t); });
      if (app.selection.tool === 'camquad' || app.selection.tool === 'posecam') label(Cp.x + 10, Cp.y + Cp.h - 12, app.selection.tool === 'camquad' ? `Click the 4 corners of a face: TL, TR, BR, BL (${this.camClicks.length}/4)` : 'Click the selected model corner in the camera image', 'hint-label');
    }
  }

  // ------------------------------------------------------------ interaction
  _bind() {
    const st = this.stage;
    st.addEventListener('pointerdown', (e) => this._down(e), true);
    window.addEventListener('pointermove', (e) => this._move(e));
    window.addEventListener('pointerup', (e) => this._up(e));
    st.addEventListener('wheel', (e) => this._wheel(e), { passive: false });
    st.addEventListener('dblclick', (e) => this._dbl(e));
    st.addEventListener('contextmenu', (e) => { if (this.paneAt(...this._xy(e)) !== 'studio') e.preventDefault(); });
  }
  _xy(e) { const r = this.stage.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; }

  _down(e) {
    const [x, y] = this._xy(e);
    const pane = this.paneAt(x, y);
    this.controls.enabled = pane === 'studio';
    if (pane === 'studio' || e.button === 2) return;
    const app = this.app, sel = app.selection;
    if (pane === 'output') {
      if (e.button === 1 || e.shiftKey && e.altKey) { this.drag = { kind: 'pan', x, y, z: { ...this.zoom } }; e.preventDefault(); return; }
      const p = this.screenToOut(x, y);
      if (sel.tool === 'mask') {
        let m = app.state.masks.find((k) => k.id === sel.mask);
        if (!m) { app.record(); m = makeMask([], { name: `Mask ${app.state.masks.length + 1}` }); app.state.masks.push(m); sel.mask = m.id; app.emit('selection'); }
        app.record(); m.points.push(p); app.changed('mask'); return;
      }
      if (sel.tool === 'posepro' && app.poseHelper) { app.poseHelper.crosshair = p; this.drag = { kind: 'cross' }; return; }
      // nearest handle
      let best = null;
      const tol = 11;
      for (const s of app.state.surfaces) {
        if (!s.visible || s.locked) continue;
        app.surfaceCorners(s).forEach((c, i) => { const [sx, sy] = this.outToScreen(c); const d = Math.hypot(sx - x, sy - y); if (d < tol && (!best || d < best.d)) best = { d, s, i }; });
      }
      for (const m of app.state.masks) m.points.forEach((c, i) => { const [sx, sy] = this.outToScreen(c); const d = Math.hypot(sx - x, sy - y); if (d < tol && (!best || d < best.d)) best = { d, m, i }; });
      if (best?.s) { app.record(); sel.surface = best.s.id; sel.corner = best.i; sel.mask = null; this.drag = { kind: 'corner', s: best.s, i: best.i, start: p, orig: this._editCorners(best.s)[best.i].slice(), fine: e.altKey }; app.emit('selection'); return; }
      if (best?.m) { app.record(); sel.mask = best.m.id; this.drag = { kind: 'maskpt', m: best.m, i: best.i }; app.emit('selection'); return; }
      // inside a quad -> select / move whole quad
      const hit = [...app.state.surfaces].reverse().find((s) => s.visible && pointInQuad(p, app.surfaceCorners(s)));
      if (hit) { app.record(); sel.surface = hit.id; sel.corner = null; this.drag = hit.locked ? null : { kind: 'quad', s: hit, start: p, orig: this._editCorners(hit).map((c) => c.slice()) }; app.emit('selection'); return; }
      sel.corner = null; app.emit('selection');
    } else if (pane === 'camera' && this.panes.camera.content) {
      const c = this.screenToCam(x, y);
      if (sel.tool === 'camquad') {
        this.camClicks.push(c);
        if (this.camClicks.length === 4) {
          const q = app.sl.quadFromCameraClicks(this.camClicks);
          if (q) { app.record(); const s = makeQuad({ name: `Face ${app.state.surfaces.length + 1}`, dst: q }); app.state.surfaces.push(s); app.selection.surface = s.id; app.changed('all'); app.log('Quad created from camera clicks (sub-pixel via local homographies).'); }
          else app.log('Could not map those clicks — run structured light first and click on lit areas.', 'warn');
          this.camClicks = []; sel.tool = 'select'; app.emit('selection');
        }
      } else if (sel.tool === 'posecam' && app.poseHelper?.pending) {
        const p2 = app.sl.camToProjCorner(c);
        if (!p2) { app.log('No structured-light data under that click.', 'warn'); return; }
        app.record(); app.state.model.points.push({ p3: app.poseHelper.pending.p, p2, label: app.poseHelper.pending.part });
        app.poseHelper.pending = null; sel.tool = 'select'; app.emit('pose'); app.log(`Pose point added at (${p2[0].toFixed(2)}, ${p2[1].toFixed(2)}).`);
      }
    }
  }

  _editCorners(s) {
    const app = this.app;
    if (s.rig && app.selection.poseEdit === 'open' && app.selection.surface === s.id) { if (!s.rig.dst1) s.rig.dst1 = s.dst.map((c) => c.slice()); return s.rig.dst1; }
    return s.dst;
  }

  _move(e) {
    const [x, y] = this._xy(e);
    const d = this.drag; if (!d) return;
    const app = this.app;
    if (d.kind === 'pan') { this.zoom.x = d.z.x + (x - d.x); this.zoom.y = d.z.y + (y - d.y); return; }
    const p = this.screenToOut(x, y);
    if (d.kind === 'corner') {
      const k = e.altKey ? 0.1 : 1;
      const c = this._editCorners(d.s)[d.i];
      c[0] = d.orig[0] + (p[0] - d.start[0]) * k; c[1] = d.orig[1] + (p[1] - d.start[1]) * k;
      if (!e.altKey && !e.ctrlKey) { c[0] = Math.round(c[0] * 4) / 4; c[1] = Math.round(c[1] * 4) / 4; }
      app.changed('gbuffer'); app.emit('corner');
    } else if (d.kind === 'quad') {
      const dx = p[0] - d.start[0], dy = p[1] - d.start[1];
      this._editCorners(d.s).forEach((c, i) => { c[0] = d.orig[i][0] + dx; c[1] = d.orig[i][1] + dy; });
      app.changed('gbuffer'); app.emit('corner');
    } else if (d.kind === 'maskpt') { d.m.points[d.i] = p; app.changed('mask'); }
    else if (d.kind === 'cross') { app.poseHelper.crosshair = p; }
  }
  _up() { this.drag = null; }

  _wheel(e) {
    const [x, y] = this._xy(e);
    if (this.paneAt(x, y) !== 'output') return;
    e.preventDefault();
    const before = this.screenToOut(x, y);
    const f = Math.exp(-e.deltaY * 0.0015);
    this.zoom.s = Math.min(40, Math.max(1, this.zoom.s * f));
    if (this.zoom.s <= 1.001) { this.zoom.x = this.zoom.y = 0; return; }
    this.layout();
    const after = this.outToScreen(before);
    this.zoom.x += x - after[0]; this.zoom.y += y - after[1];
  }
  _dbl(e) {
    const [x, y] = this._xy(e);
    if (this.paneAt(x, y) === 'output' && this.app.selection.tool === 'mask') { this.app.selection.tool = 'select'; this.app.emit('selection'); }
    else if (this.paneAt(x, y) === 'output') { this.zoom = { s: 1, x: 0, y: 0 }; }
  }

  /** Arrow-key nudge: 1 px, Shift 10 px, Alt 0.1 px. */
  nudge(dx, dy) {
    const app = this.app, sel = app.selection;
    const s = app.state.surfaces.find((k) => k.id === sel.surface);
    if (app.selection.tool === 'posepro' && app.poseHelper?.crosshair) { app.poseHelper.crosshair[0] += dx; app.poseHelper.crosshair[1] += dy; return; }
    if (!s || s.locked) return;
    app.record();
    const corners = this._editCorners(s);
    const targets = sel.corner == null ? corners : [corners[sel.corner]];
    for (const c of targets) { c[0] += dx; c[1] += dy; }
    app.changed('gbuffer'); app.emit('corner');
  }
}

function pointInQuad([x, y], q) {
  let inside = false;
  for (let i = 0, j = 3; i < 4; j = i++) { const [xi, yi] = q[i], [xj, yj] = q[j]; if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside; }
  return inside;
}

