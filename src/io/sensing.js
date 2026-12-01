// Pure sensing helpers (no DOM, no three.js): unit-tested in node.
import { lookAtCV } from '../math/pose.js';

/**
 * Eye position in the world from two face landmarks (the outer eye corners,
 * normalised image coords as MediaPipe gives them). Distance comes from the
 * corners' pixel span — about 90 mm on an adult face — through the pinhole
 * relation Z = f·span/px; position from the midpoint's ray; world from the
 * tracking camera's pose. Accurate to a few cm at 2 m: plenty for parallax.
 */
export function eyeFromLandmarks(a, b, w, h, hfovDeg, trackerPose, span = 0.09) {
  const ipdPx = Math.hypot((a.x - b.x) * w, (a.y - b.y) * h);
  const f = w / (2 * Math.tan((hfovDeg * Math.PI) / 360));
  const Z = (f * span) / Math.max(ipdPx, 1);
  const u = ((a.x + b.x) / 2) * w, v = ((a.y + b.y) / 2) * h;
  const Xc = [((u - w / 2) / f) * Z, ((v - h / 2) / f) * Z, Z];
  const { R } = lookAtCV(trackerPose.pos, trackerPose.target);
  const world = [0, 1, 2].map((i) => R[0][i] * Xc[0] + R[1][i] * Xc[1] + R[2][i] * Xc[2] + trackerPose.pos[i]);
  return { world, distance: Z };
}

/** Parse one serial line into channel values: "name:value,…" or "v0,v1,…" (0..1 or 0..1023). */
export function parseSensorLine(line, names) {
  const out = {};
  if (!line || line.startsWith('#')) return out;
  const norm = (v) => (v > 1.0001 ? v / 1023 : v);
  if (line.includes(':')) {
    for (const part of line.split(/[,;]/)) {
      const [name, val] = part.split(':'); const i = names.indexOf((name || '').trim());
      const v = parseFloat(val);
      if (i >= 0 && Number.isFinite(v)) out[i] = Math.min(1, Math.max(0, norm(v)));
    }
  } else line.split(',').forEach((v, i) => { const x = parseFloat(v); if (Number.isFinite(x) && i < names.length) out[i] = Math.min(1, Math.max(0, norm(x))); });
  return out;
}
