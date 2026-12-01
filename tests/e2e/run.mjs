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

  // quads: auto-detect the faces of a white box (clean corners = crisp ground truth)
  await evaluate(`(() => { const a = facade.app; a.state.sim.object = 'box'; a.studio.rebuildObject(); a.state.model.source = 'box'; a.loadModel(); a.state.layers = []; a.state.view.testPattern = true; a.state.surfaces = []; a.changed('all'); })()`);
  const slBox = await evaluate(`facade.app.sl.capture({ phase: true, period: 16, steps: 6 }).then(r => ({ valid: r.validCount, frames: r.plan.frames.length, ms: r.ms }))`, { timeout: 300000 });
  check('structured light decodes (box)', slBox.valid > 30000, `${slBox.valid} px, ${slBox.frames} frames, ${(slBox.ms / 1000).toFixed(1)} s`);
  const det = await evaluate(`(() => { const a = facade.app; const { planes, rejected } = a.sl.detectPlanes({ maxPlanes: 6 }); a.sl.lastPlanes = [...planes, ...rejected]; a.applyDetectedPlanes(planes, { fold: true, referenceWidth: 0.6 }); return { n: planes.length, bg: rejected.length }; })()`);
  check('box faces detected automatically', det.n >= 2, `${det.n} faces, ${det.bg} background planes rejected`);
  await wait(800);
  const rep1 = await evaluate('facade.app.truthReport()');
  check('auto-detected quad corners match ground truth', rep1.quadRms !== undefined && rep1.quadRms < 2.0, `${rep1.quadRms?.toFixed(3)} px RMS over ${rep1.quadCorners} corners`);
  if (shots) { await evaluate(`facade.ui.setView('split')`); await wait(800); writeFileSync(join(OUT, '02-box-faces.png'), await screenshot()); }

  // the sideboard: recesses and overhangs, so calibrate a projector pose against its 3D model
  await evaluate(`(() => { const a = facade.app; a.state.sim.object = 'cabinet'; a.studio.rebuildObject(); a.state.model.source = 'cabinet'; a.loadModel(); a.state.surfaces = []; a.changed('all'); })()`);
  const sl = await evaluate(`facade.app.sl.capture({ phase: true, period: 16, steps: 6 }).then(r => ({ valid: r.validCount, frames: r.plan.frames.length, ms: r.ms }))`, { timeout: 300000 });
  check('structured light decodes (sideboard)', sl.valid > 50000, `${sl.valid} px, ${sl.frames} frames, ${(sl.ms / 1000).toFixed(1)} s`);
  const det2 = await evaluate(`(() => { const a = facade.app; const { planes } = a.sl.detectPlanes({ maxPlanes: 6 }); a.sl.lastPlanes = planes; return planes.length; })()`);
  check('sideboard planes found (front, top, shelf, bay…)', det2 >= 4, `${det2} planes`);
  const pose = await evaluate(`(() => { const a = facade.app; a.simulatePoseClicks(12); const s = a.solvePose(); return { rms: s.rms, method: s.method }; })()`);
  await wait(500);
  const rep2 = await evaluate('facade.app.truthReport()');
  check('projector pose solves from camera clicks', pose.rms < 1.0, `fit RMS ${pose.rms.toFixed(3)} px (${pose.method})`);
  check('pose matches ground truth', rep2.poseRms < 1.5, `all model corners ${rep2.poseRms.toFixed(3)} px RMS, centre off ${rep2.centreErrMm.toFixed(1)} mm, focal ${rep2.focalErrPct.toFixed(2)}%`);

  const human = await evaluate(`(() => { const a = facade.app; const keep = JSON.stringify(a.state.model); a.simulatePoseClicks(12, { human: true }); const s = a.solvePose(); const r = a.truthReport(); a.state.model = JSON.parse(keep); a.applyPose(); a.changed('gbuffer'); return { rms: s.rms, truth: r.poseRms }; })()`);
  check('pose from plain corner clicks (no face hints)', human.truth < 2.0, `fit ${human.rms.toFixed(3)} px, truth ${human.truth.toFixed(3)} px RMS`);

  const rad = await evaluate(`facade.app.radiometric.capture().then(s => s)`, { timeout: 120000 });
  check('radiometric capture', rad.count > 1000 && rad.p95 > rad.p05, `gain spread ${(rad.p95 / rad.p05).toFixed(2)}× (p5 ${rad.p05.toFixed(3)}, p95 ${rad.p95.toFixed(3)})`);

  // compensation actually flattens the wood: compare camera-measured uniformity with/without
  const flat = await evaluate(`(async () => {
    const a = facade.app; a.state.view.testPattern = false; a.state.layers = []; a.addLayer('solid', { level: 0.5 });
    a.state.layers[0].params.level = 0.5; a.state.mapping.mode = 'model';
    a.changed('gbuffer');
    const measure = async () => {
      for (let i = 0; i < 3; i++) { a.tick(performance.now()); await new Promise(r => setTimeout(r, 30)); }
      const img = await a.camera.grabLive();
      const { warpToProjector } = await import('./src/calib/radiometric.js');
      const w = warpToProjector(img, a.sl.lut);
      const K = a.radiometric.K; const v = [];
      for (let i = 0; i < w.length / 4; i++) if (a.sl.lut.coverage[i] > 0 && K[i*4+3] > 0) v.push(0.2126*w[i*4] + 0.7152*w[i*4+1] + 0.0722*w[i*4+2]);
      v.sort((x, y) => x - y); const q = (p) => v[Math.floor(p * (v.length - 1))];
      return q(0.9) / Math.max(1e-4, q(0.1));
    };
    a.state.radiometric.enabled = false; const off = await measure();
    a.state.radiometric.enabled = true; a.state.radiometric.strength = 1; a.radiometric.setPercentile(0.08); const on = await measure();
    return { off, on };
  })()`, { timeout: 120000 });
  check('radiometric compensation flattens the surface', flat.on < flat.off * 0.85, `p90/p10 brightness ratio ${flat.off.toFixed(2)} → ${flat.on.toFixed(2)}`);

  // scene awareness: drop books on the shelf, see them detected
  const aware = await evaluate(`(async () => {
    const a = facade.app; a.state.radiometric.enabled = false; a.state.layers = []; a.addLayer('solid'); a.state.layers[0].params.level = 0.55;
    a.state.camloop.sceneAware = true; a.state.camloop.sensitivity = 0.15;
    for (let i = 0; i < 20; i++) { a.tick(performance.now()); await a.camloop.step(); }
    const before = a.camloop.blobs.length;
    const b = a.studio.object.spec.bay; a.state.sim.props = [{ type: 'books', pos: [(b.x0 + b.x1) / 2, b.shelfY + 0.0095, 0] }, { type: 'mug', pos: [0.25, 0.8, 0.05] }]; a.studio.rebuildProps();
    for (let i = 0; i < 40; i++) { a.tick(performance.now()); await a.camloop.step(); }
    return { before, after: a.camloop.blobs.length, blobs: a.camloop.blobs.map(b => [Math.round(b.x), Math.round(b.y), Math.round(b.area)]) };
  })()`, { timeout: 120000 });
  check('scene awareness finds placed objects', aware.before === 0 && aware.after >= 1, `before ${aware.before}, after ${aware.after}: ${JSON.stringify(aware.blobs)}`);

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
