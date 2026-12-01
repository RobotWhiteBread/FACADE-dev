// Half-float data textures: linearly filterable everywhere in WebGL2 (32-bit
// float filtering needs an extension that some GPUs lack).
import * as THREE from 'three';

export function halfTexture(w, h, fill = 0) {
  const data = new Uint16Array(w * h * 4).fill(THREE.DataUtils.toHalfFloat(fill));
  const t = new THREE.DataTexture(data, w, h, THREE.RGBAFormat, THREE.HalfFloatType);
  t.minFilter = t.magFilter = THREE.LinearFilter; t.flipY = false; t.needsUpdate = true;
  return t;
}

export function writeHalf(tex, f32) {
  const d = tex.image.data, toH = THREE.DataUtils.toHalfFloat;
  for (let i = 0; i < f32.length; i++) d[i] = toH(f32[i]);
  tex.needsUpdate = true;
  return tex;
}

export function halfFrom(f32, w, h) { return writeHalf(halfTexture(w, h), f32); }
