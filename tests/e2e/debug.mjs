// Ad-hoc debugging: node tests/e2e/debug.mjs "<js expression>" [shot.png]
import { spawn } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchChrome, openPage } from './cdp.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const OUT = join(ROOT, 'tests/e2e/out'); mkdirSync(OUT, { recursive: true });
const PORT = 8792;
const server = spawn(process.execPath, [join(ROOT, 'tools/serve.mjs'), String(PORT)], { stdio: 'ignore' });
const chrome = await launchChrome({ port: 9342 });
try {
  const page = await openPage(chrome.port, `http://localhost:${PORT}/?fresh`);
  for (let i = 0; i < 100; i++) { if (await page.evaluate('!!window.facade').catch(() => false)) break; await new Promise((r) => setTimeout(r, 200)); }
  await new Promise((r) => setTimeout(r, 1000));
  const exprs = process.argv.slice(2).filter((a) => !a.endsWith('.png'));
  for (const e of exprs) console.log(JSON.stringify(await page.evaluate(e, { timeout: 1100000 }), null, 1));
  const shot = process.argv.find((a) => a.endsWith('.png'));
  if (shot) { await new Promise((r) => setTimeout(r, 1500)); writeFileSync(join(OUT, shot), await page.screenshot()); }
  const errs = page.logs.filter((l) => l.type === 'error' || l.type === 'exception' || l.type === 'warning');
  if (errs.length) console.log('LOGS:', errs.slice(0, 8).map((l) => l.text.slice(0, 300)));
  page.close();
} finally { chrome.close(); server.kill(); }
