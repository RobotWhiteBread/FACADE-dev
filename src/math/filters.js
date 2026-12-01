// FACADE — signal filters for noisy inputs (head tracking, sensors).

/**
 * One Euro filter (Casiez, Roussel, Vogel 2012): a low-pass whose cutoff rises
 * with speed. Still when you are still (no jitter), responsive when you move
 * (low lag). The right default for any human-driven signal.
 */
export class OneEuro {
  constructor({ minCutoff = 1.0, beta = 0.02, dCutoff = 1.0 } = {}) {
    Object.assign(this, { minCutoff, beta, dCutoff });
    this.x = null; this.dx = 0; this.t = null;
  }
  static alpha(cutoff, dt) { const tau = 1 / (2 * Math.PI * cutoff); return 1 / (1 + tau / dt); }
  filter(value, tSeconds) {
    if (this.x === null) { this.x = value; this.t = tSeconds; return value; }
    const dt = Math.max(1e-4, tSeconds - this.t);
    this.t = tSeconds;
    const dxRaw = (value - this.x) / dt;
    this.dx += OneEuro.alpha(this.dCutoff, dt) * (dxRaw - this.dx);
    const cutoff = this.minCutoff + this.beta * Math.abs(this.dx);
    this.x += OneEuro.alpha(cutoff, dt) * (value - this.x);
    return this.x;
  }
  reset() { this.x = null; this.dx = 0; this.t = null; }
}

export class OneEuroVec {
  constructor(n, opts) { this.f = Array.from({ length: n }, () => new OneEuro(opts)); }
  filter(v, t) { return v.map((x, i) => this.f[i].filter(x, t)); }
  reset() { this.f.forEach((f) => f.reset()); }
}

/** Critically damped spring towards a target: smooth, no overshoot. */
export function smoothDamp(current, target, velocity, smoothTime, dt) {
  const omega = 2 / Math.max(1e-4, smoothTime);
  const x = omega * dt;
  const exp = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
  const change = current - target;
  const temp = (velocity + omega * change) * dt;
  const v = (velocity - omega * temp) * exp;
  return [target + (change + temp) * exp, v];
}
