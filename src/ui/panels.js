// Side-panel tabs. Each tab is a function that (re)builds its DOM from state.

import GUI from 'lil-gui';
import { h, button, field, num, slider, select, toggle, section, fmt } from './dom.js';
import { squareToQuad, jacobianDet, describeH } from '../math/homography.js';
import { describeIntrinsics, cameraCenter } from '../math/pose.js';
import { parsePrompt } from '../content/materials.js';
import { makeMask } from '../state.js';

const guis = new Set();
function gui(container, title) { const g = new GUI({ container, title, autoPlace: false }); guis.add(g); return g; }
export function disposeGuis() { guis.forEach((g) => g.destroy()); guis.clear(); }

// ====================================================================== MAP
export function mapTab(app, ui) {
  const st = app.state, sel = app.selection;
  const s = st.surfaces.find((k) => k.id === sel.surface);
  const list = h('div', { class: 'list' }, st.surfaces.map((q) => h('div', { class: `row ${q.id === sel.surface ? 'on' : ''}`, onclick: () => { sel.surface = q.id; sel.corner = null; app.emit('selection'); } },
    h('span', { class: 'swatch', style: { background: `hsl(${(st.surfaces.indexOf(q) * 0.137 + 0.58) % 1 * 360} 60% 60%)` } }),
    h('span', { class: 'grow' }, q.name, q.rig ? h('em', {}, ' · rigged') : null),
    h('button', { class: 'icon', title: q.visible ? 'Hide' : 'Show', onclick: (e) => { e.stopPropagation(); q.visible = !q.visible; app.changed('gbuffer'); app.emit('selection'); } }, q.visible ? '◉' : '○'),
    h('button', { class: 'icon', title: q.locked ? 'Unlock' : 'Lock', onclick: (e) => { e.stopPropagation(); q.locked = !q.locked; app.emit('selection'); } }, q.locked ? '🔒' : '·'),
    h('button', { class: 'icon danger', title: 'Delete', onclick: (e) => { e.stopPropagation(); app.record(); st.surfaces.splice(st.surfaces.indexOf(q), 1); if (sel.surface === q.id) sel.surface = st.surfaces[0]?.id ?? null; app.changed('all'); app.emit('selection'); } }, '×'),
  )));
  const modeSeg = h('div', { class: 'seg' }, [['quads', 'Quads (homography)'], ['model', '3D model (pose)']].map(([k, l]) => h('button', { class: st.mapping.mode === k ? 'on' : '', onclick: () => { if (k === 'model' && !st.model.pose) { app.log('Solve a projector pose first (Calibrate → Projector pose).', 'warn'); } st.mapping.mode = k; app.changed('gbuffer'); app.emit('selection'); } }, l)));
  const out = [
    section('Mapping', modeSeg,
      st.mapping.mode === 'model' ? h('div', { class: 'row-inline' }, toggle(st.mapping.quadsWithModel, (v) => { st.mapping.quadsWithModel = v; app.changed('gbuffer'); }, 'also draw quads'), field('Edge feather px', num(st.mapping.meshFeather, (v) => { st.mapping.meshFeather = v; app.changed('gbuffer'); }, { step: 0.5, min: 0 })), field('Choke px', num(st.mapping.meshChoke, (v) => { st.mapping.meshChoke = v; app.changed('gbuffer'); }, { step: 0.5, min: 0 }))) : null,
      h('div', { class: 'row-inline' },
        toggle(st.view.testPattern, (v) => { st.view.testPattern = v; app.emit('selection'); }, 'Test pattern (T)'),
        toggle(st.view.outlines, (v) => { st.view.outlines = v; }, 'Outlines (O)')),
    ),
    section('Surfaces', list, h('div', { class: 'btns' },
      button('+ Quad', () => app.addQuad()), button('+ Box (3 faces)', () => app.addBox()),
      button('Fold → 3D', () => ui.foldSurfaces(), { title: 'Infer 3D frames from the quads (projector as a camera), so world-space content flows across corners' }))),
  ];
  if (s) out.push(surfaceCard(app, s));
  out.push(maskCard(app));
  if (s) out.push(mathCard(app, s));
  return out;
}

