// FACADE — project state. Plain JSON so it saves, loads, diffs and undoes.

export const VERSION = 2;
let uid = Date.now() % 100000;
export const newId = (p = 'id') => `${p}${(uid++).toString(36)}`;

/** A quad surface: where it lands (dst, projector px) and where it is (frame, metres). */
export function makeQuad({ name, dst, frame, feather = 1, choke = 0 } = {}) {
  return {
    id: newId('s'), name: name || 'Surface', type: 'quad', visible: true, locked: false,
    dst: dst || [[560, 240], [1360, 240], [1360, 840], [560, 840]],
    frame: frame || { origin: [-0.5, 0.8, 0], u: [1, 0, 0], v: [0, -0.6, 0] },
    feather, choke,
    rig: null, // { channel: 0, keys: [{ at: 1, dst: [...] }] }
  };
}

/**
 * Three faces of a box seen from the front-right-top, sharing edges in 3D so
 * content flows around the corners. Dimensions in metres; dst guesses are
 * laid out in the middle of the projector frame for you to drag onto the box.
 */
export function makeBoxSurfaces({ w = 0.6, h = 0.4, d = 0.4, x = 0, y = 0, z = 0, W = 1920, H = 1080 } = {}) {
  const cx = W / 2, cy = H / 2;
  const s = Math.min(W, H) * 0.5 / Math.max(w, h);
  const fx = cx - (w * s) / 2 - (d * s) / 4, fy = cy - (h * s) / 2 + (d * s) / 6;
  const k = d * s * 0.45; // oblique offset for the guessed side/top
  const FTL = [fx, fy], FTR = [fx + w * s, fy], FBR = [fx + w * s, fy + h * s], FBL = [fx, fy + h * s];
  const BTR = [FTR[0] + k, FTR[1] - k * 0.6], BTL = [FTL[0] + k, FTL[1] - k * 0.6], BBR = [FBR[0] + k, FBR[1] - k * 0.6];
  const x0 = x - w / 2, y1 = y + h, zf = z + d / 2, zb = z - d / 2;
  return [
    makeQuad({ name: 'Front', dst: [FTL, FTR, FBR, FBL], frame: { origin: [x0, y1, zf], u: [w, 0, 0], v: [0, -h, 0] } }),
    makeQuad({ name: 'Right', dst: [FTR, BTR, BBR, FBR], frame: { origin: [x0 + w, y1, zf], u: [0, 0, -d], v: [0, -h, 0] } }),
    makeQuad({ name: 'Top', dst: [BTL, BTR, FTR, FTL], frame: { origin: [x0, y1, zb], u: [w, 0, 0], v: [0, 0, d] } }),
  ];
}

export function makeLayer(program, params = {}, extra = {}) {
  return { id: newId('l'), program, params, surfaces: 'all', includeModel: true, blend: 'normal', opacity: 1, enabled: true, ...extra };
}

export function makeMask(points, extra = {}) {
  return { id: newId('m'), name: 'Mask', points, feather: 4, invert: false, enabled: true, ...extra };
}

