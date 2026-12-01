// Inputs: microphone spectrum, head tracking, sensor channels (WebSerial,
// WebMIDI, keys, sliders), sun + live weather.

import * as THREE from 'three';
import { OneEuroVec, OneEuro } from '../math/filters.js';
import { sunPosition, sunDirection, sunColor } from '../math/solar.js';
import { lookAtCV } from '../math/pose.js';

// ------------------------------------------------------------------ audio
export class AudioInput {
  constructor(app) {
    this.app = app; this.running = false;
    this.bins = new Uint8Array(256);
    this.tex = new THREE.DataTexture(this.bins, 256, 1, THREE.RedFormat, THREE.UnsignedByteType);
    this.tex.minFilter = this.tex.magFilter = THREE.LinearFilter; this.tex.needsUpdate = true;
    app.common.tSpectrum.value = this.tex;
    this.levels = [0, 0, 0, 0];
  }
  async start() {
    if (this.running) return;
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    this.ctx = new AudioContext();
    const src = this.ctx.createMediaStreamSource(stream);
    this.an = this.ctx.createAnalyser(); this.an.fftSize = 4096; this.an.smoothingTimeConstant = 0.75;
    src.connect(this.an);
    this.freq = new Float32Array(this.an.frequencyBinCount);
    this.stream = stream; this.running = true;
  }
  stop() { this.stream?.getTracks().forEach((t) => t.stop()); this.ctx?.close(); this.running = false; }
  update() {
    if (!this.running) return;
    this.an.getFloatFrequencyData(this.freq);
    const sr = this.ctx.sampleRate, N = this.freq.length, gain = this.app.state.audio.gain;
    const band = (lo, hi) => { let s = 0, n = 0; for (let i = Math.floor((lo / (sr / 2)) * N); i < Math.min(N, (hi / (sr / 2)) * N); i++) { s += 10 ** (this.freq[i] / 20); n++; } return n ? s / n : 0; };
    // 256 log-spaced bins from 30 Hz to 12 kHz
    for (let b = 0; b < 256; b++) {
      const f0 = 30 * (400 ** (b / 256)), f1 = 30 * (400 ** ((b + 1) / 256));
      const v = band(f0, Math.max(f1, f0 + sr / 2 / N));
      const db = 20 * Math.log10(v + 1e-9);
      this.bins[b] = Math.max(0, Math.min(255, ((db + 90) / 70) * 255 * gain));
    }
    this.tex.needsUpdate = true;
    const lv = [band(30, 12000), band(30, 160), band(160, 2000), band(2000, 10000)].map((v) => Math.min(1, Math.max(0, (20 * Math.log10(v + 1e-9) + 80) / 60) * gain));
    this.levels = this.levels.map((x, i) => x + (lv[i] - x) * 0.25);
    this.app.common.uAudio.value.set(...this.levels);
  }
}

// ------------------------------------------------------------------ head
const MP_VERSION = '0.10.14';
export class HeadTracker {
  constructor(app) { this.app = app; this.filter = new OneEuroVec(3, { minCutoff: 0.8, beta: 0.4 }); this.status = 'idle'; this.mouse = [0, 0]; }