function surfaceCard(app, s) {
  const sel = app.selection;
  const corners = (s.rig && sel.poseEdit === 'open' ? s.rig.dst1 || s.dst : s.dst);
  const names = ['TL', 'TR', 'BR', 'BL'];
  const table = h('div', { class: 'corners' }, corners.map((c, i) => h('div', { class: `corner ${sel.corner === i ? 'on' : ''}`, onclick: () => { sel.corner = i; app.emit('corner'); } },
    h('b', {}, `${i + 1} ${names[i]}`),
    num(c[0], (v) => { app.record(); c[0] = v; app.changed('gbuffer'); }, { step: 0.1, width: '74px' }),
    num(c[1], (v) => { app.record(); c[1] = v; app.changed('gbuffer'); }, { step: 0.1, width: '74px' }))));
  const f = s.frame;
  const len = (v) => Math.hypot(...v);
  const rigRow = h('div', { class: 'row-inline' },
    s.rig ? [
      field('Channel', select(app.state.channels.map((c, i) => [String(i), `${i + 1} · ${c.name}`]), String(s.rig.channel), (v) => { s.rig.channel = +v; app.changed('gbuffer'); })),
      h('div', { class: 'seg small' }, ['closed', 'open'].map((k) => h('button', { class: sel.poseEdit === k ? 'on' : '', onclick: () => { sel.poseEdit = k; if (k === 'open' && !s.rig.dst1) s.rig.dst1 = s.dst.map((c) => c.slice()); app.changed('gbuffer'); app.emit('selection'); } }, `edit ${k}`))),
      button('Remove rig', () => { s.rig = null; sel.poseEdit = 'closed'; app.changed('gbuffer'); app.emit('selection'); }, { kind: 'ghost' }),
    ] : button('Rig to a sensor…', () => { s.rig = { channel: 0, dst1: null }; app.emit('selection'); }, { title: 'Calibrate the face at two physical positions (drawer closed / open); a sensor channel interpolates between them' }));
  return section(`Surface · ${s.name}`,
    field('Name', h('input', { type: 'text', value: s.name, onchange: (e) => { s.name = e.target.value; app.emit('selection'); } })),
    h('div', { class: 'hint' }, 'Drag corners · arrows nudge 1 px · Shift 10 px · Alt 0.1 px · 1–4 pick corner · Tab next surface · wheel to zoom'),
    table,
    h('div', { class: 'row-inline' },
      field('Feather px', num(s.feather, (v) => { s.feather = Math.max(0, v); app.changed('gbuffer'); }, { step: 0.5, min: 0, width: '64px' })),
      field('Choke px', num(s.choke, (v) => { s.choke = Math.max(0, v); app.changed('gbuffer'); }, { step: 0.5, min: 0, width: '64px' }))),
    h('div', { class: 'hint' }, `3D frame: ${fmt(len(f.u), 3)} × ${fmt(len(f.v), 3)} m at (${f.origin.map((v) => fmt(v, 2)).join(', ')})`),
    rigRow,
  );
}

function maskCard(app) {
  const st = app.state, sel = app.selection;
  const m = st.masks.find((k) => k.id === sel.mask);
  return section('Masks (keep the projector dark)',
    h('div', { class: 'list' }, st.masks.map((k) => h('div', { class: `row ${k.id === sel.mask ? 'on' : ''}`, onclick: () => { sel.mask = k.id; app.emit('selection'); } },
      h('span', { class: 'grow' }, `${k.name} · ${k.points.length} pts${k.invert ? ' · keep-inside' : ''}`),
      h('button', { class: 'icon', onclick: (e) => { e.stopPropagation(); k.enabled = !k.enabled; app.changed('mask'); app.emit('selection'); } }, k.enabled ? '◉' : '○'),
      h('button', { class: 'icon danger', onclick: (e) => { e.stopPropagation(); app.record(); st.masks.splice(st.masks.indexOf(k), 1); app.changed('mask'); app.emit('selection'); } }, '×')))),
    h('div', { class: 'btns' },
      button(sel.tool === 'mask' ? 'Drawing… (double-click to finish)' : '+ Draw mask', () => { if (sel.tool === 'mask') sel.tool = 'select'; else { const n = makeMask([], { name: `Mask ${st.masks.length + 1}` }); st.masks.push(n); sel.mask = n.id; sel.tool = 'mask'; } app.emit('selection'); }, { kind: sel.tool === 'mask' ? 'on' : '' })),
    m ? h('div', { class: 'row-inline' },
      field('Feather px', num(m.feather, (v) => { m.feather = Math.max(0, v); app.changed('mask'); }, { step: 1, min: 0, width: '60px' })),
      toggle(m.invert, (v) => { m.invert = v; app.changed('mask'); }, 'keep only inside')) : null,
  );
}

function mathCard(app, s) {
  const H = squareToQuad(app.surfaceCorners(s));
  if (!H) return section('Homography', h('div', { class: 'hint' }, 'Quad is degenerate.'));
  const d = describeH(H);
  const cell = (v, cls) => h('td', { class: cls }, (Math.abs(v) < 1e-3 && v !== 0 ? v.toExponential(2) : v.toFixed(3)));
  const tbl = h('table', { class: 'matrix' }, H.map((row, r) => h('tr', {}, row.map((v, c) => cell(v, r === 2 && c < 2 ? 'persp' : c === 2 && r < 2 ? 'trans' : r < 2 ? 'lin' : '')))));
  const near = Math.abs(jacobianDet(H, 0.5, 0.98)), far = Math.abs(jacobianDet(H, 0.5, 0.02));
  const left = Math.abs(jacobianDet(H, 0.02, 0.5)), right = Math.abs(jacobianDet(H, 0.98, 0.5));
  const ratio = Math.max(near, far) / Math.max(1e-9, Math.min(near, far)), ratio2 = Math.max(left, right) / Math.max(1e-9, Math.min(left, right));
  return section('Homography H (unit square → projector px)',
    tbl,
    h('div', { class: 'legend' }, h('span', { class: 'lin' }, 'linear: scale/rotate/shear'), h('span', { class: 'trans' }, 'translation'), h('span', { class: 'persp' }, 'perspective row')),
    h('p', { class: 'explain' }, d.affine
      ? 'Bottom row is [0 0 1]: this quad is an affine image of the square (a parallelogram). Any real keystone needs the perspective row.'
      : `The bottom row (g, h) = (${H[2][0].toExponential(2)}, ${H[2][1].toExponential(2)}) makes the divisor w = g·x + h·y + 1 vary across the face, so equal steps on the surface become unequal steps in projector pixels. Pixel density varies ${fmt(ratio, 2)}× top-to-bottom and ${fmt(ratio2, 2)}× side-to-side; an affine map (6 DOF) cannot express that, a homography (8 DOF) can.`),
    toggle(app.state.view.affineDemo, (v) => { app.state.view.affineDemo = v; app.changed('gbuffer'); }, 'Show what affine would do (two triangles — watch the diagonal crease)'),
  );
}

