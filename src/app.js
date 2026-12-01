// FACADE — application core: owns the state, the renderers, the pipelines, the
// studio, the calibration routines and the inputs, and runs the frame loop.

import * as THREE from 'three';
import { Pipeline, createCommonUniforms } from './gl/pipeline.js';
import { makeGlyphAtlas } from './content/atlas.js';
import { createRegistry } from './content/index.js';
import { Studio } from './sim/studio.js';
import { buildModel, modelFromObject } from './sim/models.js';
import { StructuredLight } from './calib/structured.js';
import { foldQuads } from './calib/fold.js';
import { Radiometric, CameraLoop } from './calib/radiometric.js';
import { SimCamera, WebCamera } from './io/camera.js';
import { AudioInput, HeadTracker, Channels, SunSky } from './io/inputs.js';
import { GenerativeBridge, ProjectorWindow } from './io/bridge.js';
import { calibrateProjector, calibrateProjectorRobust, glProjection, glView, cameraCenter, intrinsicsFromThrow, projectPoint, describeIntrinsics, reprojectionErrors } from './math/pose.js';

const reprojectionErrorsFor = (sol, pts) => reprojectionErrors(sol.K, sol.R, sol.t, pts.map((p) => p.p3), pts.map((p) => p.p2));
import { WOODS } from './math/beam.js';
import { History, autosave, autoload, demoState, defaultState, serialize, deserialize, makeQuad, makeBoxSurfaces, makeLayer } from './state.js';

export class App {
  constructor({ canvas, fresh = false } = {}) {
    const saved = fresh ? null : autoload();
    this.firstRun = !saved;
    this.state = saved || demoState();
    this.history = new History();
    this.programs = createRegistry();
    this.common = createCommonUniforms();
    this.clock = { time: 0, dt: 0, last: performance.now(), frame: 0, paused: false, fps: 60 };
    this.selection = { surface: this.state.surfaces[0]?.id ?? null, corner: null, mask: null, layer: this.state.layers[0]?.id ?? null, tool: 'select', poseEdit: 'closed' };
    this.listeners = new Map();
    this.logs = [];

    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance', preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    this.renderer.autoClear = false;
    this.common.tDigits.value = makeGlyphAtlas();
    const parts = new THREE.DataTexture(new Float32Array(64 * 4), 64, 1, THREE.RGBAFormat, THREE.FloatType); parts.needsUpdate = true;
    this.common.tParts.value = parts;
    this.common.tBeams = { value: new THREE.DataTexture(new Float32Array(256 * 4), 256, 1, THREE.RGBAFormat, THREE.FloatType) };
    this.common.tBeams.value.needsUpdate = true;

    this.mainPipeline = new Pipeline(this.renderer, this, { label: 'main' });
    this.studio = new Studio(this);
    this.sl = new StructuredLight(this);
    this.radiometric = new Radiometric(this);
    this.camloop = new CameraLoop(this);
    this.camera = new SimCamera(this);
    this.audio = new AudioInput(this);
    this.head = new HeadTracker(this);
    this.channels = new Channels(this);
    this.sun = new SunSky(this);
    this.bridge = new GenerativeBridge(this);
    this.projector = new ProjectorWindow(this);
    this.rigs = { surfaceCorners: (s) => this.surfaceCorners(s) };
    this.loadModel();
    this.updateSceneTextures();
    this.applyPose();
    this._dirtySave = false;
    this._frameWaiters = [];
  }

  // -------------------------------------------------------------- events
  on(evt, fn) { if (!this.listeners.has(evt)) this.listeners.set(evt, new Set()); this.listeners.get(evt).add(fn); return () => this.listeners.get(evt).delete(fn); }
  emit(evt, data) { this.listeners.get(evt)?.forEach((fn) => fn(data)); }
  log(msg, level = 'info') { this.logs.push({ t: new Date(), msg, level }); if (this.logs.length > 200) this.logs.shift(); this.emit('log', { msg, level }); if (level === 'warn') console.warn(msg); }

