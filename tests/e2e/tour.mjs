// Runs the guided tour headlessly and captures one screenshot per scene into
// docs/img/ (used by the README). Also a smoke test of the whole tour.
//   node tests/e2e/tour.mjs
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchChrome, openPage } from './cdp.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const IMG = join(ROOT, 'docs/img'); mkdirSync(IMG, { recursive: true });
const PORT = 8793;
const server = spawn(process.execPath, [join(ROOT, 'tools/serve.mjs'), String(PORT)], { stdio: 'ignore' });
const chrome = await launchChrome({ port: 9343, width: 1600, height: 960 });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let errors = 0;
try {
  const page = await openPage(chrome.port, `http://localhost:${PORT}/?tour=1`);
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 960, deviceScaleFactor: 1, mobile: false });
  const shots = new Map();
  const names = { 'Structured light': 'tour-01-structured-light', 'Faces, found': 'tour-02-faces', 'A projector is a camera running backwards': 'tour-03-pose', 'Measuring the wood': 'tour-04-radiometric', 'Raw oak as a neutral screen': 'tour-04b-compensated', 'Material synthesiser': 'tour-05-material', 'Hollow, head-tracked': 'tour-06-hollow', 'Afternoon sun': 'tour-07-sun', 'Hidden craft': 'tour-08-xray', 'Presence': 'tour-09-presence', 'Hard geometry': 'tour-10-geometry', 'Follow the grain': 'tour-11-grain', 'Moving geometry': 'tour-12-drawer' };
  const t0 = Date.now();
  let last = '', since = 0, loops = 0;
  while (Date.now() - t0 < 420000) {
    const title = await page.evaluate(`document.querySelector('#caption .cap-title')?.textContent || ''`).catch(() => '');
    if (title !== last) { last = title; since = Date.now(); if (title === 'Structured light' && shots.size > 3) loops++; }
    const delay = { 'Structured light': 2500, 'Material synthesiser': 7000, 'Moving geometry': 5200, 'Hidden craft': 9000, 'Presence': 7000 }[title] ?? 4200;
    const key = `${title}`;
    if (names[title] && !shots.has(key) && Date.now() - since > delay) {
      const buf = Buffer.from((await page.send('Page.captureScreenshot', { format: 'jpeg', quality: 84 })).data, 'base64');
      writeFileSync(join(IMG, `${names[title]}.jpg`), buf);
      shots.set(key, true);
      console.log(`📸 ${names[title]} (${((Date.now() - t0) / 1000).toFixed(0)} s)`);
    }
    if (shots.size >= Object.keys(names).length || loops || shots.has('Moving geometry')) break;
    await wait(250);
  }
  const bad = page.logs.filter((l) => l.type === 'exception' || /Shader Error|ERROR/.test(l.text) || (l.type === 'warning' && /Tour:/.test(l.text)));
  errors = bad.length;
  if (bad.length) console.log('errors:', bad.slice(0, 5).map((l) => l.text.slice(0, 300)));
  console.log(`${shots.size} screenshots`);
  page.close();
} finally { chrome.close(); server.kill(); }
process.exit(errors ? 1 : 0);
