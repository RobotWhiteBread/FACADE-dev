// End-to-end: boot the app in headless Chrome, compile every content shader,
// run the whole calibration chain against the virtual studio, and grade it
// against ground truth. Screenshots land in tests/e2e/out/.
//   node tests/e2e/run.mjs [--quick] [--shots]
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchChrome, openPage } from './cdp.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const OUT = join(ROOT, 'tests/e2e/out');
mkdirSync(OUT, { recursive: true });
const PORT = 8791;
const quick = process.argv.includes('--quick');
const realistic = process.argv.includes('--realistic');
// thresholds: ideal optics must be near-perfect; realistic mode reports what degrades and checks it stays usable
const T = realistic ? { quad: 12, pose: 1.5, fit: 2.0, human: 2.5, flat: 0.85, loop: 0.85, planes: 3 } : { quad: 2, pose: 1.5, fit: 1.0, human: 2.0, flat: 0.85, loop: 0.5, planes: 4 };
const shots = process.argv.includes('--shots') || !quick;

const server = spawn(process.execPath, [join(ROOT, 'tools/serve.mjs'), String(PORT)], { stdio: 'ignore' });
const chrome = await launchChrome({ port: 9341 });
const results = [];
let failed = 0;
const check = (name, ok, detail = '') => { results.push({ name, ok, detail }); if (!ok) failed++; console.log(`${ok ? '✔' : '✖'} ${name}${detail ? ` — ${detail}` : ''}`); };

