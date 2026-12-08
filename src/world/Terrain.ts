import * as THREE from 'three';
import { fbm } from '../art/noise';
import type { MaterialLibrary } from '../art/materials';
import type { SceneryLayout } from './sceneryLayout';
import { StaticBatcher, worldPlane } from './StaticBatcher';

/** 地面高度常數：園區草皮 y = 0，外圍地面略低以呈現土地邊界 */
export const MEADOW_Y = -0.02;
const SOIL_BOTTOM = -0.42;
const FRAME_BOTTOM = -2.2;
const FRAME_INSET = 0.16;

function applyGroundColors(
  geo: THREE.BufferGeometry,
  seed: number,
  shade: (x: number, z: number) => number,
): void {
  const pos = geo.attributes.position;
  const colors = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    const n = fbm(x * 0.07 + 50, z * 0.07 + 50, 4, seed);
    const m = fbm(x * 0.22, z * 0.22, 2, seed + 13);
    const k = (0.84 + n * 0.3 + (m - 0.5) * 0.08) * shade(x, z);
    // 低頻色相變化：部分區塊略偏黃
    const warm = Math.max(0, n - 0.55) * 0.25;
    colors[i * 3] = k * (1 + warm);
    colors[i * 3 + 1] = k;
    colors[i * 3 + 2] = k * (1 - warm * 0.8);
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
}

/** 四面側牆（用於沙盤剖面），UV：u 為沿邊長度、v 由下(0)至上(1) */
function sideWalls(half: number, yTop: number, yBottom: number): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const h = yTop - yBottom;
  for (let i = 0; i < 4; i++) {
    const g = new THREE.PlaneGeometry(half * 2, h);
    const uv = g.attributes.uv;
    const pos = g.attributes.position;
    for (let k = 0; k < uv.count; k++) uv.setX(k, pos.getX(k) + half);
    g.translate(0, yBottom + h / 2, half);
    g.rotateY((i * Math.PI) / 2);
    parts.push(g);
  }
  const batch = new StaticBatcher();
  const dummy = new THREE.MeshBasicMaterial();
  for (const p of parts) batch.add(p, dummy);
  const group = batch.build('tmp');
  const geo = (group.children[0] as THREE.Mesh).geometry;
  dummy.dispose();
  for (const p of parts) p.dispose();
  return geo;
}

export function buildTerrain(lib: MaterialLibrary, layout: SceneryLayout): THREE.Group {
  const group = new THREE.Group();
  group.name = 'terrain';
  const ph = layout.parkHalf;
  const dh = layout.dioramaHalf;

  // 園區草皮（可建造土地）
  const lawnGeo = worldPlane(-ph, -ph, ph, ph, 0, ph * 2, ph * 2);
  applyGroundColors(lawnGeo, 7, () => 1);
  const lawn = new THREE.Mesh(lawnGeo, lib.lawn);
  lawn.name = 'park-lawn';
  lawn.receiveShadow = true;
  group.add(lawn);

  // 外圍草地：樹下加深形成柔和環境遮蔽
  const occluders = [
    ...layout.trees.map((t) => ({ x: t.x, z: t.z, r: t.height * 0.42, k: 0.3 })),
    ...layout.bushes.map((b) => ({ x: b.x, z: b.z, r: b.scale * 1.2, k: 0.2 })),
  ];
  const meadowGeo = worldPlane(-dh, -dh, dh, dh, MEADOW_Y, dh * 3, dh * 3);
  applyGroundColors(meadowGeo, 21, (x, z) => {
    let k = 1;
    for (const o of occluders) {
      const d = Math.hypot(x - o.x, z - o.z);
      if (d < o.r) k *= 1 - o.k * (1 - d / o.r) ** 1.5;
    }
    // 靠近園區圍籬處略暗，加強邊界層次
    const edge = Math.max(Math.abs(x), Math.abs(z)) - ph;
    if (edge > 0 && edge < 0.8) k *= 0.9 + edge * 0.125;
    return k;
  });
  const meadow = new THREE.Mesh(meadowGeo, lib.meadow);
  meadow.name = 'meadow';
  meadow.receiveShadow = true;
  group.add(meadow);

  // 沙盤剖面：土層 + 木框底座 + 銘牌 + 桌面
  const base = new StaticBatcher();
  base.add(sideWalls(dh, MEADOW_Y, SOIL_BOTTOM), lib.soil);
  const fh = dh + FRAME_INSET;
  base.add(sideWalls(fh, SOIL_BOTTOM, FRAME_BOTTOM), lib.plinthWood);
  base.add(worldPlane(-fh, -fh, fh, fh, SOIL_BOTTOM - 0.001), lib.plinthWood);
  const plaque = new THREE.PlaneGeometry(7.2, 1.12);
  base.addAt(plaque, lib.plaque, 0, (SOIL_BOTTOM + FRAME_BOTTOM) / 2, fh + 0.01);
  group.add(base.build('diorama-base', { castShadow: false, receiveShadow: true }));

  const tableGeo = worldPlane(-400, -400, 400, 400, FRAME_BOTTOM);
  const table = new THREE.Mesh(tableGeo, lib.table);
  table.name = 'table';
  group.add(table);
  return group;
}