// ====================================================================== CONTENT
export function contentTab(app) {
  const st = app.state, sel = app.selection;
  const groups = app.programs.groups();
  const addSel = h('select', { onchange: (e) => { if (e.target.value) { app.addLayer(e.target.value); e.target.value = ''; } } },
    h('option', { value: '' }, '+ Add layer…'),
    groups.map((g) => h('optgroup', { label: g }, app.programs.all().filter((p) => p.group === g && p.id !== 'test-pattern').map((p) => h('option', { value: p.id }, p.name)))));
  const rows = st.layers.map((l, i) => {
    const p = app.programs.get(l.program);
    return h('div', { class: `row ${l.id === sel.layer ? 'on' : ''}`, onclick: () => { sel.layer = l.id; app.emit('layers'); } },
      h('button', { class: 'icon', onclick: (e) => { e.stopPropagation(); l.enabled = !l.enabled; app.emit('layers'); } }, l.enabled ? '◉' : '○'),
      h('span', { class: 'grow' }, p?.name || l.program),
      h('span', { class: 'tag' }, l.blend),
      h('button', { class: 'icon', title: 'Move up', onclick: (e) => { e.stopPropagation(); if (i > 0) { st.layers.splice(i - 1, 0, st.layers.splice(i, 1)[0]); app.emit('layers'); } } }, '↑'),
      h('button', { class: 'icon danger', onclick: (e) => { e.stopPropagation(); st.layers.splice(i, 1); app.mainPipeline.disposeLayer(l.id); app.projector.pipeline?.disposeLayer(l.id); if (sel.layer === l.id) sel.layer = st.layers[0]?.id; app.emit('layers'); } }, '×'));
  });
  const out = [section('Layers (bottom → top)', h('div', { class: 'list' }, rows), addSel,
    st.view.testPattern ? h('div', { class: 'warn' }, 'Test pattern is on (T) — layers are hidden until you turn it off.', button('Turn off', () => { st.view.testPattern = false; app.emit('layers'); })) : null)];
  const layer = st.layers.find((l) => l.id === sel.layer);
  if (layer) out.push(layerCard(app, layer));
  return out;
}

const PROMPTS = ['slowly frost over', 'weathered driftwood', 'wet slate in the rain', 'smoldering embers', 'moss creeping into the recesses', 'bronze gone to verdigris', 'kintsugi gold seams', 'frost and moss'];

function layerCard(app, layer) {
  const p = app.programs.get(layer.program);
  const container = h('div', { class: 'gui-host' });
  const g = gui(container, 'Parameters');
  layer.params = layer.params || {};
  for (const [k, def] of Object.entries(p.params || {})) {
    if (def.type === 'button') { g.add({ [k]: () => { layer._restart = true; } }, k).name(k === 'restart' ? 'Restart growth' : k); continue; }
    if (layer.params[k] === undefined) layer.params[k] = Array.isArray(def.value) ? def.value.slice() : def.value;
    if (def.type === 'color') g.addColor(layer.params, k);
    else if (def.type === 'vec3') { const f = g.addFolder(k); ['x', 'y', 'z'].forEach((ax, i) => { const o = { [ax]: layer.params[k][i] }; f.add(o, ax, -3, 3, 0.01).onChange((v) => { layer.params[k][i] = v; }); }); }
    else if (def.options) g.add(layer.params, k, def.options);
    else if (def.type === 'text') g.add(layer.params, k).onFinishChange(() => app.emit('layers'));
    else if (typeof def.value === 'boolean') g.add(layer.params, k);
    else g.add(layer.params, k, def.min ?? 0, def.max ?? 1, def.step ?? (def.max - def.min) / 200);
  }
  g.onChange(() => { app._dirtySave = true; });
  const surfaces = app.state.surfaces;
  const assign = h('div', { class: 'chips' },
    h('button', { class: `chip ${layer.surfaces === 'all' ? 'on' : ''}`, onclick: () => { layer.surfaces = 'all'; app.emit('layers'); } }, 'all'),
    surfaces.map((s) => {
      const on = layer.surfaces !== 'all' && layer.surfaces.includes(s.id);
      return h('button', { class: `chip ${on ? 'on' : ''}`, onclick: () => { let arr = layer.surfaces === 'all' ? [] : layer.surfaces.slice(); arr = on ? arr.filter((x) => x !== s.id) : [...arr, s.id]; layer.surfaces = arr.length ? arr : 'all'; app.emit('layers'); } }, s.name);
    }),
    h('button', { class: `chip ${layer.includeModel !== false ? 'on' : ''}`, onclick: () => { layer.includeModel = layer.includeModel === false; app.emit('layers'); } }, '3D model'));
  const extras = [];
  if (layer.program === 'material-synth') {
    const parsed = parsePrompt(layer.params.prompt);
    extras.push(h('div', { class: 'chips' }, PROMPTS.map((t) => h('button', { class: 'chip', onclick: () => { layer.params.prompt = t; app.emit('layers'); } }, t))));
    extras.push(h('div', { class: 'hint' }, `Understood: ${parsed.names.join(' + ') || 'bare wood light'} · grows over ~${parsed.duration}s`));
  }
  const missing = (p.needs || []).filter((n) => !needMet(app, n));
  return section(p.name,
    h('p', { class: 'explain' }, p.description),
    missing.length ? h('div', { class: 'warn' }, `Needs: ${missing.map(needLabel).join(', ')}`) : null,
    ...extras,
    h('div', { class: 'row-inline' },
      field('Blend', select(['normal', 'add', 'screen', 'multiply', 'replace'], layer.blend, (v) => { layer.blend = v; app.emit('layers'); })),
      field('Opacity', slider(layer.opacity, (v) => { layer.opacity = v; }, { min: 0, max: 1, step: 0.01 }))),
    h('div', { class: 'field-label' }, 'Applies to'), assign,
    container);
}

