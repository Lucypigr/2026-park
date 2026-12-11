import * as THREE from 'three';
import { fbm } from '../art/noise';
import type { MaterialLibrary } from '../art/materials';
import type { SceneryLayout, WorldRect } from './sceneryLayout';
import { StaticBatcher, worldPlane } from './StaticBatcher';

/** 地面高度常數：園區草皮 y = 0，外圍地面略低以呈現土地邊界 */
export const MEADOW_Y = -0.02;
const SOIL_BOTTOM = -0.42;
const FRAME_BOTTOM = -2.2;
const FRAME_INSET = 0.16;

export function applyGroundColors(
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
function sideWalls(r: WorldRect, yTop: number, yBottom: number): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const h = yTop - yBottom;
  const cx = (r.x0 + r.x1) / 2;
  const cz = (r.z0 + r.z1) / 2;
  const hw = (r.x1 - r.x0) / 2;
  const hd = (r.z1 - r.z0) / 2;
  for (let i = 0; i < 4; i++) {
    // 南、東、北、西（依序旋轉 90°）
    const len = i % 2 === 0 ? hw * 2 : hd * 2;
    const off = i % 2 === 0 ? hd : hw;
    const g = new THREE.PlaneGeometry(len, h);
    const uv = g.attributes.uv;
    const pos = g.attributes.position;
    for (let k = 0; k < uv.count; k++) uv.setX(k, pos.getX(k) + len / 2);
    g.translate(0, yBottom + h / 2, off);
    g.rotateY((i * Math.PI) / 2);
    g.translate(cx, 0, cz);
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

/**
 * 靜態地面：外圍草地（涵蓋整個沙盤，包含尚未購買的土地）＋沙盤剖面與底座。
 * 已擁有土地的修剪草皮由 LandView 依擁有狀態產生（位於草地上方 y = 0）。
 */
export function buildTerrain(lib: MaterialLibrary, layout: SceneryLayout): THREE.Group {
  const group = new THREE.Group();
  group.name = 'terrain';
  const dr = layout.diorama;

  // 外圍草地：樹下加深形成柔和環境遮蔽（只計入最大地圖外的固定樹木與灌木；地圖內的樹可能被移除）
  const m = layout.mapRect;
  const occluders = [
    ...layout.trees.filter((t) => t.x < m.x0 || t.x > m.x1 || t.z < m.z0 || t.z > m.z1).map((t) => ({ x: t.x, z: t.z, r: t.height * 0.42, k: 0.3 })),
    ...layout.bushes.map((b) => ({ x: b.x, z: b.z, r: b.scale * 1.2, k: 0.2 })),
  ];
  const w = dr.x1 - dr.x0;
  const d = dr.z1 - dr.z0;
  const meadowGeo = worldPlane(dr.x0, dr.z0, dr.x1, dr.z1, MEADOW_Y, Math.round(w * 1.25), Math.round(d * 1.25));
  applyGroundColors(meadowGeo, 21, (x, z) => {
    let k = 1;
    for (const o of occluders) {
      if (Math.abs(x - o.x) > o.r || Math.abs(z - o.z) > o.r) continue;
      const dd = Math.hypot(x - o.x, z - o.z);
      if (dd < o.r) k *= 1 - o.k * (1 - dd / o.r) ** 1.5;
    }
    // 尚未購買的土地（最大地圖內）略帶乾草色，與外圍林地區分
    if (x > m.x0 && x < m.x1 && z > m.z0 && z < m.z1) k *= 1.04;
    return k;
  });
  const meadow = new THREE.Mesh(meadowGeo, lib.meadow);
  meadow.name = 'meadow';
  meadow.receiveShadow = true;
  group.add(meadow);

  // 沙盤剖面：土層 + 木框底座 + 銘牌 + 桌面
  const base = new StaticBatcher();
  base.add(sideWalls(dr, MEADOW_Y, SOIL_BOTTOM), lib.soil);
  const fi = FRAME_INSET;
  const fr: WorldRect = { x0: dr.x0 - fi, z0: dr.z0 - fi, x1: dr.x1 + fi, z1: dr.z1 + fi };
  base.add(sideWalls(fr, SOIL_BOTTOM, FRAME_BOTTOM), lib.plinthWood);
  base.add(worldPlane(fr.x0, fr.z0, fr.x1, fr.z1, SOIL_BOTTOM - 0.001), lib.plinthWood);
  const plaque = new THREE.PlaneGeometry(7.2, 1.12);
  base.addAt(plaque, lib.plaque, 0, (SOIL_BOTTOM + FRAME_BOTTOM) / 2, fr.z1 + 0.01);
  group.add(base.build('diorama-base', { castShadow: false, receiveShadow: true }));

  const tableGeo = worldPlane(-400, -400, 400, 400, FRAME_BOTTOM);
  const table = new THREE.Mesh(tableGeo, lib.table);
  table.name = 'table';
  group.add(table);
  return group;
}
