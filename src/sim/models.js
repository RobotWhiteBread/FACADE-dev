// FACADE — procedural objects. The same model serves twice: as the physical
// object in the virtual studio (with real-looking wood), and as the 3D model
// you calibrate the projector against (the "reconstruction" of the piece).
// A sideboard built the way a furniture maker would: real board thicknesses,
// grain directions, and the joinery hidden inside it.

import * as THREE from 'three';

const T = 0.019; // board thickness

export const KIND = { visible: 0, dovetail: 1, tenon: 2, dowel: 3, screw: 4 };

function board(name, size, pos, grain, extra = {}) {
  return { name, size, pos, grain, kind: 'board', ...extra };
}

/** Parametric sideboard description (pure data, metres). */
export function cabinetSpec({ W = 1.2, H = 0.8, D = 0.42, plinth = 0.07, divider = -0.08, wood = 'oak' } = {}) {
  const parts = [];
  const zF = D / 2, zB = -D / 2;
  const innerB = plinth + T, innerT = H - T;
  const xL = -W / 2, xR = W / 2;
  parts.push(board('top', [W + 0.03, T, D + 0.02], [0, H - T / 2, 0.01], [1, 0, 0], { panelFace: 'top', beam: { axis: [1, 0, 0], up: [0, 1, 0], supports: [xL + T, xR - T] } }));
  parts.push(board('side-left', [T, H - T, D], [xL + T / 2, (H - T) / 2, 0], [0, 1, 0], { panelFace: 'left' }));
  parts.push(board('side-right', [T, H - T, D], [xR - T / 2, (H - T) / 2, 0], [0, 1, 0], { panelFace: 'right' }));
  parts.push(board('bottom', [W - 2 * T, T, D - 0.01], [0, plinth + T / 2, -0.005], [1, 0, 0]));
  parts.push(board('back', [W - 2 * T, H - T - plinth, 0.006], [0, plinth + (H - T - plinth) / 2, zB + 0.003], [0, 1, 0]));
  parts.push(board('plinth', [W - 2 * T, plinth, T], [0, plinth / 2, zF - 0.045], [1, 0, 0], { panelFace: 'front' }));
  parts.push(board('divider', [T, innerT - innerB, D - 0.012], [divider, (innerB + innerT) / 2, -0.006], [0, 1, 0]));
  // open bay with a shelf (a beam we can load)
  const bayL = xL + T, bayR = divider - T / 2;
  const shelfY = innerB + (innerT - innerB) * 0.48;
  parts.push(board('shelf', [bayR - bayL, T, D - 0.04], [(bayL + bayR) / 2, shelfY, -0.01], [1, 0, 0], { beam: { axis: [1, 0, 0], up: [0, 1, 0], supports: [bayL, bayR] } }));
  // drawer bank: two drawers
  const dL = divider + T / 2 + 0.002, dR = xR - T - 0.002;
  const dH = (innerT - innerB) / 2;
  [0, 1].forEach((k) => {
    const y0 = innerT - (k + 1) * dH + 0.002, y1 = innerT - k * dH - 0.002;
    const rig = { channel: k, axis: [0, 0, 1], travel: 0.3 };
    parts.push(board(`drawer-${k + 1}-front`, [dR - dL, y1 - y0, T], [(dL + dR) / 2, (y0 + y1) / 2, zF - T / 2], [1, 0, 0], { rig, panelFace: 'front' }));
    parts.push(board(`drawer-${k + 1}-knob`, [0.05, 0.016, 0.022], [(dL + dR) / 2, (y0 + y1) / 2, zF + 0.011], [1, 0, 0], { rig, color: '#2a2320', small: true }));
    const bw = dR - dL - 0.03, bh = y1 - y0 - 0.03, bd = D - 0.06;
    parts.push(board(`drawer-${k + 1}-side-l`, [0.012, bh, bd], [dL + 0.015 + 0.006, y0 + 0.008 + bh / 2, zF - T - bd / 2], [0, 0, 1], { rig, color: '#d9c3a0' }));
    parts.push(board(`drawer-${k + 1}-side-r`, [0.012, bh, bd], [dR - 0.015 - 0.006, y0 + 0.008 + bh / 2, zF - T - bd / 2], [0, 0, 1], { rig, color: '#d9c3a0' }));
    parts.push(board(`drawer-${k + 1}-bottom`, [bw, 0.006, bd], [(dL + dR) / 2, y0 + 0.011, zF - T - bd / 2], [1, 0, 0], { rig, color: '#cdb994' }));
    // half-blind dovetails hidden in the drawer front, three per side
    for (const side of [-1, 1]) for (let j = 0; j < 3; j++) {
      const yy = y0 + 0.014 + (j + 0.5) * (bh / 3);
      parts.push({ name: `dovetail-${k}-${side}-${j}`, kind: 'hidden', hiddenKind: KIND.dovetail, shape: 'dovetail', size: [0.016, bh / 3 * 0.55, 0.012], pos: [side < 0 ? dL + 0.021 : dR - 0.021, yy, zF - 0.012], flip: side > 0, rig });
    }
  });
  // housing dados for the shelf ends, dowels joining top to sides, screws in the back
  parts.push({ name: 'dado-l', kind: 'hidden', hiddenKind: KIND.tenon, size: [0.008, T, D - 0.04], pos: [bayL - 0.004, shelfY, -0.01] });
  parts.push({ name: 'dado-r', kind: 'hidden', hiddenKind: KIND.tenon, size: [0.008, T, D - 0.04], pos: [bayR + 0.004, shelfY, -0.01] });
  for (const x of [xL + T / 2, divider, xR - T / 2]) for (const z of [-D / 3, D / 3]) parts.push({ name: `dowel-${x.toFixed(2)}-${z.toFixed(2)}`, kind: 'hidden', hiddenKind: KIND.dowel, shape: 'cyl', size: [0.004, 0.04, 0.004], pos: [x, H - T, z] });
  for (const x of [-0.4, 0, 0.4]) for (const y of [plinth + 0.1, H - 0.1]) parts.push({ name: `screw-${x}-${y.toFixed(2)}`, kind: 'hidden', hiddenKind: KIND.screw, shape: 'cyl', size: [0.0025, 0.03, 0.0025], pos: [x, y, zB + 0.012], rot: [Math.PI / 2, 0, 0] });
  return { kind: 'cabinet', W, H, D, wood, parts, bay: { x0: bayL, x1: bayR, y0: innerB, y1: innerT, shelfY } };
}

