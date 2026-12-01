import { App } from './app.js';
import { UI } from './ui/ui.js';
import { Tour } from './tour.js';

const root = document.getElementById('app');
const canvas = document.getElementById('viewport');

function fail(msg) {
  document.body.classList.add('failed');
  root.querySelector('#stage').append(Object.assign(document.createElement('div'), { className: 'fatal', textContent: msg }));
}

try {
  const gl = document.createElement('canvas').getContext('webgl2');
  if (!gl) throw new Error('FACADE needs WebGL2. Try a current Chrome, Edge, Firefox or Safari.');
  const params = new URLSearchParams(location.search);
  const app = new App({ canvas, fresh: params.has('fresh') });
  const ui = new UI(app, root);
  const tour = new Tour(app, ui);
  ui.tour = tour;
  window.facade = { app, ui, tour }; // for the console and the end-to-end tests
  const want = params.get('tour');
  if (want === '1' || (want !== '0' && app.firstRun && !params.has('fresh'))) setTimeout(() => tour.run(), 900);
  const loop = (t) => {
    try { app.tick(t); ui.tick(); } catch (e) { console.error(e); app.log(`Render error: ${e.message}`, 'warn'); }
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
  app.log('Ready. The studio is a simulated room; switch the camera to a real webcam in Calibrate when you have hardware.');
} catch (e) {
  console.error(e);
  fail(e.message);
}