function needMet(app, n) {
  const C = app.common;
  return ({ audio: app.audio.running, head: app.state.head.source !== 'fixed', radiometric: C.uHasK.value > 0.5 && app.state.radiometric.enabled, camloop: app.state.camloop.sceneAware, generative: app.bridge.status === 'connected', canvas: C.uHasCanvas.value > 0.5, sun: true, channels: true })[n] ?? true;
}
function needLabel(n) {
  return ({ audio: 'microphone (Sense tab)', head: 'head tracking (Sense → Head)', radiometric: 'radiometric capture + compensation on (Calibrate tab)', camloop: 'scene awareness (Sense tab)', generative: 'generative bridge (Sense tab)', canvas: 'a media file or camera (Project tab)' })[n] || n;
}

// ====================================================================== CALIBRATE
export function calibrateTab(app, ui) {
  const st = app.state;
  const out = [];
  // camera source
  const camSel = h('select', { onchange: async (e) => { const v = e.target.value; try { if (v === 'sim') app.useSimCamera(); else await app.useWebcam(v); } catch (err) { app.log(`Camera: ${err.message}`, 'warn'); } } }, h('option', { value: 'sim' }, 'Virtual webcam (studio)'));
  ui.listCameras().then((devs) => devs.forEach((d, i) => camSel.append(h('option', { value: d.deviceId, selected: !app.camera.isSim && app.camera.label === d.label }, d.label || `Camera ${i + 1}`))));
  out.push(section('Camera', field('Source', camSel),
    !app.camera.isSim ? h('div', { class: 'btns' }, button('Lock exposure', async () => app.log((await app.camera.lockExposure()) ? 'Exposure locked.' : 'This camera does not expose manual exposure; keep lighting constant.'))) : null,
    h('div', { class: 'hint' }, app.camera.isSim ? 'The virtual webcam films the studio. Everything below works identically with a real USB camera.' : 'Point the camera at the object from near the projector. Dark room, fixed exposure.')));

  // structured light
  const slOpts = ui.slOpts;
  const prog = h('div', { class: 'progress' }, h('div', { class: 'bar', style: { width: `${(app.sl.progress * 100).toFixed(0)}%` } }));
  const stats = app.sl.stats();
  out.push(section('1 · Structured light (Gray code + phase shift)',
    h('div', { class: 'row-inline' }, toggle(slOpts.phase, (v) => { slOpts.phase = v; }, 'sub-pixel phase shift'),
      field('Period', select(['8', '16', '32'], String(slOpts.period), (v) => { slOpts.period = +v; })),
      field('Steps', select(['4', '6', '8'], String(slOpts.steps), (v) => { slOpts.steps = +v; }))),
    h('div', { class: 'btns' }, button(app.sl.busy ? 'Capturing…' : 'Capture', () => ui.runStructuredLight(), { kind: 'primary', disabled: app.sl.busy })),
    prog,
    stats ? h('div', { class: 'stats' }, `${stats.frames} frames · ${(stats.ms / 1000).toFixed(1)} s · ${(100 * stats.valid / stats.total).toFixed(1)}% of camera pixels decoded`) : null,
  ));
  // planes
  out.push(section('2 · Surfaces from the camera',
    h('p', { class: 'explain' }, 'Every flat face induces its own camera→projector homography. Sequential RANSAC finds them; corners are fitted to each face\'s boundary in the camera image and mapped into projector pixels.'),
    h('div', { class: 'row-inline' }, toggle(ui.foldOpts.fold, (v) => { ui.foldOpts.fold = v; }, 'fold to 3D'), field('Widest face (m)', num(ui.foldOpts.width, (v) => { ui.foldOpts.width = v; }, { step: 0.01, width: '64px' }))),
    h('div', { class: 'btns' },
      button('Detect faces', () => ui.detectPlanes(), { disabled: !app.sl.result }),
      button('Click 4 corners in camera', () => { app.selection.tool = 'camquad'; ui.viewport.camClicks = []; app.emit('selection'); }, { disabled: !app.sl.result })),
    ui.planeReport || null));
  // radiometric
  const rad = st.radiometric;
  out.push(section('3 · Radiometric (surface colour & grain)',
    h('p', { class: 'explain' }, 'Projects black and white, measures what comes back per projector pixel: K (gain: grain, colour, falloff) and A (ambient). Compensation then divides the grain out, or content can target it.'),
    h('div', { class: 'btns' }, button('Capture K / A', () => ui.runRadiometric(), { disabled: !app.sl.lut })),
    app.radiometric.stats ? h('div', { class: 'stats' }, `gain p5 ${fmt(app.radiometric.stats.p05)} · median ${fmt(app.radiometric.stats.p50)} · p95 ${fmt(app.radiometric.stats.p95)} (${fmt(app.radiometric.stats.p95 / app.radiometric.stats.p05, 2)}× spread)`) : null,
    toggle(rad.enabled, (v) => { rad.enabled = v; app.emit('layers'); }, 'Compensation on'),
    field('Strength', slider(rad.strength, (v) => { rad.strength = v; }, { min: 0, max: 1 })),
    field('Target percentile', slider(rad.percentile, (v) => app.radiometric.setPercentile(v), { min: 0, max: 0.5, step: 0.01 }), 'Lower = more pixels fully compensated, dimmer overall'),
  ));
  // pose
  out.push(poseCard(app, ui));
  if (app.camera.isSim) {
    const rep = app.truthReport();
    out.push(section('Ground truth (studio only)',
      h('p', { class: 'explain' }, 'The studio knows where the virtual projector really is, so it can grade every calibration.'),
      rep ? h('div', { class: 'stats mono' },
        rep.quadRms !== undefined ? h('div', {}, `Quad corners vs true object corners: ${fmt(rep.quadRms, 3)} px RMS (${rep.quadCorners} corners)`) : h('div', {}, 'No quad corners near true object corners yet.'),
        rep.poseRms !== undefined ? h('div', {}, `Pose: all model corners ${fmt(rep.poseRms, 3)} px RMS, worst ${fmt(rep.poseMax, 2)} px`) : null,
        rep.poseRms !== undefined ? h('div', {}, `Projector centre off by ${fmt(rep.centreErrMm, 1)} mm · focal ${fmt(rep.focalErrPct, 2)}%`) : null) : null,
      button('Refresh', () => app.emit('selection'), { kind: 'ghost' })));
  }
  return out;
}