  /** Something about the geometry changed: rebuild G-buffers, panels, save. */
  changed(what = 'gbuffer', { record = false } = {}) {
    if (record) this.history.push(this.state);
    this.mainPipeline.invalidate(what);
    this.projector.invalidate(what);
    if (what === 'gbuffer' || what === 'all') this.updateSceneTextures();
    this._dirtySave = true;
    this.emit('changed', what);
  }
  record() { this.history.push(this.state); }
  undo() { if (this.history.undo(this.state)) { this.changed('all'); this.applyPose(); this.emit('selection'); } }
  redo() { if (this.history.redo(this.state)) { this.changed('all'); this.applyPose(); this.emit('selection'); } }

  // -------------------------------------------------------------- model
  loadModel(object = null, name = null) {
    const m = this.state.model;
    this.model?.dispose();
    if (object) { this.model = modelFromObject(object, name); m.source = 'file'; m.fileName = name; }
    else if (m.source === 'file' && this._fileObject) this.model = modelFromObject(this._fileObject, m.fileName);
    else { if (m.source === 'file') m.source = this.state.sim.object; this.model = buildModel(m.source, this.state.sim.objectParams || {}); }
    if (object) this._fileObject = object;
    this.model.setChannels(this.channelValues());
    this.changed('gbuffer');
  }

  channelValues() { return this.channels ? this.channels.values() : this.state.channels.map((c) => c.value); }

  surfaceCorners(s) {
    if (!s.rig || !s.rig.dst1) return s.dst;
    const v = this.selection.poseEdit === 'open' && this.selection.surface === s.id ? 1 : this.channelValues()[s.rig.channel] ?? 0;
    return s.dst.map((p, i) => [p[0] + (s.rig.dst1[i][0] - p[0]) * v, p[1] + (s.rig.dst1[i][1] - p[1]) * v]);
  }

  updateSceneTextures() {
    const quads = this.state.surfaces;
    const modelPanels = this.model?.panels || [];
    const n = quads.length + modelPanels.length;
    const data = new Float32Array(Math.max(1, n) * 3 * 4);
    quads.forEach((s, i) => { data.set(s.frame.origin, i * 12); data.set(s.frame.u, i * 12 + 4); data.set(s.frame.v, i * 12 + 8); });
    modelPanels.forEach((p, k) => { const i = quads.length + k; data.set(p.frame.origin, i * 12); data.set(p.frame.u, i * 12 + 4); data.set(p.frame.v, i * 12 + 8); });
    const old = this.common.tPanels.value;
    const tex = new THREE.DataTexture(data, Math.max(1, n) * 3, 1, THREE.RGBAFormat, THREE.FloatType); tex.needsUpdate = true;
    this.common.tPanels.value = tex; old?.dispose?.();
    this.common.uPanelCount.value = n;
    if (this.model) {
      const pd = this.model.partTexture();
      for (let i = 0; i < 64; i++) if (pd[i * 4 + 3] > 0) pd[i * 4 + 3] += quads.length; // panel index offset past the quads
      this.common.tParts.value.image.data.set(pd); this.common.tParts.value.needsUpdate = true;
      this.common.tBeams.value.image.data.set(this.model.beamTexture(WOODS)); this.common.tBeams.value.needsUpdate = true;
    }
  }

  // -------------------------------------------------------------- pose
  applyPose() {
    const pose = this.state.model.pose, C = this.common;
    if (!pose) { C.uHasProj.value = 0; return; }
    const { width, height } = this.state.output;
    const P = new THREE.Matrix4().set(...glProjection(pose.K, width, height, 0.02, 60));
    const V = new THREE.Matrix4().set(...glView(pose.R, pose.t));
    C.uProjVP.value.multiplyMatrices(P, V);
    C.uProjPos.value.set(...cameraCenter(pose.R, pose.t));
    C.uHasProj.value = 1;
  }

