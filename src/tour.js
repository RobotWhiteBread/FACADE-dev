// The guided tour: on a first visit FACADE calibrates the virtual studio in
// front of you, then cycles through what the rig can do. Any click on the
// stage or the panel hands control back.

import { h } from './ui/dom.js';

const CANCEL = Symbol('cancel');

export class Tour {
  constructor(app, ui) {
    this.app = app; this.ui = ui; this.active = false;
    this.el = h('div', { id: 'caption', class: 'hidden' });
    ui.root.querySelector('#stage').append(this.el);
    const stop = (e) => { if (this.active && !this.el.contains(e.target)) this.cancel(); };
    ui.root.querySelector('#stage').addEventListener('pointerdown', stop, true);
    ui.root.querySelector('#side').addEventListener('pointerdown', stop, true);
    window.addEventListener('keydown', (e) => { if (this.active && e.key !== 'Shift') this.cancel(); });
  }

  caption(step, title, text, total) {
    this.el.className = '';
    this.el.replaceChildren(
      h('div', { class: 'cap-step' }, `${step} / ${total}`),
      h('div', { class: 'cap-title' }, title),
      h('div', { class: 'cap-text' }, text),
      h('div', { class: 'cap-actions' }, h('button', { class: 'btn ghost', onclick: () => this.cancel() }, 'Take the controls')),
    );
  }

  sleep(ms) { return new Promise((res, rej) => { const t = setTimeout(res, ms); this._rej = () => { clearTimeout(t); rej(CANCEL); }; }); }
  check() { if (!this.active) throw CANCEL; }

  cancel() {
    if (!this.active) return;
    this.active = false; this._rej?.();
    this.el.className = 'hidden';
    this.app.state.view.freezeGrowth = false;
    this.app.state.view.outlines = true;
    this.ui.viewport.autoOrbit = false;
    this.app.log('Tour stopped — everything is live; explore the tabs on the left.');
    this.ui.render();
  }

  layer(program, params = {}, extra = {}) {
    const a = this.app;
    a.state.layers = [];
    const l = a.addLayer(program);
    Object.assign(l.params, params, {});
    Object.assign(l, extra);
    a.state.view.testPattern = false;
    a.emit('layers');
    return l;
  }