export function boxSpec({ W = 0.6, H = 0.4, D = 0.4 } = {}) {
  return { kind: 'box', W, H, D, wood: 'white', parts: [board('box', [W, H, D], [0, H / 2, 0], [1, 0, 0], { panelFace: 'all', color: '#ecebe6' })] };
}

export function wallSpec({ W = 1.6, H = 0.9 } = {}) {
  return { kind: 'wall', W, H, D: 0.02, wood: 'paint', parts: [board('panel', [W, H, 0.02], [0, 0.35 + H / 2, -0.01], [1, 0, 0], { panelFace: 'front', color: '#e3ded4' })] };
}

function dovetailGeometry([w, h, d], flip) {
  // trapezoid tail (wider at the outside), extruded through the depth
  const s = new THREE.Shape();
  const a = w / 2, b = w * 0.28;
  s.moveTo(-a, -h / 2); s.lineTo(a, -h / 2 * 0.62); s.lineTo(a, h / 2 * 0.62); s.lineTo(-a, h / 2); s.closePath();
  const g = new THREE.ExtrudeGeometry(s, { depth: d, bevelEnabled: false });
  g.translate(0, 0, -d / 2);
  if (flip) g.scale(-1, 1, 1);
  void b;
  return g;
}

export class Model {
  constructor(spec) {
    this.spec = spec;
    this.group = new THREE.Group(); this.group.name = `model:${spec.kind}`;
    this.hidden = new THREE.Group();
    this.parts = []; this.panels = []; this.beams = [];
    this.rigged = [];
    const panelFaces = [];
    for (const p of spec.parts) {
      let geo;
      if (p.shape === 'dovetail') geo = dovetailGeometry(p.size, p.flip);
      else if (p.shape === 'cyl') geo = new THREE.CylinderGeometry(p.size[0], p.size[0], p.size[1], 10);
      else geo = new THREE.BoxGeometry(...p.size);
      const mesh = new THREE.Mesh(geo);
      mesh.position.fromArray(p.pos);
      if (p.rot) mesh.rotation.set(...p.rot);
      mesh.userData.base = mesh.position.clone();
      mesh.userData.spec = p;
      if (p.kind === 'hidden') {
        mesh.userData.hiddenKind = p.hiddenKind;
        this.hidden.add(mesh);
      } else {
        const index = this.parts.length;
        mesh.userData.part = index;
        mesh.name = p.name;
        this.group.add(mesh);
        const part = { index, name: p.name, grain: p.grain || [1, 0, 0], color: p.color || null, mesh, panel: -1, beam: null, rig: p.rig || null, small: !!p.small };
        if (p.beam) part.beam = this._beam(p);
        if (p.panelFace) panelFaces.push([part, p]);
        this.parts.push(part);
      }
      if (p.rig) this.rigged.push(mesh);
    }
    for (const [part, p] of panelFaces) {
      const faces = p.panelFace === 'all' ? ['front', 'right', 'top', 'left'] : [p.panelFace];
      for (const f of faces) { part.panel = this.panels.length; this.panels.push({ part: part.index, face: f, frame: faceFrame(p.size, p.pos, f) }); }
      if (p.panelFace === 'all') part.panel = this.panels.length - faces.length; // front
    }
    this.group.updateMatrixWorld(true); this.hidden.updateMatrixWorld(true);
  }