  /**
   * Solve the projector from the correspondences, robustly: a mis-click (a
   * corner clicked on the wrong side of an edge) would otherwise drag the
   * whole solution. Points whose error is far above the rest are dropped one
   * at a time and the pose re-solved.
   */
  solvePose({ fixPrincipal = false, robust = true } = {}) {
    const pts = this.state.model.points;
    if (pts.length < 4) throw new Error('Need at least 4 points (6+ non-coplanar to solve the lens too).');
    const { width, height } = this.state.output;
    const guessK = intrinsicsFromThrow({ width, height, throwRatio: this.state.model.throwRatio, shift: this.state.model.shift });
    const opts = { width, height, guessK, fixPrincipal };
    const sol = robust && pts.length >= 8 ? calibrateProjectorRobust(pts.map((p) => p.p3), pts.map((p) => p.p2), opts) : { ...calibrateProjector(pts.map((p) => p.p3), pts.map((p) => p.p2), opts), outliers: [] };
    const dropped = sol.outliers;
    const use = pts.map((_, i) => i).filter((i) => !dropped.includes(i));
    // report errors for every point (including the dropped ones) under the final pose
    const allErr = reprojectionErrorsFor(sol, pts);
    this.record();
    this.state.model.pose = { K: sol.K, R: sol.R, t: sol.t, rms: sol.rms, method: sol.method, errors: allErr, dropped };
    this.state.mapping.mode = 'model';
    this.applyPose();
    this.changed('gbuffer');
    const d = describeIntrinsics(sol.K, width, height);
    this.log(`Pose solved (${sol.method}): RMS ${sol.rms.toFixed(3)} px over ${use.length} points${dropped.length ? ` (${dropped.length} inconsistent click${dropped.length > 1 ? 's' : ''} ignored: #${dropped.map((i) => i + 1).join(', #')})` : ''} · throw ${d.throwRatio.toFixed(3)} · shift ${(d.shiftY * 100).toFixed(1)}%`);
    return { ...sol, dropped };
  }

  /** Simulate a careful human clicking landmarks in the camera image (sim only). */
  simulatePoseClicks(n = 10, { human = false } = {}) {
    if (!this.camera.isSim) throw new Error('Simulation only.');
    if (!this.sl.result) throw new Error('Run structured light first.');
    const C = this.studio.cameraTruth(), P = this.studio.projectorTruth();
    const lms = this.model.landmarks();
    const obj = this.studio.object, ray = new THREE.Raycaster();
    const camC = cameraCenter(C.R, C.t), projC = cameraCenter(P.R, P.t);
    // a person only clicks corners they can see, that the projector also lights
    const visibleFrom = (eye, p) => {
      const o = new THREE.Vector3(...eye), d = new THREE.Vector3(...p).sub(o); const dist = d.length();
      ray.set(o, d.normalize()); ray.far = dist + 0.01;
      const hit = ray.intersectObjects([obj.group, this.studio.props], true)[0];
      return !hit || hit.distance > dist - 0.004;
    };
    const partCentre = (name) => { const part = obj.parts.find((q) => q.name === name); return part ? part.mesh.getWorldPosition(new THREE.Vector3()).toArray() : null; };
    const cand = lms.map((l) => ({ l, c: this.studio.cameraProject(l.p), p: projectPoint(P.K, P.R, P.t, l.p) }))
      .filter(({ c, p }) => c[2] > 0 && c[0] > 12 && c[1] > 12 && c[0] < C.width - 12 && c[1] < C.height - 12 && p[0] > 12 && p[1] > 12 && p[0] < P.width - 12 && p[1] < P.height - 12)
      .filter(({ l }) => visibleFrom(camC, l.p) && visibleFrom(projC, l.p));
    // spread the picks: farthest-point sampling in projector space
    const out = [];
    const pool = cand.slice();
    while (out.length < n && pool.length) {
      let bi = 0, bd = -1;
      pool.forEach((c, i) => { const d = out.length ? Math.min(...out.map((o) => Math.hypot(o.p2[0] - c.p[0], o.p2[1] - c.p[1]))) : Math.hypot(c.p[0] - P.width / 2, c.p[1] - P.height / 2); if (d > bd) { bd = d; bi = i; } });
      const v = pool.splice(bi, 1)[0];
      // the click lands on the corner; the face is identified from a point 6 px inside the part
      const pc = partCentre(v.l.part);
      const cc = pc ? this.studio.cameraProject(pc) : v.c;
      const dir = [cc[0] - v.c[0], cc[1] - v.c[1]], L = Math.hypot(...dir) || 1;
      const seed = [v.c[0] + (dir[0] / L) * 6, v.c[1] + (dir[1] / L) * 6];
      // human = only the click location is known (no idea which face is which)
      const p2 = human ? this.sl.camToProjCorner([v.c[0], v.c[1]]) : this.sl.camToProjOnFace([v.c[0], v.c[1]], seed);
      if (p2) out.push({ p3: v.l.p, p2, label: v.l.part });
    }
    this.record();
    this.state.model.points = out;
    this.log(`Simulated ${out.length} camera clicks on model corners.`);
    return out;
  }

  /** Ground-truth comparison (studio only): how far is the mapping from reality? */
  truthReport() {
    if (!this.camera.isSim) return null;
    const P = this.studio.projectorTruth();
    const rep = {};
    const pose = this.state.model.pose;
    if (pose) {
      const lms = this.model.landmarks();
      const errs = lms.map((l) => { const a = projectPoint(P.K, P.R, P.t, l.p), b = projectPoint(pose.K, pose.R, pose.t, l.p); return Math.hypot(a[0] - b[0], a[1] - b[1]); });
      rep.poseRms = Math.sqrt(errs.reduce((s, e) => s + e * e, 0) / errs.length);
      rep.poseMax = Math.max(...errs);
      const C1 = cameraCenter(pose.R, pose.t), C0 = cameraCenter(P.R, P.t);
      rep.centreErrMm = Math.hypot(C1[0] - C0[0], C1[1] - C0[1], C1[2] - C0[2]) * 1000;
      rep.focalErrPct = ((pose.K[0] - P.K[0]) / P.K[0]) * 100;
    }
    // quads: compare each corner against the nearest true projected model corner
    const lmsP = this.studio.object.landmarks().map((l) => projectPoint(P.K, P.R, P.t, l.p)).filter((p) => p[2] > 0);
    const qerr = [];
    for (const s of this.state.surfaces) for (const c of s.dst) {
      let best = Infinity; for (const p of lmsP) best = Math.min(best, Math.hypot(p[0] - c[0], p[1] - c[1]));
      if (best < 25) qerr.push(best);
    }
    if (qerr.length) { rep.quadRms = Math.sqrt(qerr.reduce((s, e) => s + e * e, 0) / qerr.length); rep.quadCorners = qerr.length; }
    return rep;
  }

  // -------------------------------------------------------------- calibration helpers
  showPattern(frame) { this.mainPipeline.pattern = frame; }
  renderSimSync() { this.mainPipeline.render(); this.studio.update(this.renderer, this.mainPipeline.output.texture); }
  waitFrames(n = 1) { return new Promise((res) => this._frameWaiters.push({ n, res })); }

  async useWebcam(deviceId) {
    const cam = new WebCamera(this);
    await cam.start({ deviceId });
    this.camera.stop?.();
    this.camera = cam;
    this.log(`Camera: ${cam.label}`);
    this.emit('camera');
  }
  useSimCamera() { this.camera.stop?.(); this.camera = new SimCamera(this); this.emit('camera'); }

  applyDetectedPlanes(planes, { fold = true, referenceWidth = 1.2, replace = true } = {}) {
    this.record();
    const { width, height } = this.state.output;
    const quads = planes.map((p) => p.proj);
    const K = intrinsicsFromThrow({ width, height, throwRatio: this.state.model.throwRatio, shift: this.state.model.shift });
    const frames = fold ? foldQuads(quads.map((q) => q.map((p) => p.slice())), K, { referenceWidth, width }) : null;
    if (frames?.[0]?.focalEstimated) this.log(`Fold: focal length estimated from the rectangles: ${frames[0].focal.toFixed(0)} px (throw ≈ ${(frames[0].focal / width).toFixed(2)}).`);
    const surfs = quads.map((q, i) => makeQuad({ name: `Face ${i + 1}`, dst: q.map((p) => [p[0], p[1]]), frame: frames ? { origin: frames[i].origin, u: frames[i].u, v: frames[i].v } : undefined }));
    if (replace) this.state.surfaces = surfs; else this.state.surfaces.push(...surfs);
    this.selection.surface = surfs[0]?.id ?? null;
    this.changed('all');
    this.emit('selection');
    return surfs;
  }

  // -------------------------------------------------------------- persistence
  save() {
    const blob = new Blob([serialize(this.state)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${(this.state.name || 'facade').replace(/[^\w-]+/g, '_')}.facade.json`;
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    this.log('Saved calibration + project JSON.');
  }
  load(json) {
    this.state = deserialize(json);
    this.selection.surface = this.state.surfaces[0]?.id ?? null; this.selection.layer = this.state.layers[0]?.id ?? null;
    this.studio.rebuildObject(); this.loadModel(); this.applyPose();
    this.changed('all'); this.emit('reset');
    this.log(`Loaded "${this.state.name}".`);
  }
  reset(kind = 'demo') { this.load(kind === 'empty' ? defaultState() : demoState()); }

  addQuad() { this.record(); const s = makeQuad({ name: `Surface ${this.state.surfaces.length + 1}` }); this.state.surfaces.push(s); this.selection.surface = s.id; this.changed('all'); this.emit('selection'); }
  addBox() { this.record(); const b = makeBoxSurfaces({ W: this.state.output.width, H: this.state.output.height }); this.state.surfaces.push(...b); this.selection.surface = b[0].id; this.changed('all'); this.emit('selection'); }
  addLayer(program) { const l = makeLayer(program, this.programs.defaults(program)); this.state.layers.push(l); this.selection.layer = l.id; this.state.view.testPattern = false; this._dirtySave = true; this.emit('layers'); return l; }

  // -------------------------------------------------------------- loop
  tick(now = performance.now()) {
    const c = this.clock;
    c.dt = Math.min(0.1, (now - c.last) / 1000); c.last = now;
    if (!c.paused) c.time += c.dt;
    c.frame++; c.fps = c.fps * 0.95 + (1 / Math.max(1e-3, c.dt)) * 0.05;
    const C = this.common;
    C.uTime.value = c.time; C.uFrame.value = c.frame;
    if (this.channels.update(now / 1000, c.dt) && (this.model?.rigged.length || this.state.surfaces.some((s) => s.rig))) {
      this.model.setChannels(this.channelValues());
      this.mainPipeline.invalidate('gbuffer'); this.projector.invalidate('gbuffer');
    }
    this.audio.update();
    this.head.update(now / 1000);
    this.sun.update(c.dt);
    this._updateLoads();
    // render: the main pipeline (operator preview + studio projector), then the projector window
    this.mainPipeline.render();
    if (!this.sl.busy && !this._radBusy) this.camloop.record();
    if (this.state.sim.enabled) this.studio.update(this.renderer, this.mainPipeline.output.texture);
    this.projector.render();
    if (!this.sl.busy && !this._radBusy) this.camloop.step().catch((e) => this.log(`Camera loop: ${e.message}`, 'warn'));
    this.bridge.update().catch(() => {});
    for (const w of this._frameWaiters.splice(0)) { if (--w.n <= 0) w.res(); else this._frameWaiters.push(w); }
    if (this._dirtySave && c.frame % 120 === 0) { autosave(this.state); this._dirtySave = false; }
  }

  _updateLoads() {
    const C = this.common, loads = [];
    for (const l of this.state.loads || []) loads.push(l);
    if (this.state.camloop.sceneAware && this.camloop.blobs.length && this.clock.frame % 15 === 0) {
      this._blobLoads = this.camloop.blobs.map((b) => {
        const s = this.mainPipeline.readSurface(b.x, b.y);
        return s ? { pos: s.pos, N: (b.area / 1000) * (this.state.camloop.newtonsPer1000px ?? 8) } : null;
      }).filter(Boolean);
    }
    for (const l of this._blobLoads || []) loads.push(l);
    loads.slice(0, 8).forEach((l, i) => C.uLoads.value[i].set(l.pos[0], l.pos[1], l.pos[2], l.N));
    C.uLoadCount.value = Math.min(8, loads.length);
    this.loadsActive = loads;
  }
}
