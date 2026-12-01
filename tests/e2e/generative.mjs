// The generative loop, end to end: a real diffusion server on the GPU fed by
// projector-space depth + normals from the browser, frames projected back.
//   node tests/e2e/generative.mjs --python <venv python> [--backend diffusers|mock]
import { spawn } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchChrome, openPage } from './cdp.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const python = arg('--python', 'python'), backend = arg('--backend', 'diffusers'), WS = 8766, PORT = 8794;
mkdirSync(join(ROOT, 'docs/img'), { recursive: true });
const bridge = spawn(python, ['-u', '-m', 'facade_gen.server', '--backend', backend, '--port', String(WS)], { cwd: join(ROOT, 'python'), env: { ...process.env, PYTHONPATH: '.', HF_HUB_DISABLE_PROGRESS_BARS: '1' } });
let ready = false;
bridge.stdout.on('data', (d) => { if (/bridge on ws/.test(String(d))) ready = true; });
bridge.stderr.on('data', () => {});
for (let i = 0; i < 600 && !ready; i++) await new Promise((r) => setTimeout(r, 500));
if (!ready) { console.log('bridge did not start'); bridge.kill(); process.exit(1); }
console.log(`bridge up (${backend})`);
const server = spawn(process.execPath, [join(ROOT, 'tools/serve.mjs'), String(PORT)], { stdio: 'ignore' });
const chrome = await launchChrome({ port: 9345, width: 1600, height: 960 });
let ok = false;
try {
  const page = await openPage(chrome.port, `http://localhost:${PORT}/?fresh`);
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 960, deviceScaleFactor: 1, mobile: false });
  for (let i = 0; i < 100; i++) { if (await page.evaluate('!!window.facade').catch(() => false)) break; await new Promise((r) => setTimeout(r, 200)); }
  await page.evaluate(`(async () => { const a = facade.app; a.state.layers = []; a.state.view.testPattern = true; a.changed('all'); await a.sl.capture({ phase: true }); a.simulatePoseClicks(12); a.solvePose();
    a.state.view.testPattern = false; a.state.view.outlines = false; a.state.layers = []; a.addLayer('generative');
    Object.assign(a.state.generative, { url: 'ws://127.0.0.1:${WS}', prompt: 'weathered driftwood cabinet, bleached grain, salt crust, soft morning light, photorealistic', strength: 0.55, enabled: true });
    a.bridge.connect(); facade.ui.setView('split'); })()`, { timeout: 300000 });
  const t0 = Date.now();
  let st;
  while (Date.now() - t0 < 120000) {
    st = await page.evaluate(`({ status: facade.app.bridge.status, frames: facade.app.bridge.frames || 0, ms: facade.app.bridge.latencyMs || 0, has: facade.app.common.uHasGen.value })`);
    if (st.frames >= 25) break;
    await new Promise((r) => setTimeout(r, 1000));
  }
  console.log(`frames ${st.frames} · round trip ${st.ms.toFixed(0)} ms · status ${st.status}`);
  const buf = Buffer.from((await page.send('Page.captureScreenshot', { format: 'jpeg', quality: 84 })).data, 'base64');
  writeFileSync(join(ROOT, `docs/img/generative-${backend}.jpg`), buf);
  ok = st.frames >= 10 && st.has > 0.5;
  page.close();
} finally { chrome.close(); server.kill(); bridge.kill(); }
console.log(ok ? 'generative loop OK' : 'generative loop FAILED');
process.exit(ok ? 0 : 1);