  async startWebcam() {
    this.status = 'loading model…';
    const base = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MP_VERSION}`;
    const vision = await import(/* @vite-ignore */ `${base}/vision_bundle.mjs`);
    const files = await vision.FilesetResolver.forVisionTasks(`${base}/wasm`);
    this.landmarker = await vision.FaceLandmarker.createFromOptions(files, {
      baseOptions: { modelAssetPath: 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task', delegate: 'GPU' },
      runningMode: 'VIDEO', numFaces: 1,
    });
    const stream = await navigator.mediaDevices.getUserMedia({ video: { width: 640, height: 480 } });
    const v = document.createElement('video'); v.muted = true; v.playsInline = true; v.srcObject = stream; await v.play();
    this.video = v; this.stream = stream; this.status = 'tracking';
  }
  stopWebcam() { this.stream?.getTracks().forEach((t) => t.stop()); this.video = null; this.status = 'idle'; }

  update(t) {
    const st = this.app.state.head, eye = this.app.common.uEye.value;
    let target = st.eye;
    if (st.source === 'studio' && this.app.audienceCamera) target = this.app.audienceCamera.position.toArray();
    else if (st.source === 'mouse') target = [st.eye[0] + this.mouse[0] * 1.2, st.eye[1] - this.mouse[1] * 0.6, st.eye[2]];
    else if (st.source === 'webcam' && this.landmarker && this.video?.readyState >= 2) {
      const r = this.landmarker.detectForVideo(this.video, performance.now());
      const lm = r.faceLandmarks?.[0];
      if (lm) {
        const w = this.video.videoWidth, h = this.video.videoHeight;
        const a = lm[33], b = lm[263]; // outer eye corners
        const ipdPx = Math.hypot((a.x - b.x) * w, (a.y - b.y) * h);
        const hfov = (st.trackerHfov || 60) * Math.PI / 180;
        const f = w / (2 * Math.tan(hfov / 2));
        const Z = (f * 0.09) / Math.max(ipdPx, 1); // 90 mm outer-corner span (≈63 mm IPD)
        const u = ((a.x + b.x) / 2) * w, v = ((a.y + b.y) / 2) * h;
        const Xc = [(u - w / 2) / f * Z, (v - h / 2) / f * Z, Z];
        const tp = st.trackerPose || { pos: [0, 1.2, 2.4], target: [0, 1.2, 0] };
        const { R } = lookAtCV(tp.pos, tp.target);
        // world = Rᵀ·Xc + C
        target = [0, 1, 2].map((i) => R[0][i] * Xc[0] + R[1][i] * Xc[1] + R[2][i] * Xc[2] + tp.pos[i]);
        this.status = `tracking · ${Z.toFixed(2)} m`;
      } else this.status = 'no face';
    }
    const f = this.filter.filter(target, t);
    eye.set(...f);
  }
}

// ------------------------------------------------------------------ channels
export class Channels {
  constructor(app) {
    this.app = app; this.filters = app.state.channels.map(() => new OneEuro({ minCutoff: 2, beta: 0.5 }));
    this.raw = app.state.channels.map((c) => c.value);
    this.smooth = this.raw.slice();
    this.armed = this.raw.map(() => true); this.events = this.raw.map(() => -1);
    this.serial = null; this.midi = null; this.keys = new Set();
  }
  set(i, v) { this.raw[i] = Math.min(1, Math.max(0, v)); this.app.state.channels[i].value = this.raw[i]; }
  values() { return this.smooth; }

  update(t, dt) {
    const chans = this.app.state.channels;
    let changed = false;
    chans.forEach((c, i) => {
      if (c.source === 'key') { const held = this.keys.has(i); this.set(i, this.raw[i] + (held ? 1 : -1) * dt * 1.5); }
      const s = this.filters[i].filter(this.raw[i], t);
      if (Math.abs(s - this.smooth[i]) > 1e-4) changed = true;
      this.smooth[i] = s;
      if (this.armed[i] && s > c.threshold) { this.events[i] = t; this.armed[i] = false; }
      if (!this.armed[i] && s < c.threshold * 0.8) this.armed[i] = true;
    });
    const C = this.app.common;
    for (let i = 0; i < 8; i++) { C.uChan.value[i] = this.smooth[i] ?? 0; C.uChanEvent.value[i] = this.events[i] >= 0 ? t - this.events[i] : -1; }
    return changed;
  }

  /** WebSerial: one line per reading, "name:value" or comma-separated values (0..1 or 0..1023). */
  async connectSerial(baud = 115200) {
    const port = await navigator.serial.requestPort();
    await port.open({ baudRate: baud });
    this.serial = port;
    const decoder = new TextDecoderStream();
    port.readable.pipeTo(decoder.writable);
    const reader = decoder.readable.getReader();
    let buf = '';
    (async () => {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += value;
        let k;
        while ((k = buf.indexOf('\n')) >= 0) { this._line(buf.slice(0, k).trim()); buf = buf.slice(k + 1); }
      }
    })();
  }
  _line(line) {
    if (!line) return;
    const chans = this.app.state.channels;
    const norm = (v) => (v > 1.0001 ? v / 1023 : v);
    if (line.includes(':')) {
      for (const part of line.split(/[,;]/)) {
        const [name, val] = part.split(':'); const i = chans.findIndex((c) => c.name === name.trim());
        if (i >= 0 && chans[i].source === 'serial') this.set(i, norm(parseFloat(val)));
      }
    } else line.split(',').forEach((v, i) => { if (chans[i]?.source === 'serial') this.set(i, norm(parseFloat(v))); });
  }

  async connectMIDI() {
    const access = await navigator.requestMIDIAccess();
    for (const input of access.inputs.values()) input.onmidimessage = (e) => {
      const [status, cc, val] = e.data;
      if ((status & 0xf0) !== 0xb0) return;
      const chans = this.app.state.channels;
      chans.forEach((c, i) => { if (c.source === 'midi' && (c.cc ?? i + 1) === cc) this.set(i, val / 127); });
    };
    this.midi = access;
  }
}

// ------------------------------------------------------------------ sun
export class SunSky {
  constructor(app) { this.app = app; this.lastFetch = 0; this.info = null; }
  date() {
    const s = this.app.state.sun;
    if (s.timeMode === 'now') return new Date();
    const d = new Date(Date.UTC(new Date().getUTCFullYear(), 0, 1));
    d.setUTCDate(s.dayOfYear);
    const hourUTC = s.hour - s.lon / 15; // local solar time -> UTC
    d.setUTCHours(0, 0, 0, 0); d.setTime(d.getTime() + hourUTC * 3600e3);
    return d;
  }
  update(dt) {
    const s = this.app.state.sun, C = this.app.common;
    if (s.timeMode === 'timelapse') s.hour = (s.hour + dt * (s.speed || 0.5)) % 24;
    const pos = sunPosition(this.date(), s.lat, s.lon);
    this.info = pos;
    const dir = sunDirection(pos, s.north);
    C.uSunDir.value.set(...dir);
    C.uSunColor.value.set(...sunColor(pos.elevation));
    const day = Math.min(1, Math.max(0, (pos.elevation + 6) / 20));
    C.uSkyColor.value.set(0.08 + 0.25 * day, 0.1 + 0.3 * day, 0.16 + 0.42 * day);
    C.uCloud.value = s.cloud;
    const a = (s.windDir ?? 250) * Math.PI / 180;
    C.uWind.value.set(Math.sin(a) * s.wind, s.gust ?? 0, Math.cos(a) * s.wind);
    if (s.weather && performance.now() - this.lastFetch > 10 * 60e3) this.fetchWeather();
  }
  async fetchWeather() {
    this.lastFetch = performance.now();
    const s = this.app.state.sun;
    try {
      const url = `https://api.open-meteo.com/v1/forecast?latitude=${s.lat.toFixed(2)}&longitude=${s.lon.toFixed(2)}&current=wind_speed_10m,wind_direction_10m,wind_gusts_10m,cloud_cover&wind_speed_unit=ms`;
      const r = await fetch(url); const j = await r.json();
      const c = j.current;
      s.wind = c.wind_speed_10m; s.windDir = c.wind_direction_10m; s.cloud = c.cloud_cover / 100;
      s.gust = Math.min(1, Math.max(0, (c.wind_gusts_10m - c.wind_speed_10m) / 10));
      this.app.log(`Weather: wind ${s.wind.toFixed(1)} m/s, cloud ${(s.cloud * 100) | 0}%`);
    } catch (e) { this.app.log(`Weather fetch failed: ${e.message}`, 'warn'); }
  }
}