  _beam(p) {
    const [s0, s1] = p.beam.supports;
    const t = p.size[1], d = p.size[2];
    return { start: [s0, p.pos[1], p.pos[2]], axis: p.beam.axis, up: p.beam.up, L: s1 - s0, t, d };
  }

  /** Move rigged parts (drawers) from channel values (0..1). */
  setChannels(values) {
    for (const m of this.rigged) {
      const r = m.userData.spec.rig;
      const v = values[r.channel] ?? 0;
      m.position.copy(m.userData.base).addScaledVector(new THREE.Vector3(...r.axis), v * r.travel);
    }
    this.group.updateMatrixWorld(true); this.hidden.updateMatrixWorld(true);
  }

  /** Meshes for the G-buffer pass: shared geometry, per-part id material. */
  gbufferProxy(baseMat) {
    const g = new THREE.Group();
    for (const part of this.parts) {
      const m = new THREE.Mesh(part.mesh.geometry, baseMat.clone());
      m.material.uniforms.uId.value = 64 + part.index; m.material.uniforms.uPart.value = part.index;
      m.matrixAutoUpdate = false; m.matrix.copy(part.mesh.matrixWorld); m.matrixWorld.copy(part.mesh.matrixWorld);
      m.matrixWorldAutoUpdate = false;
      m.userData.shared = true; m.frustumCulled = false;
      g.add(m);
    }
    g.matrixWorldAutoUpdate = false;
    return g;
  }

  hiddenProxy(mat) {
    const g = new THREE.Group();
    this.hidden.children.forEach((h) => {
      const m = new THREE.Mesh(h.geometry, mat.clone());
      m.material.uniforms.uKind.value = h.userData.hiddenKind;
      m.matrixAutoUpdate = false; m.matrix.copy(h.matrixWorld); m.matrixWorld.copy(h.matrixWorld); m.matrixWorldAutoUpdate = false;
      m.userData.shared = true; m.frustumCulled = false;
      g.add(m);
    });
    g.matrixWorldAutoUpdate = false;
    return g;
  }

  /** Salient 3D points (board corners) to click during pose calibration. */
  landmarks() {
    const pts = [];
    for (const part of this.parts) {
      if (part.small) continue;
      const p = part.mesh.userData.spec; const [sx, sy, sz] = p.size;
      for (const dx of [-1, 1]) for (const dy of [-1, 1]) for (const dz of [-1, 1]) {
        const v = new THREE.Vector3(dx * sx / 2, dy * sy / 2, dz * sz / 2).applyMatrix4(part.mesh.matrixWorld);
        pts.push({ p: v.toArray(), part: part.name });
      }
    }
    // de-duplicate coincident corners
    const out = [];
    for (const q of pts) if (!out.some((o) => Math.hypot(o.p[0] - q.p[0], o.p[1] - q.p[1], o.p[2] - q.p[2]) < 0.004)) out.push(q);
    return out;
  }

