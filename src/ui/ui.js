// The operator shell: header, tabs, status bar, keyboard, and the actions
// that tie panels to the app.

import * as THREE from 'three';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { PLYLoader } from 'three/addons/loaders/PLYLoader.js';
import { h, button } from './dom.js';
import { Viewport } from './viewport.js';
import { mapTab, contentTab, calibrateTab, senseTab, studioTab, projectTab, disposeGuis } from './panels.js';
import { foldQuads } from '../calib/fold.js';
import { intrinsicsFromThrow } from '../math/pose.js';
import { squareToQuad } from '../math/homography.js';
import { WebCamera } from '../io/camera.js';

const TABS = [['map', 'Map'], ['content', 'Content'], ['calibrate', 'Calibrate'], ['sense', 'Sense'], ['studio', 'Studio'], ['project', 'Project']];

export class UI {
  constructor(app, root) {
    this.app = app; this.root = root;
    this.tab = 'map';
    this.slOpts = { phase: true, period: 16, steps: 6 };
    this.foldOpts = { fold: true, width: 1.22 };
    this.viewport = new Viewport(app, root.querySelector('#stage'));
    this.panel = root.querySelector('#panel');
    this.tabs = root.querySelector('#tabs');
    this.status = root.querySelector('#status-msg');
    this._buildHeader();
    this._buildTabs();
    this._bindKeys();
    for (const evt of ['selection', 'layers', 'pose', 'reset', 'camera']) app.on(evt, () => this.render());
    app.on('corner', () => this._refreshCornerFields());
    app.on('log', ({ msg, level }) => this._status(msg, level));
    this.render();
    this.root.querySelector('#stage').addEventListener('pointermove', (e) => {
      const r = e.currentTarget.getBoundingClientRect();
      app.head.mouse = [((e.clientX - r.left) / r.width) * 2 - 1, ((e.clientY - r.top) / r.height) * 2 - 1];
    });
  }