function poseCard(app, ui) {
  const st = app.state, m = st.model, ph = app.poseHelper;
  const lms = app.model?.landmarks() || [];
  const lmSel = h('select', {}, lms.map((l, i) => h('option', { value: String(i) }, `${l.part} · (${l.p.map((v) => v.toFixed(2)).join(', ')})`)));
  const pts = h('div', { class: 'list compact' }, m.points.map((p, i) => h('div', { class: 'row' },
    h('span', { class: 'grow mono' }, `${i + 1}. ${p.label || ''} → (${p.p2[0].toFixed(1)}, ${p.p2[1].toFixed(1)})${m.pose?.errors?.[i] !== undefined ? ` · ${m.pose.errors[i].toFixed(2)} px` : ''}`),
    h('button', { class: 'icon danger', onclick: () => { app.record(); m.points.splice(i, 1); app.emit('pose'); } }, '×'))));
  const fileIn = h('input', { type: 'file', accept: '.obj,.glb,.gltf,.ply', style: { display: 'none' }, onchange: (e) => ui.loadModelFile(e.target.files[0]) });
  const pose = m.pose;
  const d = pose ? describeIntrinsics(pose.K, st.output.width, st.output.height) : null;
  return section('4 · Projector pose from a 3D model',
    h('p', { class: 'explain' }, 'A projector is a camera running backwards. Give it ≥ 6 model corners and where they land (by clicking them in the camera image, or steering a projected crosshair onto them) and it solves intrinsics + pose by DLT, then Levenberg–Marquardt. The model is then rendered from the projector\'s viewpoint: every bevel and recess lands on its real counterpart.'),
    h('div', { class: 'row-inline' },
      field('Model', select([['cabinet', 'Sideboard (procedural)'], ['box', 'Box'], ['wall', 'Wall panel'], ['file', m.fileName || 'Load file…']], m.source, (v) => { if (v === 'file') fileIn.click(); else { m.source = v; app.loadModel(); app.emit('pose'); } })), fileIn),
    h('div', { class: 'row-inline' }, field('Throw ratio (guess)', num(m.throwRatio, (v) => { m.throwRatio = v; }, { step: 0.01, width: '64px' })), field('Lens shift', num(m.shift, (v) => { m.shift = v; }, { step: 0.01, width: '64px' }))),
    field('Corner', lmSel),
    h('div', { class: 'btns' },
      button('Click it in camera', () => { app.poseHelper = { ...(ph || {}), pending: lms[+lmSel.value] }; app.selection.tool = 'posecam'; app.emit('selection'); }, { disabled: !app.sl.result, title: 'Needs structured light: the click is converted to a sub-pixel projector coordinate' }),
      button('Steer crosshair', () => { app.poseHelper = { pending: lms[+lmSel.value], crosshair: [st.output.width / 2, st.output.height / 2] }; app.selection.tool = 'posepro'; app.emit('selection'); }, { title: 'A crosshair is projected; drag it or use arrow keys until it sits on the physical corner, then Enter' }),
      app.selection.tool === 'posepro' ? button('Add at crosshair (Enter)', () => ui.addCrosshairPoint(), { kind: 'primary' }) : null),
    pts,
    h('div', { class: 'btns' },
      button('Solve pose', () => { try { app.solvePose(); app.emit('pose'); } catch (e) { app.log(e.message, 'warn'); } }, { kind: 'primary', disabled: m.points.length < 4 }),
      app.camera.isSim ? button('Simulate careful clicks', () => { try { app.simulatePoseClicks(12); app.solvePose(); app.emit('pose'); } catch (e) { app.log(e.message, 'warn'); } }, { disabled: !app.sl.result, title: 'Stands in for a person clicking 12 model corners in the camera image' }) : null,
      button('Clear', () => { app.record(); m.points = []; app.emit('pose'); }, { kind: 'ghost' })),
    pose ? h('div', { class: 'stats mono' },
      h('div', {}, `RMS ${pose.rms.toFixed(3)} px · ${pose.method}`),
      h('div', {}, `f = ${pose.K[0].toFixed(1)} px · throw ${d.throwRatio.toFixed(3)} · hfov ${d.hfov.toFixed(1)}°`),
      h('div', {}, `principal (${pose.K[2].toFixed(1)}, ${pose.K[3].toFixed(1)}) · shift ${(d.shiftY * 100).toFixed(1)}%`),
      h('div', {}, `centre (${cameraCenter(pose.R, pose.t).map((v) => v.toFixed(3)).join(', ')}) m`)) : null,
  );
}

