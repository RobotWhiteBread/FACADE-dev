// FACADE — Euler–Bernoulli beam, for shelves.
//
// A shelf board resting on two supports is a simply supported beam. Put a
// load P at distance a from the left support (b = L − a) and the bending
// moment, deflection and surface stress at x are closed-form. Superpose for
// several loads plus the board's self-weight. Units: SI (m, N, Pa).

export const WOODS = {
  oak: { E: 11.0e9, density: 700, MOR: 97e6 },
  walnut: { E: 11.6e9, density: 610, MOR: 101e6 },
  maple: { E: 12.6e9, density: 705, MOR: 109e6 },
  pine: { E: 9.0e9, density: 500, MOR: 70e6 },
  plywood: { E: 7.0e9, density: 600, MOR: 40e6 },
  mdf: { E: 3.5e9, density: 750, MOR: 28e6 },
};

/** Second moment of area of a rectangular section b×h (m⁴). */
export const rectI = (b, h) => (b * h * h * h) / 12;

/**
 * Simply supported beam.
 *   L: span (m), E: Pa, I: m⁴, loads: [{ a, P }] (N at a m), w: self-weight N/m
 * Returns functions of x: moment M(x) (N·m), deflection y(x) (m, + is down).
 */
export function simplySupported({ L, E, I, loads = [], w = 0 }) {
  const EI = E * I;
  const M = (x) => {
    let m = (w * x * (L - x)) / 2;
    for (const { a, P } of loads) { const b = L - a; m += x <= a ? (P * b * x) / L : (P * a * (L - x)) / L; }
    return m;
  };
  const y = (x) => {
    let d = (w * x * (L ** 3 - 2 * L * x * x + x ** 3)) / (24 * EI);
    for (const { a, P } of loads) {
      const b = L - a;
      d += x <= a ? (P * b * x * (L * L - b * b - x * x)) / (6 * EI * L) : (P * a * (L - x) * (2 * L * x - x * x - a * a)) / (6 * EI * L);
    }
    return d;
  };
  return { M, y };
}

/** Bending stress at distance c from the neutral axis: σ = M·c / I. */
export const bendingStress = (M, c, I) => (M * c) / I;

/** Sample a shelf: arrays of moment, deflection and peak fibre stress along the span. */
export function shelfProfile({ span, depth, thickness, wood = 'oak', loads = [], samples = 64 }) {
  const mat = WOODS[wood] || WOODS.oak;
  const I = rectI(depth, thickness);
  const w = mat.density * 9.81 * depth * thickness;
  const beam = simplySupported({ L: span, E: mat.E, I, loads, w });
  const xs = [], M = [], y = [], sigma = [];
  for (let i = 0; i < samples; i++) {
    const x = (i / (samples - 1)) * span;
    const m = beam.M(x);
    xs.push(x); M.push(m); y.push(beam.y(x)); sigma.push(bendingStress(m, thickness / 2, I));
  }
  const peak = Math.max(...sigma.map(Math.abs));
  return { xs, M, y, sigma, peakStress: peak, utilisation: peak / mat.MOR, maxDeflection: Math.max(...y) };
}