export function defaultState() {
  const W = 1920, H = 1080;
  return {
    version: VERSION,
    name: 'Untitled installation',
    output: { width: W, height: H, gamma: 2.2, master: 1, blackLift: 0 },
    mapping: { mode: 'quads', quadsWithModel: false, meshFeather: 1.5, meshChoke: 0.5 },
    surfaces: [],
    masks: [],
    layers: [],
    model: {
      source: 'cabinet', // 'cabinet' | 'box' | 'wall' | 'file'
      params: {},
      fileName: null,
      pose: null, // { K:[fx,fy,cx,cy], R:[[...]], t:[...], rms, method }
      points: [], // [{ p3:[x,y,z], p2:[u,v] }]
      throwRatio: 1.2, shift: 0.0,
    },
    radiometric: { enabled: false, strength: 1, targetGain: 0.5, percentile: 0.08 },
    channels: Array.from({ length: 8 }, (_, i) => ({ name: ['drawer', 'door', 'knob', 'fader', 'ch5', 'ch6', 'ch7', 'ch8'][i], value: 0, threshold: 0.5, smoothing: 0.15, source: 'manual' })),
    head: { source: 'fixed', eye: [0, 1.55, 2.6], trackerPose: null },
    audio: { enabled: false, gain: 1 },
    sun: { lat: 51.48, lon: 0.0, north: 0, timeMode: 'fixed', hour: 16.0, dayOfYear: 200, speed: 0.25, weather: false, wind: 3.5, cloud: 0.1 },
    camloop: { sceneAware: false, sensitivity: 0.12, closedLoop: false, loopGain: 0.35, newtonsPer1000px: 8 },
    loads: [],
    generative: { url: 'ws://localhost:8765', prompt: 'weathered driftwood, salt crust, soft morning light', strength: 0.6, enabled: false },
    sim: {
      enabled: true,
      object: 'cabinet',
      projector: { pos: [0.22, 1.18, 2.3], target: [0, 0.4, 0], throwRatio: 1.32, shift: 0.06, lumens: 1.0, black: 0.004 },
      camera: { pos: [-0.38, 1.3, 2.25], target: [0, 0.4, 0], hfov: 52, width: 1280, height: 720, exposure: 1.4, noise: 0.006 },
      ambient: 0.035,
      // hardware realism: what a real projector + USB webcam add (off = ideal optics)
      realism: { enabled: false, k1: 0.09, k2: 0.015, camGamma: 2.0, vignette: 0.35, blackLevel: 0.02, shot: 0.012, latency: 2, defocus: 1.2, focus: 2.35, bounce: 0.05 },
      props: [],
    },
    view: { mode: 'split', outlines: true, testPattern: false, affineDemo: false, showTruth: true },
  };
}

/** A friendly first-run project: the procedural cabinet in the studio, test pattern on. */
export function demoState() {
  const st = defaultState();
  st.name = 'FACADE demo — sideboard';
  st.surfaces = makeBoxSurfaces({ w: 1.2, h: 0.8, d: 0.42, y: 0, z: 0 });
  st.layers = [makeLayer('material-synth', { prompt: 'driftwood' })];
  st.view.testPattern = true;
  return st;
}

export function serialize(state) { return JSON.stringify(state, null, 2); }

export function deserialize(json) {
  const obj = typeof json === 'string' ? JSON.parse(json) : json;
  const base = defaultState();
  const merged = deepMerge(base, obj);
  merged.version = VERSION;
  return merged;
}

function deepMerge(base, over) {
  if (Array.isArray(base) || Array.isArray(over)) return over ?? base;
  if (base && typeof base === 'object' && over && typeof over === 'object') {
    const out = { ...base };
    for (const k of Object.keys(over)) out[k] = k in base ? deepMerge(base[k], over[k]) : over[k];
    return out;
  }
  return over === undefined ? base : over;
}

/** Snapshot undo for geometry edits (surfaces + masks + pose). */
export class History {
  constructor(limit = 120) { this.past = []; this.future = []; this.limit = limit; }
  snapshot(state) { return JSON.stringify({ surfaces: state.surfaces, masks: state.masks, model: { pose: state.model.pose, points: state.model.points } }); }
  push(state) {
    const s = this.snapshot(state);
    if (this.past[this.past.length - 1] === s) return;
    this.past.push(s); if (this.past.length > this.limit) this.past.shift();
    this.future.length = 0;
  }
  _apply(state, snap) { const o = JSON.parse(snap); state.surfaces = o.surfaces; state.masks = o.masks; state.model.pose = o.model.pose; state.model.points = o.model.points; }
  undo(state) { if (!this.past.length) return false; this.future.push(this.snapshot(state)); this._apply(state, this.past.pop()); return true; }
  redo(state) { if (!this.future.length) return false; this.past.push(this.snapshot(state)); this._apply(state, this.future.pop()); return true; }
}

const LS_KEY = 'facade.autosave.v2';
export function autosave(state) { try { localStorage.setItem(LS_KEY, serialize(state)); } catch { /* storage may be unavailable */ } }
export function autoload() { try { const s = localStorage.getItem(LS_KEY); return s ? deserialize(s) : null; } catch { return null; } }
export function clearAutosave() { try { localStorage.removeItem(LS_KEY); } catch { /* ignore */ } }