// ====================================================================== SENSE
export function senseTab(app, ui) {
  const st = app.state, out = [];
  // channels
  const rows = st.channels.map((c, i) => h('div', { class: 'chan' },
    h('input', { class: 'chan-name', value: c.name, onchange: (e) => { c.name = e.target.value; } }),
    slider(c.value, (v) => { app.channels.set(i, v); }, { min: 0, max: 1, step: 0.001 }),
    select(['manual', 'key', 'serial', 'midi'], c.source, (v) => { c.source = v; })));
  out.push(section('Channels (sensors → content & rigs)',
    h('p', { class: 'explain' }, 'Eight 0..1 channels, smoothed with a One-Euro filter. Drive them from sliders, held keys (Shift+1..8), an Arduino over WebSerial ("drawer:0.42" lines — see hardware/), or MIDI CCs. Channel 1 opens the studio sideboard\'s top drawer.'),
    h('div', { class: 'chans' }, rows),
    h('div', { class: 'btns' },
      button('Connect serial…', async () => { try { await app.channels.connectSerial(); app.log('Serial connected.'); } catch (e) { app.log(`Serial: ${e.message}`, 'warn'); } }, { disabled: !('serial' in navigator) }),
      button('Connect MIDI', async () => { try { await app.channels.connectMIDI(); app.log('MIDI connected.'); } catch (e) { app.log(`MIDI: ${e.message}`, 'warn'); } }, { disabled: !navigator.requestMIDIAccess }))));
  // audio
  out.push(section('Microphone',
    h('div', { class: 'btns' }, button(app.audio.running ? 'Stop mic' : 'Start mic', async () => { try { if (app.audio.running) app.audio.stop(); else await app.audio.start(); app.emit('selection'); } catch (e) { app.log(`Mic: ${e.message}`, 'warn'); } })),
    field('Gain', slider(st.audio.gain, (v) => { st.audio.gain = v; }, { min: 0.1, max: 4 })),
    h('div', { class: 'meters', id: 'meters' }, ['level', 'bass', 'mid', 'treble'].map((n) => h('div', { class: 'meter' }, h('i', {}), h('span', {}, n))))));
  // head
  const hd = st.head;
  out.push(section('Viewer (head tracking)',
    field('Source', select([['fixed', 'Fixed eye position'], ['mouse', 'Mouse (move over stage)'], ['studio', 'Studio camera (orbit to walk around)'], ['webcam', 'Webcam face tracking (MediaPipe)']], hd.source, async (v) => {
      hd.source = v;
      if (v === 'webcam') { try { await app.head.startWebcam(); } catch (e) { app.log(`Face tracking: ${e.message}`, 'warn'); hd.source = 'fixed'; } } else app.head.stopWebcam();
      app.emit('selection');
    })),
    h('div', { class: 'row-inline' }, ...['x', 'y', 'z'].map((ax, i) => field(`eye ${ax}`, num(hd.eye[i], (v) => { hd.eye[i] = v; }, { step: 0.05, width: '60px' })))),
    h('div', { class: 'hint', id: 'head-status' }, `Status: ${app.head.status}`)));
  // sun
  const sun = st.sun;
  const sunHost = h('div', { class: 'gui-host' });
  const g = gui(sunHost, 'Sun & weather');
  g.add(sun, 'lat', -90, 90, 0.01); g.add(sun, 'lon', -180, 180, 0.01); g.add(sun, 'north', -180, 180, 1).name('north heading °');
  g.add(sun, 'timeMode', ['now', 'fixed', 'timelapse']); g.add(sun, 'hour', 0, 24, 0.05).listen(); g.add(sun, 'dayOfYear', 1, 365, 1); g.add(sun, 'speed', 0, 4, 0.05).name('timelapse h/s');
  g.add(sun, 'weather').name('live weather (Open-Meteo)').onChange((v) => { if (v) app.sun.fetchWeather(); });
  g.add(sun, 'wind', 0, 20, 0.1).name('wind m/s').listen(); g.add(sun, 'cloud', 0, 1, 0.01).listen();
  out.push(section('Sun', sunHost,
    h('div', { class: 'btns' }, button('Use my location', () => navigator.geolocation?.getCurrentPosition((p) => { sun.lat = +p.coords.latitude.toFixed(2); sun.lon = +p.coords.longitude.toFixed(2); app.log('Location set (stays on this machine; sent only to Open-Meteo when live weather is on).'); }, (e) => app.log(e.message, 'warn')))),
    h('div', { class: 'hint', id: 'sun-status' }, '')));
  // scene awareness
  const cl = st.camloop;
  out.push(section('Scene awareness (camera in the loop)',
    h('p', { class: 'explain' }, 'Predicts what the camera should see from what is being projected (C = A + K·P^γ); disagreement means something new is on the surface. Needs structured light + radiometric capture.'),
    toggle(cl.sceneAware, (v) => { cl.sceneAware = v; if (!v) app.camloop.reset(); app.emit('selection'); }, 'Detect objects'),
    field('Sensitivity', slider(cl.sensitivity, (v) => { cl.sensitivity = v; }, { min: 0.03, max: 0.6 })),
    toggle(cl.closedLoop, (v) => { cl.closedLoop = v; if (!v) app.camloop.reset(); }, 'Closed-loop compensation (re-measures gain live)'),
    field('Loop gain', slider(cl.loopGain, (v) => { cl.loopGain = v; }, { min: 0.02, max: 1 })),
    h('div', { class: 'hint', id: 'blob-status' }, '')));
  // generative
  const gen = st.generative;
  out.push(section('Generative bridge (StreamDiffusion / ControlNet)',
    h('p', { class: 'explain' }, 'Run python -m facade_gen.server; it receives depth + normal maps rendered from the projector\'s viewpoint and streams back frames that are aligned by construction. "mock" backend runs without a GPU.'),
    field('Server', h('input', { type: 'text', value: gen.url, onchange: (e) => { gen.url = e.target.value; } })),
    field('Prompt', h('input', { type: 'text', value: gen.prompt, onchange: (e) => { gen.prompt = e.target.value; } })),
    field('Strength', slider(gen.strength, (v) => { gen.strength = v; }, { min: 0, max: 1 })),
    h('div', { class: 'btns' }, button(app.bridge.status === 'connected' ? 'Disconnect' : 'Connect', () => { if (app.bridge.status === 'connected') app.bridge.disconnect(); else app.bridge.connect(); setTimeout(() => app.emit('selection'), 600); }), toggle(gen.enabled, (v) => { gen.enabled = v; }, 'stream')),
    h('div', { class: 'hint' }, `Status: ${app.bridge.status}`)));
  return out;
}