  async run() {
    if (this.active) return;
    this.active = true;
    const a = this.app, st = a.state, ui = this.ui;
    const N = 12;
    try {
      ui.setView('split');
      st.sim.enabled = true;
      if (st.sim.object !== 'cabinet') { st.sim.object = 'cabinet'; a.studio.rebuildObject(); }
      st.model.source = 'cabinet'; a.loadModel();
      st.sim.props = []; a.studio.rebuildProps();
      st.surfaces = []; st.layers = []; st.mapping.mode = 'quads'; st.model.pose = null; st.model.points = [];
      st.view.testPattern = true; a.applyPose(); a.changed('all');
      ui.viewport.autoOrbit = true;

      this.caption(1, 'Structured light', 'The projector throws 46 Gray-code and phase-shifted stripe frames at an uncalibrated sideboard while a webcam films each one. Every camera pixel reads off a binary number: which projector pixel lights it.', N);
      await this.sleep(400); this.check();
      await a.sl.capture({ phase: true, period: 16, steps: 6 });
      this.check();

      this.caption(2, 'Faces, found', 'Every flat face induces its own camera→projector homography. Sequential RANSAC pulls them apart; corners are fitted to each face\'s outline in the camera image and mapped into projector pixels. Fold infers their 3D layout.', N);
      const { planes, rejected } = a.sl.detectPlanes({ maxPlanes: 6 });
      a.sl.lastPlanes = [...planes, ...rejected];
      a.applyDetectedPlanes(planes, { fold: true, referenceWidth: 1.22 });
      st.view.testPattern = true; ui.render();
      await this.sleep(5000);

      this.caption(3, 'A projector is a camera running backwards', 'Twelve corners of the 3D model are clicked in the camera image. DLT then Levenberg–Marquardt solve the projector\'s lens and pose; the model is rendered from the projector\'s eye so every recess and bevel lands on its twin.', N);
      a.simulatePoseClicks(12); const sol = a.solvePose();
      const rep = a.truthReport();
      this.caption(3, 'A projector is a camera running backwards', `Solved from 12 clicks: fit ${sol.rms.toFixed(2)} px RMS. Against the studio's ground truth every model corner lands within ${rep.poseRms.toFixed(2)} px RMS; the projector centre is off by ${rep.centreErrMm.toFixed(1)} mm.`, N);
      st.view.testPattern = true; ui.render();
      await this.sleep(6000);

      this.caption(4, 'Measuring the wood', 'Black and white frames measure how much light each projector pixel gets back: the grain, the knots, the falloff. That map lets content cancel the wood — or follow it.', N);
      a._radBusy = true; await a.radiometric.capture(); a._radBusy = false; this.check();
      st.radiometric.enabled = true; st.radiometric.strength = 0.85;
      this.layer('solid', { level: 0.55, color: '#d8d4cc' });
      await this.sleep(2500);
      st.radiometric.enabled = false; await this.sleep(1800); st.radiometric.enabled = true;
      this.caption(4, 'Raw oak as a neutral screen', 'Compensation on, off, on: dividing out the measured grain makes figured oak behave like matte white board.', N);
      await this.sleep(3500);

      const scenes = [
        [5, 'Material synthesiser', '"slowly frost over": frost nucleates on the real edges and creases and spreads inward. No neural network: shaders conditioned on the object\'s geometry (occlusion, convexity, creases, up-facing faces).', () => this.layer('material-synth', { prompt: 'slowly frost over' }), 12000],
        [5, 'Material synthesiser', '"moss creeping into the recesses": the moss competes for territory, winning where the occlusion is deep.', () => { st.layers[0].params.prompt = 'frost and moss creeping into the recesses'; }, 9000],
        [6, 'Hollow, head-tracked', 'Each drawer front becomes a lit cavity, ray-traced per pixel from the viewer\'s eye. The orbiting studio camera is the tracked viewer: the parallax holds from every angle.', () => { st.radiometric.enabled = false; st.head.source = 'studio'; this.layer('recess', { sphere: true, depth: 0.32 }); }, 12000],
        [7, 'Afternoon sun', 'Sun at its true angle for 51.5°N on a July afternoon (NOAA algorithm), through a window and swaying leaves; the cabinet\'s own lips shadow the shelf. With live weather on, the leaves move with the real wind.', () => { st.sun.timeMode = 'timelapse'; st.sun.hour = 14.5; st.sun.speed = 0.35; this.layer('sunlight', { leaves: 0.5 }); }, 12000],
        [8, 'Hidden craft', 'Dovetails behind the drawer fronts, dados and dowels, traced from the solved pose. Books placed on the shelf are found by the camera and become loads: the shelf\'s bending stress updates from beam theory.', async () => {
          st.sun.timeMode = 'fixed';
          const b = a.studio.object.spec.bay; st.sim.props = [{ type: 'books', pos: [(b.x0 + b.x1) / 2, b.shelfY + 0.0095, 0] }, { type: 'mug', pos: [0.3, 0.8, 0.05] }]; a.studio.rebuildProps();
          st.camloop.sceneAware = true; st.camloop.sensitivity = 0.15;
          this.layer('xray', { stressRef: 0.4 });
        }, 13000],
        [9, 'Presence', 'Nothing in the furniture is wired: the camera compares what it sees with what the projection predicts. The mug and books are left dark, cast virtual shadows, and ripples spread from them.', () => this.layer('presence'), 10000],
        [10, 'Hard geometry', 'A plane sweeps through the object; its intersection with every face is one continuous line. Any calibration error would show as a kink at the corners.', () => { st.camloop.sceneAware = false; a.camloop.reset(); st.sim.props = []; a.studio.rebuildProps(); this.layer('geometric', { mode: 'slice' }); }, 10000],
        [11, 'Follow the grain', 'Pulses of light travel along the dark grain lines the camera actually measured on this board, not a procedural guess.', () => this.layer('grain-follow'), 9000],
        [12, 'Moving geometry', 'The top drawer is on sensor channel 1 (a Hall-effect sensor in hardware/). The model\'s drawer moves with it, so the mapping stays locked, and opening it spills warm light.', () => { this.layer('organic', { level: 0.28, speed: 0.05 }); const sp = a.addLayer('drawer-light'); Object.assign(sp.params, { channel: 0, position: [0.26, 0.74, 0.2], intensity: 2.4, reach: 0.45, ambient: 0.0, kelvin: 2600 }); sp.blend = 'add'; a.emit('layers'); this.drawer = true; }, 12000],
      ];
      st.view.outlines = false;
      for (let loop = 0; this.active; loop++) {
        for (const [i, title, text, setup, ms] of scenes) {
          this.check();
          this.drawer = false; a.channels.set(0, 0);
          await setup();
          st.view.freezeGrowth = false;
          this.caption(i, title, text, N);
          ui.render();
          const t0 = performance.now();
          while (performance.now() - t0 < ms) {
            if (this.drawer) a.channels.set(0, 0.5 - 0.5 * Math.cos(((performance.now() - t0) / 4000) * Math.PI * 2));
            await this.sleep(50);
          }
        }
        a.channels.set(0, 0);
      }
    } catch (e) {
      if (e !== CANCEL) { console.error(e); a.log(`Tour: ${e.message}`, 'warn'); this.cancel(); }
    } finally {
      a._radBusy = false;
    }
  }
}
