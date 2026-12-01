import { testPattern, solid, worldGrid } from './calibration.js';
import { organic, geometric, audioField } from './generative.js';
import { materialSynth } from './materials.js';
import { recess, lenticular } from './illusion.js';
import { sunlight, caustics } from './calm.js';
import { xray, grainFollow } from './craft.js';
import { appearance, presence, generativeRemote, media, drawerLight } from './camera.js';

export const PROGRAMS = [
  testPattern, worldGrid, solid,
  organic, geometric, audioField, materialSynth, generativeRemote, media,
  recess, lenticular,
  sunlight, caustics,
  xray, grainFollow,
  appearance, presence,
  drawerLight,
];

export function createRegistry() {
  const map = new Map(PROGRAMS.map((p) => [p.id, p]));
  return {
    get: (id) => map.get(id),
    all: () => PROGRAMS,
    groups: () => [...new Set(PROGRAMS.map((p) => p.group))],
    defaults(id) {
      const p = map.get(id); if (!p) return {};
      return Object.fromEntries(Object.entries(p.params || {}).filter(([, d]) => d.type !== 'button').map(([k, d]) => [k, Array.isArray(d.value) ? d.value.slice() : d.value]));
    },
  };
}