// ====================================================================== STUDIO
export function studioTab(app) {
  const sim = app.state.sim, out = [];
  out.push(section('Virtual studio',
    h('p', { class: 'explain' }, 'A digital twin for rehearsing without hardware: a virtual projector throws the real output onto a virtual object, a virtual webcam films it with noise. Calibration routines cannot see the ground truth; the Calibrate tab grades them against it.'),
    toggle(sim.enabled, (v) => { sim.enabled = v; }, 'Simulate'),
    field('Object', select([['cabinet', 'Walnut/oak sideboard'], ['box', 'White box'], ['wall', 'Wall panel']], sim.object, (v) => { sim.object = v; app.studio.rebuildObject(); if (app.state.model.source !== 'file') { app.state.model.source = v; app.loadModel(); } app.emit('selection'); })),
    field('Wood', select(['oak', 'walnut'], sim.objectParams?.wood || 'oak', (v) => { sim.objectParams = { ...(sim.objectParams || {}), wood: v }; app.studio.rebuildObject(); })),
    h('div', { class: 'btns' },
      button('+ Mug on top', () => { sim.props.push({ type: 'mug', pos: [-0.25 + Math.random() * 0.5, 0.8, 0.05] }); app.studio.rebuildProps(); }),
      button('+ Books on shelf', () => { const b = app.studio.object.spec.bay; sim.props.push({ type: 'books', pos: [b ? (b.x0 + b.x1) / 2 : 0, b ? b.shelfY + 0.0095 : 0.8, 0] }); app.studio.rebuildProps(); }),
      button('Clear props', () => { sim.props = []; app.studio.rebuildProps(); }, { kind: 'ghost' }))));
  const host = h('div', { class: 'gui-host' });
  const g = gui(host, 'Projector · camera · room');
  const pj = g.addFolder('Projector (ground truth)');
  ['x', 'y', 'z'].forEach((a, i) => pj.add(sim.projector.pos, String(i), -3, 4, 0.01).name(`pos ${a}`));
  pj.add(sim.projector, 'throwRatio', 0.3, 2.5, 0.01); pj.add(sim.projector, 'shift', -0.6, 0.6, 0.01).name('lens shift');
  pj.add(sim.projector, 'lumens', 0.1, 4, 0.01).name('brightness'); pj.add(sim.projector, 'black', 0, 0.05, 0.001).name('black level');
  const cm = g.addFolder('Camera');
  ['x', 'y', 'z'].forEach((a, i) => cm.add(sim.camera.pos, String(i), -3, 4, 0.01).name(`pos ${a}`));
  cm.add(sim.camera, 'hfov', 30, 100, 0.5); cm.add(sim.camera, 'exposure', 0.2, 6, 0.01); cm.add(sim.camera, 'noise', 0, 0.05, 0.001);
  g.add(sim, 'ambient', 0, 0.5, 0.001).name('room light');
  const re = g.addFolder('Hardware realism');
  re.add(sim.realism, 'enabled').name('real lens, sensor, latency');
  re.add(sim.realism, 'k1', -0.4, 0.4, 0.005).name('camera k1 (radial)'); re.add(sim.realism, 'k2', -0.2, 0.2, 0.005).name('camera k2');
  re.add(sim.realism, 'camGamma', 1.4, 2.8, 0.01).name('camera response γ'); re.add(sim.realism, 'vignette', 0, 1, 0.01);
  re.add(sim.realism, 'blackLevel', 0, 0.1, 0.001).name('sensor black'); re.add(sim.realism, 'shot', 0, 0.05, 0.001).name('shot noise');
  re.add(sim.realism, 'latency', 0, 6, 1).name('latency (frames)'); re.add(sim.realism, 'defocus', 0, 4, 0.05).name('projector defocus px');
  re.add(sim.realism, 'focus', 1, 4, 0.01).name('focus distance m'); re.add(sim.realism, 'bounce', 0, 0.3, 0.005).name('room bounce');
  g.add(app.state.view, 'showTruth').name('show solved frustum');
  out.push(section('Parameters', host));
  return out;
}