  partTexture() {
    const data = new Float32Array(64 * 4);
    this.parts.slice(0, 64).forEach((p, i) => { data.set([...p.grain, p.panel + 1], i * 4); });
    return data;
  }

  beamTexture(woods) {
    const data = new Float32Array(256 * 4);
    this.parts.slice(0, 64).forEach((p, i) => {
      if (!p.beam) return;
      const b = p.beam, m = woods[this.spec.wood] || woods.oak;
      const pos = p.mesh.position;
      const start = [b.start[0], pos.y, pos.z];
      const w = m.density * 9.81 * b.d * b.t;
      data.set([...start, b.L, ...b.axis, b.t, ...b.up, b.d, m.E, m.MOR, w, 0], i * 16);
    });
    return data;
  }

  dispose() {
    this.group.traverse((o) => o.geometry?.dispose());
    this.hidden.traverse((o) => o.geometry?.dispose());
  }
}

/** World frame (TL origin, u right, v down) of one face of an axis-aligned board. */
function faceFrame([sx, sy, sz], [x, y, z], face) {
  const hx = sx / 2, hy = sy / 2, hz = sz / 2;
  switch (face) {
    case 'top': return { origin: [x - hx, y + hy, z - hz], u: [sx, 0, 0], v: [0, 0, sz] };
    case 'left': return { origin: [x - hx, y + hy, z - hz], u: [0, 0, sz], v: [0, -sy, 0] };
    case 'right': return { origin: [x + hx, y + hy, z + hz], u: [0, 0, -sz], v: [0, -sy, 0] };
    default: return { origin: [x - hx, y + hy, z + hz], u: [sx, 0, 0], v: [0, -sy, 0] };
  }
}

export function buildModel(kind, params = {}) {
  if (kind === 'box') return new Model(boxSpec(params));
  if (kind === 'wall') return new Model(wallSpec(params));
  return new Model(cabinetSpec(params));
}

/** Wrap an arbitrary loaded Object3D (OBJ/GLB/PLY) as a Model. */
export function modelFromObject(obj, name = 'file') {
  const spec = { kind: 'file', name, wood: 'oak', parts: [] };
  const m = new Model(spec);
  obj.updateMatrixWorld(true);
  obj.traverse((o) => {
    if (!o.isMesh) return;
    const geo = o.geometry.clone(); geo.applyMatrix4(o.matrixWorld);
    if (!geo.attributes.normal) geo.computeVertexNormals();
    const mesh = new THREE.Mesh(geo);
    const index = m.parts.length;
    mesh.userData.part = index; mesh.userData.base = mesh.position.clone();
    const lname = (o.name || `part-${index}`).toLowerCase();
    const rig = /drawer/.test(lname) ? { channel: 0, axis: [0, 0, 1], travel: 0.3 } : null;
    mesh.userData.spec = { name: o.name, size: [0, 0, 0], pos: [0, 0, 0], rig };
    if (rig) m.rigged.push(mesh);
    m.group.add(mesh);
    m.parts.push({ index, name: o.name || `part-${index}`, grain: [1, 0, 0], mesh, panel: -1, beam: null, rig, small: false });
  });
  m.group.updateMatrixWorld(true);
  m.landmarks = function landmarks() {
    const pts = [];
    for (const part of this.parts) {
      const pos = part.mesh.geometry.attributes.position;
      const box = new THREE.Box3().setFromBufferAttribute(pos);
      for (const dx of [0, 1]) for (const dy of [0, 1]) for (const dz of [0, 1]) pts.push({ p: [dx ? box.max.x : box.min.x, dy ? box.max.y : box.min.y, dz ? box.max.z : box.min.z], part: part.name });
    }
    return pts;
  };
  return m;
}
