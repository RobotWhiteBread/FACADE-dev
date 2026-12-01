// Camera sources. The virtual webcam in the studio and a real USB webcam
// present the same interface, so every calibration routine runs on either.

import * as THREE from 'three';

export class SimCamera {
  constructor(app) { this.app = app; this.isSim = true; this.label = 'Virtual webcam (studio)'; }
  get ready() { return true; }
  async grabPattern(frame) {
    this.app.showPattern(frame);
    // a camera with latency L only delivers the pattern on the (L+1)-th capture after it is shown
    for (let k = 0; k < this.app.studio.cameraLatency; k++) { this.app.renderSimSync(); this.app.studio.captureCamera(this.app.renderer); }
    this.app.renderSimSync();
    return this.app.studio.captureCamera(this.app.renderer, { read: true });
  }
  async endPatterns() { this.app.showPattern(null); }
  async grabLive() { return this.app.studio.captureCamera(this.app.renderer, { read: true }); }
  texture() { return this.app.studio.camOut?.texture || null; }
  size() { const c = this.app.state.sim.camera; return { width: c.width, height: c.height }; }
  stop() {}
}

export class WebCamera {
  constructor(app) { this.app = app; this.isSim = false; this.label = 'Webcam'; this.video = null; this.settleMs = 120; }
  get ready() { return !!this.video && this.video.readyState >= 2; }

  static async list() {
    try { const d = await navigator.mediaDevices.enumerateDevices(); return d.filter((x) => x.kind === 'videoinput'); } catch { return []; }
  }

  async start({ deviceId = null, width = 1280, height = 720 } = {}) {
    this.stop();
    const stream = await navigator.mediaDevices.getUserMedia({ video: { deviceId: deviceId ? { exact: deviceId } : undefined, width: { ideal: width }, height: { ideal: height }, frameRate: { ideal: 30 } }, audio: false });
    this.stream = stream;
    const v = document.createElement('video');
    v.muted = true; v.playsInline = true; v.srcObject = stream;
    await v.play();
    this.video = v;
    this.label = stream.getVideoTracks()[0]?.label || 'Webcam';
    this.canvas = document.createElement('canvas');
    this.canvas.width = v.videoWidth; this.canvas.height = v.videoHeight;
    this.ctx = this.canvas.getContext('2d', { willReadFrequently: true });
    this.tex = new THREE.VideoTexture(v); this.tex.colorSpace = THREE.NoColorSpace;
    return { width: v.videoWidth, height: v.videoHeight };
  }

  /** Structured light needs a stable exposure: try to lock it once the scene is lit. */
  async lockExposure() {
    const track = this.stream?.getVideoTracks()[0];
    if (!track?.getCapabilities) return false;
    const caps = track.getCapabilities();
    const adv = {};
    if (caps.exposureMode?.includes('manual')) adv.exposureMode = 'manual';
    if (caps.whiteBalanceMode?.includes('manual')) adv.whiteBalanceMode = 'manual';
    if (caps.focusMode?.includes('manual')) adv.focusMode = 'manual';
    try { await track.applyConstraints({ advanced: [adv] }); return true; } catch { return false; }
  }

  nextFrame() {
    const v = this.video;
    return new Promise((res) => (v.requestVideoFrameCallback ? v.requestVideoFrameCallback(() => res()) : setTimeout(res, 40)));
  }

  read() {
    const v = this.video, w = v.videoWidth, h = v.videoHeight;
    if (this.canvas.width !== w) { this.canvas.width = w; this.canvas.height = h; }
    this.ctx.drawImage(v, 0, 0, w, h);
    const id = this.ctx.getImageData(0, 0, w, h);
    return { width: w, height: h, data: id.data };
  }

  async grabPattern(frame) {
    this.app.showPattern(frame);
    await this.app.waitFrames(2);
    await new Promise((r) => setTimeout(r, this.settleMs));
    await this.nextFrame(); await this.nextFrame();
    return this.read();
  }
  async endPatterns() { this.app.showPattern(null); }
  async grabLive() { return this.ready ? this.read() : null; }
  texture() { return this.tex || null; }
  size() { return { width: this.video?.videoWidth || 0, height: this.video?.videoHeight || 0 }; }
  stop() { this.stream?.getTracks().forEach((t) => t.stop()); this.video = null; this.tex?.dispose(); this.tex = null; }
}
