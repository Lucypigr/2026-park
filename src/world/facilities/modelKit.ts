import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import type { MaterialLibrary } from '../../art/materials';
import type { Pt } from '../../rides/rideGeometry';
import { StaticBatcher } from '../StaticBatcher';
import type { FacilityMaterials } from './facilityMaterials';
import type { RideThemeMats } from './rideThemes';

/** 設施模型共用的建構工具（FacilityModels 與 M10 新設施模型共用） */
export interface Ctx {
  lib: MaterialLibrary;
  fm: FacilityMaterials;
  /** M08-B：遊樂設施外觀主題的材質（非遊樂設施為經典原版） */
  t: RideThemeMats;
  b: StaticBatcher;
  group: THREE.Group;
}

export const UP = new THREE.Vector3(0, 1, 0);
const m4 = new THREE.Matrix4();
const q = new THREE.Quaternion();
const v1 = new THREE.Vector3();
const v2 = new THREE.Vector3();

/** 兩點之間的圓柱（樑、柱、桿） */
export function beam(b: StaticBatcher, mat: THREE.Material, a: THREE.Vector3Like, c: THREE.Vector3Like, r: number, radial = 8): void {
  v1.set(c.x - a.x, c.y - a.y, c.z - a.z);
  const len = v1.length();
  const g = new THREE.CylinderGeometry(r, r, len, radial, 1, false);
  q.setFromUnitVectors(UP, v1.normalize());
  v2.set((a.x + c.x) / 2, (a.y + c.y) / 2, (a.z + c.z) / 2);
  b.add(g, mat, m4.compose(v2, q, new THREE.Vector3(1, 1, 1)));
  g.dispose();
}

export function box(b: StaticBatcher, mat: THREE.Material, w: number, h: number, d: number, x: number, y: number, z: number, opts: { r?: number; rotY?: number; rotX?: number } = {}): void {
  const g = opts.r ? new RoundedBoxGeometry(w, h, d, 2, opts.r) : new THREE.BoxGeometry(w, h, d);
  q.setFromEuler(new THREE.Euler(opts.rotX ?? 0, opts.rotY ?? 0, 0));
  b.add(g, mat, m4.compose(v2.set(x, y, z), q, new THREE.Vector3(1, 1, 1)));
  g.dispose();
}

export function cyl(b: StaticBatcher, mat: THREE.Material, rTop: number, rBot: number, h: number, x: number, y: number, z: number, seg = 24, open = false): void {
  const g = new THREE.CylinderGeometry(rTop, rBot, h, seg, 1, open);
  b.addAt(g, mat, x, y, z);
  g.dispose();
}

export function sphere(b: StaticBatcher, mat: THREE.Material, r: number, x: number, y: number, z: number, sy = 1): void {
  const g = new THREE.SphereGeometry(r, 18, 12);
  b.addAt(g, mat, x, y, z, 0, 1, sy, 1);
  g.dispose();
}

/** 設施底座（石材平台） */
export function plinth(c: Ctx, w: number, d: number, h = 0.08): void {
  box(c.b, c.lib.curbStone, w, h, d, 0, h / 2, 0, { r: 0.03 });
}

/** 將一組靜態幾何包成可動的群組（子物件以合併網格呈現） */
export function movingGroup(name: string, b: StaticBatcher): THREE.Group {
  const g = new THREE.Group();
  g.name = name;
  g.add(b.build(`${name}-mesh`, { palette: true, shadowProxy: true }));
  return g;
}

/**
 * 排隊欄杆：沿排隊路線的直線段兩側設欄杆（重疊者只建一次），兩端留出轉彎缺口。
 * 只建在占地範圍內（半寬 hx、半深 hz），y0 為地面高度。
 */
export function queueRails(c: Ctx, pts: readonly Pt[], y0: number, hx: number, hz: number): void {
  const { b } = c;
  const seen = new Set<string>();
  const posts = new Set<string>();
  const off = 0.115;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const e = pts[i];
    const len = Math.hypot(e.x - a.x, e.z - a.z);
    if (len < 0.5) continue;
    const ux = (e.x - a.x) / len;
    const uz = (e.z - a.z) / len;
    for (const side of [-1, 1]) {
      const nx = -uz * off * side;
      const nz = ux * off * side;
      const p0 = { x: a.x + nx + ux * 0.1, z: a.z + nz + uz * 0.1 };
      const p1 = { x: e.x + nx - ux * 0.1, z: e.z + nz - uz * 0.1 };
      const inside = (p: { x: number; z: number }) => Math.abs(p.x) <= hx - 0.03 && Math.abs(p.z) <= hz - 0.03;
      if (!inside(p0) || !inside(p1)) continue;
      const k = (p: { x: number; z: number }) => `${p.x.toFixed(2)},${p.z.toFixed(2)}`;
      const key = [k(p0), k(p1)].sort().join('|');
      if (seen.has(key)) continue;
      seen.add(key);
      beam(b, c.t.brass, { x: p0.x, y: y0 + 0.17, z: p0.z }, { x: p1.x, y: y0 + 0.17, z: p1.z }, 0.007, 5);
      for (const p of [p0, p1]) {
        if (posts.has(k(p))) continue;
        posts.add(k(p));
        beam(b, c.t.iron, { x: p.x, y: y0, z: p.z }, { x: p.x, y: y0 + 0.19, z: p.z }, 0.012, 6);
        sphere(b, c.t.brass, 0.016, p.x, y0 + 0.195, p.z);
      }
    }
  }
}