try {
  const page = await openPage(chrome.port, `http://localhost:${PORT}/?fresh`);
  const { evaluate, screenshot, logs } = page;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  for (let i = 0; i < 100; i++) { if (await evaluate('!!window.facade').catch(() => false)) break; await wait(200); }
  check('app boots', await evaluate('!!window.facade'));
  if (realistic) { await evaluate(`(() => { facade.app.state.sim.realism.enabled = true; })()`); console.log('· hardware realism ON: lens distortion, sensor response, vignetting, 2-frame latency, defocus, room bounce'); }
  await wait(1500);
  const shaderErrors = () => logs.filter((l) => /Shader Error|ERROR:|THREE\.WebGLProgram|exception/i.test(l.text) || l.type === 'exception');
  check('first frames render without errors', shaderErrors().length === 0, shaderErrors().slice(0, 2).map((l) => l.text.slice(0, 400)).join(' | '));
  if (shots) writeFileSync(join(OUT, '01-boot.png'), await screenshot());

  // compile every content program on the demo surfaces
  const ids = await evaluate('facade.app.programs.all().map(p => p.id)');
  for (const id of ids) {
    const before = logs.length;
    await evaluate(`(() => { const a = facade.app; a.state.view.testPattern = false; a.state.layers = []; a.addLayer('${id}'); facade.ui.tab = 'content'; a.emit('layers'); })()`);
    await wait(quick ? 250 : 600);
    const errs = logs.slice(before).filter((l) => /Shader Error|ERROR|exception/i.test(l.text) || l.type === 'exception');
    check(`program compiles: ${id}`, errs.length === 0, errs.slice(0, 1).map((l) => l.text.slice(0, 600)).join(''));
  }

  // every side-panel tab renders
  const tabErr = await evaluate(`(() => { const errs = []; for (const t of ['map', 'content', 'calibrate', 'sense', 'studio', 'project']) { try { facade.ui.tab = t; facade.ui._buildTabs(); facade.ui.render(); } catch (e) { errs.push(t + ': ' + e.message); } } facade.ui.tab = 'map'; facade.ui._buildTabs(); facade.ui.render(); return errs; })()`);
  check('all panels render', tabErr.length === 0, tabErr.join(' | '));

  // the projector window: its own WebGL context and pipeline, same picture
  const pw = await evaluate(`(async () => { const a = facade.app; a.state.view.testPattern = true; a.projector.launch(); for (let i = 0; i < 80 && !a.projector.open; i++) await new Promise(r => setTimeout(r, 100)); if (!a.projector.open) return null; await new Promise(r => setTimeout(r, 800)); a.projector.render(); const r = a.projector.renderer, gl = r.getContext(), c = r.domElement; const buf = new Uint8Array(c.width * c.height * 4); gl.readPixels(0, 0, c.width, c.height, gl.RGBA, gl.UNSIGNED_BYTE, buf); let lit = 0; for (let i = 0; i < buf.length; i += 4) if (buf[i] + buf[i + 1] + buf[i + 2] > 30) lit++; const m = a.mainPipeline.readOutput(4); let lm = 0; for (let i = 0; i < m.data.length; i += 4) if (m.data[i] + m.data[i + 1] + m.data[i + 2] > 30) lm++; a.projector.win.close(); return { win: lit / (c.width * c.height), main: lm / (m.width * m.height) }; })()`);
  check('projector window renders the same output', pw && pw.main > 0 && Math.abs(pw.win - pw.main) < 0.3 * pw.main, pw ? `lit ${(pw.win * 100).toFixed(2)}% vs main ${(pw.main * 100).toFixed(2)}%` : 'window did not open');

  // real device paths, fed by Chrome's fake media devices (a tone and a test-pattern camera)
  const dev = await evaluate(`(async () => {
    const a = facade.app; await a.audio.start(); await new Promise(r => setTimeout(r, 1200));
    let spec = 0; for (let i = 0; i < 1200 / 16; i++) { a.audio.update(); await new Promise(r => setTimeout(r, 16)); }
    for (const v of a.audio.bins) spec = Math.max(spec, v);
    const level = a.common.uAudio.value.x; a.audio.stop();
    await a.useWebcam(); const live = await a.camera.grabLive(); const pat = await a.camera.grabPattern({ kind: 'white' }); await a.camera.endPatterns();
    let lit = 0; for (let i = 0; i < live.data.length; i += 4) if (live.data[i] + live.data[i + 1] + live.data[i + 2] > 30) lit++;
    const r = { level, spec, w: live.width, h: live.height, lit: lit / (live.width * live.height), pat: pat.width };
    a.useSimCamera(); return r;
  })()`, { timeout: 60000 });
  check('microphone path produces a spectrum', dev.spec > 0 && dev.level > 0, `peak bin ${dev.spec}, level ${dev.level.toFixed(3)}`);
  check('webcam path (getUserMedia → video → frames) works', dev.w > 0 && dev.lit > 0.05 && dev.pat === dev.w, `${dev.w}×${dev.h}, ${(dev.lit * 100).toFixed(0)}% non-black, pattern grab ok`);

  // quads: auto-detect the faces of a white box (clean corners = crisp ground truth)
  await evaluate(`(() => { const a = facade.app; a.state.sim.object = 'box'; a.studio.rebuildObject(); a.state.model.source = 'box'; a.loadModel(); a.state.layers = []; a.state.view.testPattern = true; a.state.surfaces = []; a.changed('all'); })()`);
  const slBox = await evaluate(`facade.app.sl.capture({ phase: true, period: 16, steps: 6 }).then(r => ({ valid: r.validCount, frames: r.plan.frames.length, ms: r.ms }))`, { timeout: 300000 });
  check('structured light decodes (box)', slBox.valid > 30000, `${slBox.valid} px, ${slBox.frames} frames, ${(slBox.ms / 1000).toFixed(1)} s`);
  const dist = await evaluate(`facade.app.sl.result.distortion`);
  if (dist) console.log(`· lens distortion from the decode: k1 ${dist.k1.toFixed(4)}, k2 ${dist.k2.toFixed(4)} · plane residual ${dist.rmsBefore.toFixed(2)} → ${dist.rmsAfter.toFixed(2)} px · ${dist.used ? 'applied' : 'not needed'}`);
  const det = await evaluate(`(() => { const a = facade.app; const { planes, rejected } = a.sl.detectPlanes({ maxPlanes: 6 }); a.sl.lastPlanes = [...planes, ...rejected]; a.applyDetectedPlanes(planes, { fold: true, referenceWidth: 0.6 }); return { n: planes.length, bg: rejected.length }; })()`);
  check('box faces detected automatically', det.n >= 2, `${det.n} faces, ${det.bg} background planes rejected`);
  await wait(800);
  const rep1 = await evaluate('facade.app.truthReport()');
  check('auto-detected quad corners match ground truth', rep1.quadRms !== undefined && rep1.quadRms < T.quad, `${rep1.quadRms?.toFixed(3)} px RMS over ${rep1.quadCorners} corners`);
  if (shots) { await evaluate(`facade.ui.setView('split')`); await wait(800); writeFileSync(join(OUT, '02-box-faces.png'), await screenshot()); }

  // the sideboard: recesses and overhangs, so calibrate a projector pose against its 3D model
  await evaluate(`(() => { const a = facade.app; a.state.sim.object = 'cabinet'; a.studio.rebuildObject(); a.state.model.source = 'cabinet'; a.loadModel(); a.state.surfaces = []; a.changed('all'); })()`);
  const sl = await evaluate(`facade.app.sl.capture({ phase: true, period: 16, steps: 6 }).then(r => ({ valid: r.validCount, frames: r.plan.frames.length, ms: r.ms }))`, { timeout: 300000 });
  check('structured light decodes (sideboard)', sl.valid > 50000, `${sl.valid} px, ${sl.frames} frames, ${(sl.ms / 1000).toFixed(1)} s`);
  const det2 = await evaluate(`(() => { const a = facade.app; const { planes } = a.sl.detectPlanes({ maxPlanes: 6 }); a.sl.lastPlanes = planes; return planes.length; })()`);
  check('sideboard planes found (front, top, shelf, bay…)', det2 >= T.planes, `${det2} planes`);
  const pose = await evaluate(`(() => { const a = facade.app; a.simulatePoseClicks(12); const s = a.solvePose(); return { rms: s.rms, method: s.method }; })()`);
  await wait(500);
  const rep2 = await evaluate('facade.app.truthReport()');
  check('projector pose solves from camera clicks', pose.rms < T.fit, `fit RMS ${pose.rms.toFixed(3)} px (${pose.method})`);
  check('pose matches ground truth', rep2.poseRms < T.pose, `all model corners ${rep2.poseRms.toFixed(3)} px RMS, centre off ${rep2.centreErrMm.toFixed(1)} mm, focal ${rep2.focalErrPct.toFixed(2)}%`);

  const human = await evaluate(`(() => { const a = facade.app; const keep = JSON.stringify(a.state.model); a.simulatePoseClicks(12, { human: true }); const s = a.solvePose(); const r = a.truthReport(); a.state.model = JSON.parse(keep); a.applyPose(); a.changed('gbuffer'); return { rms: s.rms, truth: r.poseRms }; })()`);
  check('pose from plain corner clicks (no face hints)', human.truth < T.human, `fit ${human.rms.toFixed(3)} px, truth ${human.truth.toFixed(3)} px RMS`);

  const rad = await evaluate(`facade.app.radiometric.capture().then(s => s)`, { timeout: 120000 });
  check('radiometric capture', rad.count > 1000 && rad.p95 > rad.p05, `gain spread ${(rad.p95 / rad.p05).toFixed(2)}× (p5 ${rad.p05.toFixed(3)}, p95 ${rad.p95.toFixed(3)})`);

  // compensation actually flattens the wood: compare camera-measured uniformity with/without
  const flat = await evaluate(`(async () => {
    const a = facade.app; a.state.view.testPattern = false; a.state.layers = []; a.addLayer('solid', { level: 0.5 });
    a.state.layers[0].params.level = 0.5; a.state.mapping.mode = 'model';
    a.changed('gbuffer');
    // a real camera lags: flush its delay line so the frame shows the current state
    window.__fresh = async () => { for (let i = 0; i < 3; i++) { a.tick(performance.now()); await new Promise(r => setTimeout(r, 20)); } let img; for (let k = 0; k <= a.studio.cameraLatency; k++) { a.renderSimSync(); img = await a.camera.grabLive(); } return img; };
    const measure = async () => {
      const img = await window.__fresh();
      const { warpToProjector } = await import('./src/calib/radiometric.js');
      const w = warpToProjector(img, a.sl.lut);
      const K = a.radiometric.K; const v = [];
      for (let i = 0; i < w.length / 4; i++) if (a.sl.lut.coverage[i] > 0 && K[i*4+3] > 0) v.push(0.2126*w[i*4] + 0.7152*w[i*4+1] + 0.0722*w[i*4+2]);
      v.sort((x, y) => x - y); const q = (p) => v[Math.floor(p * (v.length - 1))];
      return q(0.9) / Math.max(1e-4, q(0.1));
    };
    window.__measure = measure;
    // uniformity where the target is reachable (K at or above the target gain): coefficient of variation
    window.__cv = async () => {
      const img = await window.__fresh();
      const { warpToProjector } = await import('./src/calib/radiometric.js');
      const w = warpToProjector(img, a.sl.lut), K = a.radiometric.K, g = a.state.radiometric.targetGain; const v = [];
      const out = a.mainPipeline.readOutput(a.sl.lut.scale), edges = a.camloop._lutEdges(a.sl.lut);
      for (let i = 0; i < w.length / 4; i++) { const k = 0.2126*K[i*4] + 0.7152*K[i*4+1] + 0.0722*K[i*4+2]; if (a.sl.lut.coverage[i] > 0 && !edges[i] && out.data[i*4+1] > 8 && k >= g * 1.05) v.push(0.2126*w[i*4] + 0.7152*w[i*4+1] + 0.0722*w[i*4+2]); }
      const m = v.reduce((x, y) => x + y, 0) / v.length; const sd = Math.sqrt(v.reduce((x, y) => x + (y - m) ** 2, 0) / v.length);
      return sd / m;
    };
    a.state.radiometric.enabled = false; const off = await measure();
    a.state.radiometric.enabled = true; a.state.radiometric.strength = 1; a.radiometric.setPercentile(0.08); const on = await measure();
    return { off, on };
  })()`, { timeout: 120000 });
  check('radiometric compensation flattens the surface', flat.on < flat.off * 0.85, `p90/p10 brightness ratio ${flat.off.toFixed(2)} → ${flat.on.toFixed(2)}`);

  // scene awareness: no false alarms under animated content, then real objects found
  const aware = await evaluate(`(async () => {
    const a = facade.app; a.state.radiometric.enabled = false; a.state.layers = []; const l = a.addLayer('organic'); Object.assign(l.params, { speed: 0.25, level: 0.7 });
    a.state.camloop.sceneAware = true; a.state.camloop.sensitivity = 0.15; a.camloop.reset();
    let falseMax = 0;
    for (let i = 0; i < 50; i++) { a.tick(performance.now()); await a.camloop.step(); if (i > 10) falseMax = Math.max(falseMax, a.camloop.blobs.length); }
    const lag = a.camloop.lag;
    a.state.layers = []; a.addLayer('solid'); a.state.layers[0].params.level = 0.55; a.camloop.reset();
    for (let i = 0; i < 20; i++) { a.tick(performance.now()); await a.camloop.step(); }
    const before = a.camloop.blobs.length;
    const b = a.studio.object.spec.bay; a.state.sim.props = [{ type: 'books', pos: [(b.x0 + b.x1) / 2, b.shelfY + 0.0095, 0] }, { type: 'mug', pos: [0.25, 0.8, 0.05] }]; a.studio.rebuildProps();
    for (let i = 0; i < 40; i++) { a.tick(performance.now()); await a.camloop.step(); }
    return { falseMax, lag, before, after: a.camloop.blobs.length, blobs: a.camloop.blobs.map(b => [Math.round(b.x), Math.round(b.y), Math.round(b.area)]) };
  })()`, { timeout: 180000 });
  check('no false objects under animated content', aware.falseMax === 0, `max ${aware.falseMax} blobs while the organic field moves · estimated camera lag ${aware.lag} capture(s)`);
  check('scene awareness finds placed objects', aware.before === 0 && aware.after >= 1, `before ${aware.before}, after ${aware.after}: ${JSON.stringify(aware.blobs)}`);

  // closed loop: the books' colour was never measured. Open-loop compensation
  // treats them as shelf wood; the loop re-measures gain live and blends them in.
  const loop = await evaluate(`(async () => {
    const a = facade.app; a.state.camloop.sceneAware = false; a.state.layers = []; a.addLayer('solid'); a.state.layers[0].params.level = 0.3;
    a.state.radiometric.enabled = true; a.state.radiometric.strength = 1; a.radiometric.setPercentile(0.08);
    a.state.camloop.closedLoop = false; a.camloop.reset();
    const { warpToProjector } = await import('./src/calib/radiometric.js');
    const lut = a.sl.lut, s = lut.scale;
    // where the books are, in projector pixels (ground truth, used only to grade)
    // a dark sheet of paper on the top: its colour was never measured
    a.state.sim.props = [{ type: 'paper', pos: [-0.3, 0.8, 0.02], color: '#9a7a62' }]; a.studio.rebuildProps();
    const P0 = a.state.sim.props[0].pos;
    const box = []; for (const dx of [-0.08, 0.08]) for (const dz of [-0.06, 0.06]) box.push(a.studio.truthProject([P0[0] + dx, P0[1] + 0.002, P0[2] + dz]));
    const x0 = Math.min(...box.map((b) => b[0])) / s, x1 = Math.max(...box.map((b) => b[0])) / s, y0 = Math.min(...box.map((b) => b[1])) / s, y1 = Math.max(...box.map((b) => b[1])) / s;
    const contrast = async () => {
      const w = warpToProjector(await window.__fresh(), lut), edges = a.camloop._lutEdges(lut), out = a.mainPipeline.readOutput(s);
      const inside = [], around = [];
      for (let y = Math.floor(y0) - 12; y <= y1 + 12; y++) for (let x = Math.floor(x0) - 12; x <= x1 + 12; x++) {
        if (x < 0 || y < 0 || x >= lut.width || y >= lut.height) continue;
        const i = y * lut.width + x; if (!lut.coverage[i] || edges[i] || out.data[i * 4 + 1] < 8) continue;
        const l = 0.2126 * w[i*4] + 0.7152 * w[i*4+1] + 0.0722 * w[i*4+2];
        const inBox = x > x0 + 2 && x < x1 - 2 && y > y0 + 2 && y < y1 - 2, near = x < x0 - 3 || x > x1 + 3 || y < y0 - 3 || y > y1 + 3;
        if (inBox) inside.push(l); else if (near) around.push(l);
      }
      const med = (v) => v.sort((p, q) => p - q)[Math.floor(v.length / 2)];
      return Math.abs(med(inside) / med(around) - 1);
    };
    const open = await contrast();
    a.state.camloop.closedLoop = true; a.state.camloop.loopGain = 0.35;
    for (let i = 0; i < 60; i++) { a.tick(performance.now()); await a.camloop.step(); }
    const closed = await contrast();
    a.state.camloop.closedLoop = false; a.camloop.reset(); a.state.radiometric.enabled = false;
    return { open, closed, response: a.radiometric.response };
  })()`, { timeout: 180000 });
  check('closed loop blends in an object whose colour was never measured', loop.closed < loop.open * T.loop, `brown paper vs surrounding oak: ${(loop.open * 100).toFixed(1)}% contrast open loop → ${(loop.closed * 100).toFixed(1)}% closed loop · measured response exponent ${loop.response.toFixed(3)}`);

  if (shots) {
    const programs = [['material-synth', { prompt: 'frost and moss' }], ['recess', {}], ['xray', {}], ['sunlight', {}], ['geometric', { mode: 'slice' }], ['organic', {}], ['presence', {}], ['test-pattern', {}]];
    for (const [id, params] of programs) {
      await evaluate(`(() => { const a = facade.app; a.state.view.testPattern = false; a.state.layers = []; const l = a.addLayer('${id}'); Object.assign(l.params, ${JSON.stringify(params)}); a.state.view.freezeGrowth = true; a.state.head.source = 'studio'; a.emit('layers'); })()`);
      await wait(1800);
      writeFileSync(join(OUT, `10-${id}.png`), await screenshot());
    }
  }
  const late = shaderErrors();
  check('no errors during the whole run', late.length === 0, late.slice(0, 3).map((l) => l.text.slice(0, 300)).join(' | '));
  writeFileSync(join(OUT, 'results.json'), JSON.stringify({ results, logs: logs.filter((l) => l.type !== 'log' && l.type !== 'debug').slice(0, 50) }, null, 2));
  page.close();
} catch (e) {
  console.error(e);
  failed++;
} finally {
  chrome.close(); server.kill();
}
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