// ====================================================================== PROJECT
export function projectTab(app, ui) {
  const st = app.state, out = [];
  const fileIn = h('input', { type: 'file', accept: '.json', style: { display: 'none' }, onchange: async (e) => { const f = e.target.files[0]; if (f) app.load(await f.text()); } });
  const mediaIn = h('input', { type: 'file', accept: 'video/*,image/*', style: { display: 'none' }, onchange: (e) => ui.loadMedia(e.target.files[0]) });
  out.push(section('Project',
    field('Name', h('input', { type: 'text', value: st.name, onchange: (e) => { st.name = e.target.value; } })),
    h('div', { class: 'btns' }, button('Save JSON (Ctrl+S)', () => app.save(), { kind: 'primary' }), button('Load…', () => fileIn.click()), fileIn),
    h('div', { class: 'btns' }, button('Reset to demo', () => app.reset('demo'), { kind: 'ghost' }), button('Empty project', () => app.reset('empty'), { kind: 'ghost' }), button('Export homographies', () => ui.exportHomographies(), { kind: 'ghost' }))));
  out.push(section('Output',
    field('Resolution', select(['1280x720', '1920x1080', '1920x1200', '2560x1440', '3840x2160'], `${st.output.width}x${st.output.height}`, (v) => { const [w, hh] = v.split('x').map(Number); const sx = w / st.output.width, sy = hh / st.output.height; app.record(); st.surfaces.forEach((s) => { s.dst.forEach((c) => { c[0] *= sx; c[1] *= sy; }); }); st.masks.forEach((m) => m.points.forEach((c) => { c[0] *= sx; c[1] *= sy; })); st.output.width = w; st.output.height = hh; app.state.model.pose = null; app.applyPose(); app.changed('all'); app.emit('selection'); })),
    field('Projector gamma', slider(st.output.gamma, (v) => { st.output.gamma = v; }, { min: 1, max: 3, step: 0.01 })),
    field('Master', slider(st.output.master, (v) => { st.output.master = v; }, { min: 0, max: 1.5 })),
    field('Black lift', slider(st.output.blackLift, (v) => { st.output.blackLift = v; }, { min: 0, max: 0.1, step: 0.001 }), 'Raise blacks inside surfaces so they match the projector\'s light leak outside them'),
    h('div', { class: 'btns' }, button('Open projector window (P)', () => app.projector.launch(), { kind: 'primary' }))));
  out.push(section('Media', h('div', { class: 'btns' }, button('Load video / image…', () => mediaIn.click()), mediaIn, button('Use camera as media', () => ui.cameraAsMedia())), h('div', { class: 'hint' }, 'Feeds the "Media / camera feed" layer.')));
  out.push(section('Keys', h('div', { class: 'keys' },
    [['T', 'test pattern'], ['O', 'outlines'], ['1–4', 'select corner'], ['Tab', 'next surface'], ['← ↑ → ↓', 'nudge 1 px (Shift 10, Alt 0.1)'], ['Ctrl+Z / Ctrl+Y', 'undo / redo'], ['Ctrl+S', 'save'], ['P', 'projector window'], ['V', 'cycle views'], ['Space', 'pause time'], ['H', 'hide panels'], ['Esc', 'cancel tool']].map(([k, d]) => h('div', {}, h('kbd', {}, k), h('span', {}, d))))));
  out.push(section('About', h('p', { class: 'explain' }, 'FACADE: projection mapping with the calibration done properly. Browser + WebGL2, no build step, no framework. Math is hand-written and unit-tested; see docs/ for the derivations.')));
  return out;
}
