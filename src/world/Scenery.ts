import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { mulberry32, valueNoise3 } from '../art/noise';
import type { MaterialLibrary } from '../art/materials';
import type { SceneryLayout } from './sceneryLayout';
import { MEADOW_Y } from './Terrain';

/**
 * 外圍景觀：闊葉樹、針葉樹與灌木。
 * 模型以程式生成的平滑曲面組成（類似沙盤模型的泡棉樹叢），使用 InstancedMesh 降低 Draw Calls。
 */

const LEAF_DARK = new THREE.Color('#3c5226');
const LEAF_MID = new THREE.Color('#5d7537');
const LEAF_LIGHT = new THREE.Color('#87994f');

/** 平滑且具有凹凸的葉團（單位半徑） */
function leafBlob(radius: number, detail: number, seed: number): THREE.BufferGeometry {
  let g: THREE.BufferGeometry = new THREE.IcosahedronGeometry(radius, detail);
  g.deleteAttribute('normal');
  g.deleteAttribute('uv');
  g = mergeVertices(g);
  const pos = g.attributes.position;
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    const n = v.clone().normalize();
    const d =
      valueNoise3(n.x * 2.2 + seed, n.y * 2.2, n.z * 2.2, seed) * 0.22 +
      valueNoise3(n.x * 5.5, n.y * 5.5 + seed, n.z * 5.5, seed + 3) * 0.1;
    v.addScaledVector(n, (d - 0.16) * radius);
    pos.setXYZ(i, v.x, v.y, v.z);
  }
  g.computeVertexNormals();
  return g;
}

function colorize(g: THREE.BufferGeometry, top: number, seed: number): void {
  const pos = g.attributes.position;
  const colors = new Float32Array(pos.count * 3);
  const c = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const h = THREE.MathUtils.clamp(y / top, 0, 1);
    const n = valueNoise3(x * 4, y * 4, z * 4, seed);
    c.copy(LEAF_DARK).lerp(LEAF_MID, THREE.MathUtils.smoothstep(h, 0.05, 0.6));
    c.lerp(LEAF_LIGHT, Math.max(0, h - 0.55) * 0.9 * n + n * 0.15);
    colors[i * 3] = c.r;
    colors[i * 3 + 1] = c.g;
    colors[i * 3 + 2] = c.b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
}

/** 闊葉樹冠：多個葉團組合，底部位於 y=0，總高約 1 */
export function broadleafCanopy(seed: number, detail: number, blobs = 5): THREE.BufferGeometry {
  const rnd = mulberry32(seed * 131 + 7);
  const parts: THREE.BufferGeometry[] = [];
  const count = blobs + Math.floor(rnd() * 2);
  for (let i = 0; i < count; i++) {
    const r = i === 0 ? 0.36 : 0.2 + rnd() * 0.12;
    // 主葉團較細緻，周圍小葉團降低細分以控制面數
    const blob = leafBlob(r, i === 0 ? detail : Math.max(1, detail - 1), seed + i * 5);
    const a = rnd() * Math.PI * 2;
    const rad = i === 0 ? 0 : 0.18 + rnd() * 0.1;
    const y = i === 0 ? 0.5 : 0.32 + rnd() * 0.42;
    blob.translate(Math.cos(a) * rad, y, Math.sin(a) * rad);
    parts.push(blob);
  }
  const g = mergeGeometries(parts, false)!;
  for (const p of parts) p.dispose();
  colorize(g, 1, seed);
  return g;
}

/** 針葉樹：數層帶擾動的圓錐，底部位於 y=0，總高 1 */
function coniferCanopy(seed: number): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const layers = 4;
  for (let i = 0; i < layers; i++) {
    const t = i / layers;
    const radius = 0.34 * (1 - t * 0.62);
    const h = 0.42 - t * 0.06;
    let cone: THREE.BufferGeometry = new THREE.ConeGeometry(radius, h, 18, 3, false);
    cone.deleteAttribute('uv');
    cone.deleteAttribute('normal');
    cone = mergeVertices(cone);
    const pos = cone.attributes.position;
    for (let k = 0; k < pos.count; k++) {
      const x = pos.getX(k);
      const z = pos.getZ(k);
      const r = Math.hypot(x, z);
      if (r < 1e-4) continue;
      const ang = Math.atan2(z, x);
      const n = 1 + (valueNoise3(Math.cos(ang) * 2.5, Math.sin(ang) * 2.5, i * 3.3, seed) - 0.5) * 0.35;
      pos.setX(k, x * n);
      pos.setZ(k, z * n);
    }
    cone.computeVertexNormals();
    cone.translate(0, 0.12 + t * 0.78 + h / 2 - 0.08, 0);
    parts.push(cone);
  }
  const g = mergeGeometries(parts, false)!;
  for (const p of parts) p.dispose();
  g.scale(1, 1 / 1.06, 1);
  colorize(g, 1, seed + 1);
  // 針葉樹色調偏冷偏深
  const col = g.attributes.color;
  for (let i = 0; i < col.count; i++) col.setXYZ(i, col.getX(i) * 0.72, col.getY(i) * 0.86, col.getZ(i) * 0.84);
  return g;
}

