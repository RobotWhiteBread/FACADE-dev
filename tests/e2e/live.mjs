// Smoke-test a deployed copy: node tests/e2e/live.mjs https://robotwhitebread.github.io/FACADE-dev/
import { launchChrome, openPage } from './cdp.mjs';

const url = process.argv[2] || 'https://robotwhitebread.github.io/FACADE-dev/';
const chrome = await launchChrome({ port: 9344 });
let ok = false;
try {
  const page = await openPage(chrome.port, `${url}${url.includes('?') ? '&' : '?'}tour=1`);
  for (let i = 0; i < 150; i++) { if (await page.evaluate('!!window.facade').catch(() => false)) break; await new Promise((r) => setTimeout(r, 200)); }
  // let the tour run through structured light and face detection
  for (let i = 0; i < 120; i++) {
    const t = await page.evaluate(`document.querySelector('#caption .cap-title')?.textContent || ''`).catch(() => '');
    if (/camera running backwards|Measuring|Material/.test(t)) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  const state = await page.evaluate(`({ surfaces: facade.app.state.surfaces.length, decoded: facade.app.sl.result?.validCount ?? 0, caption: document.querySelector('#caption .cap-title')?.textContent })`);
  const errs = page.logs.filter((l) => l.type === 'exception' || /Shader Error|ERROR/.test(l.text));
  console.log(JSON.stringify(state), errs.length ? `errors: ${errs.slice(0, 3).map((e) => e.text.slice(0, 200)).join(' | ')}` : 'no errors');
  ok = state.decoded > 50000 && state.surfaces >= 3 && !errs.length;
  page.close();
} finally { chrome.close(); }
console.log(ok ? 'live site OK' : 'live site FAILED');
process.exit(ok ? 0 : 1);