  _buildHeader() {
    const app = this.app, hd = this.root.querySelector('#top');
    const views = [['split', 'Split'], ['output', 'Output'], ['studio', 'Studio'], ['camera', 'Camera']];
    this.viewSeg = h('div', { class: 'seg' }, views.map(([k, l]) => h('button', { dataset: { v: k }, class: app.state.view.mode === k ? 'on' : '', onclick: () => this.setView(k) }, l)));
    hd.append(
      h('div', { class: 'brand' }, h('span', { class: 'logo' }, 'FACADE'), h('span', { class: 'tag' }, 'projection mapping rig')),
      this.viewSeg,
      h('div', { class: 'spacer' }),
      this.chips = h('div', { class: 'chips top' }),
      button('▶ Tour', () => this.tour?.run(), { kind: 'ghost', title: 'Calibrate the studio automatically and show what the rig can do' }),
      button('Test pattern', () => { app.state.view.testPattern = !app.state.view.testPattern; this.render(); }, { kind: 'ghost', title: 'T' }),
      button('Projector ⧉', () => app.projector.launch(), { kind: 'primary', title: 'Open the output in its own window (P)' }),
    );
  }
  setView(k) { this.app.state.view.mode = k; this.viewSeg.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.v === k)); }

  _buildTabs() {
    this.tabs.replaceChildren(...TABS.map(([k, l]) => h('button', { class: this.tab === k ? 'on' : '', onclick: () => { this.tab = k; this._buildTabs(); this.render(); } }, l)));
  }

  render() {
    const app = this.app;
    const scroll = this.panel.scrollTop;
    disposeGuis();
    const fn = { map: mapTab, content: contentTab, calibrate: calibrateTab, sense: senseTab, studio: studioTab, project: projectTab }[this.tab];
    this.panel.replaceChildren(...fn(app, this).filter(Boolean));
    this.panel.scrollTop = scroll;
    this._chips();
  }

  _chips() {
    const app = this.app, C = app.common, st = app.state;
    const chip = (on, label, title) => h('span', { class: `chip ${on ? 'on' : ''}`, title }, label);
    this.chips.replaceChildren(
      chip(true, st.mapping.mode === 'model' ? '3D pose' : `${st.surfaces.length} quads`, 'Mapping mode'),
      chip(!!app.sl.result, 'SL', 'Structured light decoded'),
      chip(C.uHasK.value > 0.5, st.radiometric.enabled ? 'K·comp' : 'K', 'Radiometric capture / compensation'),
      chip(st.camloop.sceneAware, 'aware', 'Scene awareness'),
      chip(app.projector.open, 'projector', 'Projector window open'),
    );
  }

  _refreshCornerFields() {
    if (this.tab !== 'map') return;
    clearTimeout(this._cornerT);
    this._cornerT = setTimeout(() => this.render(), 120);
  }

  _status(msg, level) {
    this.status.textContent = msg;
    this.status.className = level === 'warn' ? 'warn' : '';
  }

  /** Called every frame: cheap live readouts that don't need a panel rebuild. */
  tick() {
    const app = this.app;
    this.viewport.draw();
    if (app.clock.frame % 15 === 0) {
      const fps = this.root.querySelector('#status-fps');
      if (fps) fps.textContent = `${app.clock.fps.toFixed(0)} fps · t ${app.clock.time.toFixed(1)} s`;
      const meters = this.root.querySelectorAll('#meters .meter i');
      meters.forEach((m, i) => { m.style.width = `${(app.common.uAudio.value.getComponent(i) * 100).toFixed(0)}%`; });
      const hs = this.root.querySelector('#head-status'); if (hs) hs.textContent = `Status: ${app.head.status} · eye (${app.common.uEye.value.toArray().map((v) => v.toFixed(2)).join(', ')})`;
      const ss = this.root.querySelector('#sun-status'); if (ss && app.sun.info) ss.textContent = `Sun: elevation ${app.sun.info.elevation.toFixed(1)}°, azimuth ${app.sun.info.azimuth.toFixed(1)}°`;
      const bs = this.root.querySelector('#blob-status'); if (bs) bs.textContent = app.state.camloop.sceneAware ? `${app.camloop.blobs.length} object(s) on the surface${app.loadsActive?.length ? ` · loads: ${app.loadsActive.map((l) => `${l.N.toFixed(1)} N`).join(', ')}` : ''}` : '';
      if (app.clock.frame % 60 === 0) this._chips();
    }
  }

  // ------------------------------------------------------------ actions
  async listCameras() { return WebCamera.list(); }

  async runStructuredLight() {
    const app = this.app;
    try {
      this.render();
      const prevView = app.state.view.testPattern;
      const res = await app.sl.capture({ ...this.slOpts, onProgress: () => { const b = this.panel.querySelector('.progress .bar'); if (b) b.style.width = `${(app.sl.progress * 100).toFixed(0)}%`; } });
      app.state.view.testPattern = prevView;
      app.log(`Structured light: ${res.plan.frames.length} frames in ${(res.ms / 1000).toFixed(1)} s, ${res.validCount.toLocaleString()} camera pixels decoded.`);
    } catch (e) { app.log(`Structured light failed: ${e.message}`, 'warn'); console.error(e); }
    this.render();
  }

  detectPlanes() {
    const app = this.app;
    try {
      const { planes, rejected } = app.sl.detectPlanes({ maxPlanes: 6 });
      app.sl.lastPlanes = [...planes, ...rejected];
      if (!planes.length) { app.log('No faces found. Is the object lit and in view?', 'warn'); return; }
      app.applyDetectedPlanes(planes, { fold: this.foldOpts.fold, referenceWidth: this.foldOpts.width });
      this.planeReport = h('div', { class: 'stats' }, `${planes.length} face(s) mapped${rejected.length ? `, ${rejected.length} background plane(s) ignored (wall / floor touching the frame edge)` : ''}.`);
      app.log(`Detected ${planes.length} faces; corners fitted in the camera image and mapped through each face's homography.`);
      app.state.view.testPattern = true;
    } catch (e) { app.log(`Detection failed: ${e.message}`, 'warn'); console.error(e); }
    this.render();
  }

  async runRadiometric() {
    const app = this.app;
    try {
      app._radBusy = true;
      const s = await app.radiometric.capture();
      app.state.radiometric.enabled = true;
      app.log(`Radiometric: surface gain varies ${(s.p95 / s.p05).toFixed(2)}× (p5→p95). Compensation enabled.`);
    } catch (e) { app.log(e.message, 'warn'); }
    app._radBusy = false;
    this.render();
  }

  foldSurfaces() {
    const app = this.app, st = app.state;
    if (!st.surfaces.length) return;
    app.record();
    const K = intrinsicsFromThrow({ width: st.output.width, height: st.output.height, throwRatio: st.model.throwRatio, shift: st.model.shift });
    const frames = foldQuads(st.surfaces.map((s) => s.dst.map((p) => p.slice())), K, { referenceWidth: this.foldOpts.width, width: st.output.width });
    st.surfaces.forEach((s, i) => { s.frame = { origin: frames[i].origin, u: frames[i].u, v: frames[i].v }; });
    app.changed('all');
    app.log('Folded: 3D frames inferred from the quads (shared corners → shared edges).');
    this.render();
  }

  addCrosshairPoint() {
    const app = this.app, ph = app.poseHelper;
    if (!ph?.pending || !ph.crosshair) return;
    app.record();
    app.state.model.points.push({ p3: ph.pending.p, p2: ph.crosshair.slice(), label: ph.pending.part });
    app.poseHelper = null; app.selection.tool = 'select';
    app.emit('pose');
  }

  async loadModelFile(file) {
    if (!file) return;
    const app = this.app, url = URL.createObjectURL(file), ext = file.name.split('.').pop().toLowerCase();
    try {
      let obj;
      if (ext === 'obj') obj = await new OBJLoader().loadAsync(url);
      else if (ext === 'ply') { const g = await new PLYLoader().loadAsync(url); g.computeVertexNormals(); obj = new THREE.Mesh(g); }
      else obj = (await new GLTFLoader().loadAsync(url)).scene;
      app.loadModel(obj, file.name);
      app.log(`Loaded model ${file.name} (${app.model.parts.length} parts). Units must be metres; +Y up.`);
    } catch (e) { app.log(`Model load failed: ${e.message}`, 'warn'); }
    URL.revokeObjectURL(url);
    this.render();
  }

  loadMedia(file) {
    if (!file) return;
    const app = this.app, url = URL.createObjectURL(file);
    let tex;
    if (file.type.startsWith('video')) {
      const v = document.createElement('video'); v.src = url; v.loop = true; v.muted = true; v.playsInline = true; v.play();
      tex = new THREE.VideoTexture(v);
    } else { tex = new THREE.TextureLoader().load(url); }
    tex.colorSpace = THREE.NoColorSpace;
    app.common.tCanvas.value = tex; app.common.uHasCanvas.value = 1;
    if (!app.state.layers.some((l) => l.program === 'media')) app.addLayer('media');
    app.log(`Media: ${file.name}`);
  }

  cameraAsMedia() {
    const tex = this.app.camera.texture();
    if (!tex) return;
    this.app.common.tCanvas.value = tex; this.app.common.uHasCanvas.value = 1;
    if (!this.app.state.layers.some((l) => l.program === 'media')) this.app.addLayer('media');
  }

  exportHomographies() {
    const st = this.app.state;
    const out = { projector: { width: st.output.width, height: st.output.height }, convention: 'H maps unit-square surface coords (s,t), t down, to projector pixels (pixel centres at +0.5)', surfaces: st.surfaces.map((s) => ({ name: s.name, corners: s.dst, H: squareToQuad(s.dst) })), pose: st.model.pose };
    const blob = new Blob([JSON.stringify(out, null, 2)], { type: 'application/json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'facade-homographies.json'; a.click();
  }

  // ------------------------------------------------------------ keys
  _bindKeys() {
    const app = this.app;
    window.addEventListener('keydown', (e) => {
      const tag = (e.target.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      const sel = app.selection, k = e.key;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && k.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? app.redo() : app.undo(); return; }
      if (mod && k.toLowerCase() === 'y') { e.preventDefault(); app.redo(); return; }
      if (mod && k.toLowerCase() === 's') { e.preventDefault(); app.save(); return; }
      if (k.startsWith('Arrow')) {
        e.preventDefault();
        const step = e.shiftKey ? 10 : e.altKey ? 0.1 : 1;
        const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[k];
        this.viewport.nudge(...d); return;
      }
      if (e.shiftKey && /^Digit[1-8]$/.test(e.code)) { app.channels.keys.add(+e.code.slice(5) - 1); app.state.channels[+e.code.slice(5) - 1].source = 'key'; return; }
      if (/^[1-4]$/.test(k)) { sel.corner = +k - 1; app.emit('selection'); return; }
      if (k === 'Tab') { e.preventDefault(); const list = app.state.surfaces; if (!list.length) return; const i = list.findIndex((s) => s.id === sel.surface); sel.surface = list[(i + (e.shiftKey ? list.length - 1 : 1)) % list.length].id; sel.corner = null; app.emit('selection'); return; }
      if (k === 'Escape') { sel.tool = 'select'; sel.corner = null; app.poseHelper = null; this.viewport.camClicks = []; app.emit('selection'); return; }
      if (k === 'Enter' && sel.tool === 'posepro') { this.addCrosshairPoint(); return; }
      if (k === 'Enter' && sel.tool === 'mask') { sel.tool = 'select'; app.emit('selection'); return; }
      if (k === 'Delete' && sel.tool === 'mask') { const m = app.state.masks.find((q) => q.id === sel.mask); if (m) { m.points.pop(); app.changed('mask'); } return; }
      const lk = k.toLowerCase();
      if (lk === 't') { app.state.view.testPattern = !app.state.view.testPattern; this.render(); }
      else if (lk === 'o') app.state.view.outlines = !app.state.view.outlines;
      else if (lk === 'p') app.projector.launch();
      else if (lk === 'h') document.body.classList.toggle('chromeless');
      else if (lk === 'v') { const order = ['split', 'output', 'studio', 'camera']; this.setView(order[(order.indexOf(app.state.view.mode) + 1) % 4]); }
      else if (k === ' ') { e.preventDefault(); app.clock.paused = !app.clock.paused; }
    });
    window.addEventListener('keyup', (e) => { if (/^Digit[1-8]$/.test(e.code)) app.channels.keys.delete(+e.code.slice(5) - 1); });
  }
}
