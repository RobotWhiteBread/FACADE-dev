// Visual review: calibrate the studio, then capture each content program on the
// sideboard (studio pane crop) for a human eye. Output: tests/e2e/out/review-*.jpg
//   node tests/e2e/review.mjs [program ...]
import { spawn } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchChrome, openPage } from './cdp.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const OUT = join(ROOT, 'tests/e2e/out'); mkdirSync(OUT, { recursive: true });
const PORT = 8795;
const ALL = {
  caustics: {}, 'parallax-tiles': {}, audio: {}, 'world-grid': {}, 'drawer-light': { position: [0.26, 0.74, 0.2], intensity: 2.4 },
  appearance: { mode: 'erase seams' }, 'appearance-ripple': { mode: 'ripple' }, 'appearance-sag': { mode: 'sag' }, 'grain-follow': {}, organic: {}, media: {},
};
const pick = process.argv.slice(2);
const list = Object.entries(ALL).filter(([k]) => !pick.length || pick.includes(k));
const server = spawn(process.execPath, [join(ROOT, 'tools/serve.mjs'), String(PORT)], { stdio: 'ignore' });
const chrome = await launchChrome({ port: 9346, width: 1600, height: 960 });
try {
  const page = await openPage(chrome.port, `http://localhost:${PORT}/?fresh`);
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 960, deviceScaleFactor: 1, mobile: false });
  for (let i = 0; i < 100; i++) { if (await page.evaluate('!!window.facade').catch(() => false)) break; await new Promise((r) => setTimeout(r, 200)); }
  await page.evaluate(`(async () => { const a = facade.app; a.state.layers = []; a.state.view.testPattern = true; a.changed('all'); await a.sl.capture({ phase: true }); a.simulatePoseClicks(12); a.solvePose(); await a.radiometric.capture(); a.state.view.outlines = false; facade.ui.setView('studio'); })()`, { timeout: 600000 });
  for (const [key, params] of list) {
    const id = key.startsWith('appearance') ? 'appearance' : key;
    await page.evaluate(`(() => { const a = facade.app; a.state.view.testPattern = false; a.state.layers = []; const l = a.addLayer('${id}'); Object.assign(l.params, ${JSON.stringify(params)});
      a.state.radiometric.enabled = '${id}' === 'appearance'; a.state.head.source = 'studio';
      if ('${id}' === 'drawer-light') a.channels.set(0, 0.8); else a.channels.set(0, 0);
      a.emit('layers'); })()`);
    await new Promise((r) => setTimeout(r, 3000));
    const buf = Buffer.from((await page.send('Page.captureScreenshot', { format: 'jpeg', quality: 82, clip: { x: 380, y: 48, width: 1220, height: 886, scale: 0.75 } })).data, 'base64');
    writeFileSync(join(OUT, `review-${key}.jpg`), buf);
    console.log(`📸 ${key}`);
  }
  page.close();
} finally { chrome.close(); server.kill(); }