export function buildScenery(
  lib: MaterialLibrary,
  layout: SceneryLayout,
  extraBushes: { x: number; z: number; y: number; scale: number }[],
): THREE.Group {
  const group = new THREE.Group();
  group.name = 'scenery';
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);
  const s = new THREE.Vector3();
  const p = new THREE.Vector3();
  const color = new THREE.Color();

  // 樹幹（所有樹共用）
  const trunkGeo = new THREE.CylinderGeometry(0.045, 0.085, 1, 9, 1, false);
  trunkGeo.translate(0, 0.5, 0);
  const trunks = new THREE.InstancedMesh(trunkGeo, lib.bark, layout.trees.length);
  trunks.name = 'tree-trunks';

  const broadVariants = [broadleafCanopy(1, 2), broadleafCanopy(2, 2), broadleafCanopy(3, 2)];
  const coniferGeo = coniferCanopy(5);
  const broadMeshes = broadVariants.map((g, i) => {
    const n = layout.trees.filter((t) => t.kind === 'broadleaf' && t.variant === i).length;
    const mesh = new THREE.InstancedMesh(g, lib.foliage, Math.max(n, 1));
    mesh.count = n;
    mesh.name = `tree-canopy-${i}`;
    return mesh;
  });
  const coniferCount = layout.trees.filter((t) => t.kind === 'conifer').length;
  const conifers = new THREE.InstancedMesh(coniferGeo, lib.foliage, Math.max(coniferCount, 1));
  conifers.count = coniferCount;
  conifers.name = 'tree-conifers';

  const counters = [0, 0, 0];
  let ci = 0;
  layout.trees.forEach((t, i) => {
    q.setFromAxisAngle(up, t.rot);
    const trunkH = t.kind === 'conifer' ? t.height * 0.22 : t.height * 0.42;
    m.compose(p.set(t.x, MEADOW_Y, t.z), q, s.set(t.height / 2.6, trunkH, t.height / 2.6));
    trunks.setMatrixAt(i, m);
    color.setScalar(t.tint);
    if (t.kind === 'conifer') {
      const w = t.height * 0.62;
      m.compose(p.set(t.x, MEADOW_Y + trunkH * 0.55, t.z), q, s.set(w, t.height - trunkH * 0.55, w));
      conifers.setMatrixAt(ci, m);
      conifers.setColorAt(ci, color);
      ci++;
    } else {
      const w = t.height * 0.78;
      const mesh = broadMeshes[t.variant];
      m.compose(p.set(t.x, MEADOW_Y + trunkH * 0.62, t.z), q, s.set(w, t.height - trunkH * 0.62, w));
      mesh.setMatrixAt(counters[t.variant], m);
      mesh.setColorAt(counters[t.variant], color);
      counters[t.variant]++;
    }
  });

  // 灌木
  const bushGeo = broadleafCanopy(9, 1, 3);
  bushGeo.scale(1.25, 0.8, 1.25);
  const allBushes = [
    ...layout.bushes.map((b) => ({ ...b, y: MEADOW_Y })),
    ...extraBushes.map((b) => ({ ...b, rot: 0.6, tint: 1.05 })),
  ];
  const bushes = new THREE.InstancedMesh(bushGeo, lib.foliage, allBushes.length);
  bushes.name = 'bushes';
  allBushes.forEach((b, i) => {
    q.setFromAxisAngle(up, b.rot);
    m.compose(p.set(b.x, b.y - 0.03, b.z), q, s.setScalar(b.scale));
    bushes.setMatrixAt(i, m);
    bushes.setColorAt(i, color.setScalar(b.tint));
  });

  for (const mesh of [trunks, ...broadMeshes, conifers, bushes]) {
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.computeBoundingSphere();
    group.add(mesh);
  }
  return group;
}
