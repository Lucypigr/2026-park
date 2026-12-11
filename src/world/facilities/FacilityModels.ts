import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { MaterialLibrary } from '../../art/materials';
import { CAROUSEL, cabinAngle, FERRIS, horseAngle, PIRATE, RIDE_LAYOUTS, type Pt } from '../../rides/rideGeometry';
import { broadleafCanopy } from '../Scenery';
import { StaticBatcher } from '../StaticBatcher';
import type { FacilityMaterials } from './facilityMaterials';
import { RideThemeLibrary, type RideThemeMats } from './rideThemes';
import { rideDecor } from './rideDecor';
import { DEFAULT_SKIN, type RideSkin } from '../../rides/rideUpgrades';

/**
 * 預製設施模型（程式生成）。
 * 本地座標：模型中心位於占地中心，旋轉 0 時正面朝 +Z（南）。1 格 = 1 單位（約 3 公尺）。
 * 遊戲邏輯只透過模型鍵值引用，替換模型不影響建造資料。
 */

interface Ctx {
  lib: MaterialLibrary;
  fm: FacilityMaterials;
  /** M08-B：遊樂設施外觀主題的材質（非遊樂設施為經典原版） */
  t: RideThemeMats;
  b: StaticBatcher;
  group: THREE.Group;
}

const UP = new THREE.Vector3(0, 1, 0);
const m4 = new THREE.Matrix4();
const q = new THREE.Quaternion();
const v1 = new THREE.Vector3();
const v2 = new THREE.Vector3();

/** 兩點之間的圓柱（樑、柱、桿） */
function beam(b: StaticBatcher, mat: THREE.Material, a: THREE.Vector3Like, c: THREE.Vector3Like, r: number, radial = 8): void {
  v1.set(c.x - a.x, c.y - a.y, c.z - a.z);
  const len = v1.length();
  const g = new THREE.CylinderGeometry(r, r, len, radial, 1, false);
  q.setFromUnitVectors(UP, v1.normalize());
  v2.set((a.x + c.x) / 2, (a.y + c.y) / 2, (a.z + c.z) / 2);
  b.add(g, mat, m4.compose(v2, q, new THREE.Vector3(1, 1, 1)));
  g.dispose();
}

function box(b: StaticBatcher, mat: THREE.Material, w: number, h: number, d: number, x: number, y: number, z: number, opts: { r?: number; rotY?: number; rotX?: number } = {}): void {
  const g = opts.r ? new RoundedBoxGeometry(w, h, d, 2, opts.r) : new THREE.BoxGeometry(w, h, d);
  q.setFromEuler(new THREE.Euler(opts.rotX ?? 0, opts.rotY ?? 0, 0));
  b.add(g, mat, m4.compose(v2.set(x, y, z), q, new THREE.Vector3(1, 1, 1)));
  g.dispose();
}

function cyl(b: StaticBatcher, mat: THREE.Material, rTop: number, rBot: number, h: number, x: number, y: number, z: number, seg = 24, open = false): void {
  const g = new THREE.CylinderGeometry(rTop, rBot, h, seg, 1, open);
  b.addAt(g, mat, x, y, z);
  g.dispose();
}

function sphere(b: StaticBatcher, mat: THREE.Material, r: number, x: number, y: number, z: number, sy = 1): void {
  const g = new THREE.SphereGeometry(r, 18, 12);
  b.addAt(g, mat, x, y, z, 0, 1, sy, 1);
  g.dispose();
}

/** 設施底座（石材平台） */
function plinth(c: Ctx, w: number, d: number, h = 0.08): void {
  box(c.b, c.lib.curbStone, w, h, d, 0, h / 2, 0, { r: 0.03 });
}

/** 將一組靜態幾何包成可動的群組（子物件以合併網格呈現） */
function movingGroup(name: string, b: StaticBatcher): THREE.Group {
  const g = new THREE.Group();
  g.name = name;
  g.add(b.build(`${name}-mesh`));
  return g;
}

/**
 * 排隊欄杆：沿排隊路線的直線段兩側設欄杆（重疊者只建一次），兩端留出轉彎缺口。
 * 只建在占地範圍內（半寬 hx、半深 hz），y0 為地面高度。
 */
function queueRails(c: Ctx, pts: readonly Pt[], y0: number, hx: number, hz: number): void {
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

// —— 旋轉木馬（4×4） ——
// 轉盤（含頂棚、立柱、木馬）可旋轉；木馬分奇偶兩組上下起伏。整體縮小後移，前方為排隊區。
function carousel(c: Ctx): void {
  const { b, lib, t, group } = c;
  const base = new StaticBatcher();
  const rotor = new StaticBatcher();
  const horsesA = new StaticBatcher();
  const horsesB = new StaticBatcher();
  cyl(base, lib.curbStone, 1.9, 1.95, 0.1, 0, 0.05, 0, 56);
  cyl(rotor, t.deck, 1.75, 1.75, 0.06, 0, 0.13, 0, 56);
  cyl(rotor, t.cream, 0.3, 0.32, 1.25, 0, 0.78, 0, 28);
  for (const y of [0.3, 0.95, 1.3]) cyl(rotor, t.brass, 0.34, 0.34, 0.05, 0, y, 0, 28);
  cyl(rotor, t.primary, 0.5, 0.5, 0.22, 0, 1.46, 0, 28);
  // 頂棚與垂邊（條紋帆布）
  const cone = new THREE.ConeGeometry(2.02, 0.72, 48, 1, true);
  rotor.addAt(cone, t.canopy, 0, 1.42 + 0.36, 0);
  cone.dispose();
  cyl(rotor, t.canopy, 2.02, 2.02, 0.17, 0, 1.34, 0, 48, true);
  cyl(rotor, t.brass, 2.04, 2.04, 0.025, 0, 1.425, 0, 48);
  beam(rotor, t.brass, { x: 0, y: 2.1, z: 0 }, { x: 0, y: 2.35, z: 0 }, 0.02);
  sphere(rotor, t.brass, 0.06, 0, 2.37, 0);
  // 立柱與木馬（座位）
  for (let i = 0; i < CAROUSEL.seats; i++) {
    const a = horseAngle(i);
    const px = Math.cos(a) * CAROUSEL.horseR;
    const pz = Math.sin(a) * CAROUSEL.horseR;
    beam(rotor, t.brass, { x: px, y: 0.16, z: pz }, { x: px, y: 1.3, z: pz }, 0.018, 8);
    horse(i % 2 === 0 ? horsesA : horsesB, i % 2 === 0 ? t.cream : t.wood, t.primary, px, CAROUSEL.horseY(i), pz, -a + Math.PI / 2);
  }
  rideDecor(c, 'carousel', { moving: rotor, base });
  const body = new THREE.Group();
  body.name = 'carousel-body';
  body.position.z = CAROUSEL.offsetZ;
  body.scale.setScalar(CAROUSEL.scale);
  body.add(base.build('carousel-base'));
  const rot = movingGroup('rotor', rotor);
  rot.add(movingGroup('horsesA', horsesA), movingGroup('horsesB', horsesB));
  body.add(rot);
  group.add(body);
  // 出入口台階與排隊欄杆（占地座標）
  const L = RIDE_LAYOUTS.carousel;
  box(b, lib.curbStone, 0.62, 0.04, 0.24, L.exit[L.exit.length - 1].x, 0.02, 1.86, { r: 0.012 });
  box(b, lib.curbStone, 0.5, 0.025, 0.22, L.queue[0].x, 0.0125, 1.87, { r: 0.01 });
  queueRails(c, L.queue, 0, 2, 2);
}

function horse(b: StaticBatcher, body: THREE.Material, saddle: THREE.Material, x: number, y: number, z: number, yaw: number): void {
  const base = new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromAxisAngle(UP, yaw), new THREE.Vector3(1, 1, 1));
  const part = (g: THREE.BufferGeometry, mat: THREE.Material, px: number, py: number, pz: number, rz: number) => {
    const local = new THREE.Matrix4().compose(new THREE.Vector3(px, py, pz), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), rz), new THREE.Vector3(1, 1, 1));
    b.add(g, mat, new THREE.Matrix4().multiplyMatrices(base, local));
  };
  const torso = new THREE.CapsuleGeometry(0.07, 0.2, 4, 10);
  part(torso, body, 0, 0, 0, Math.PI / 2);
  const neck = new THREE.CapsuleGeometry(0.04, 0.12, 4, 8);
  part(neck, body, 0.14, 0.09, 0, -0.6);
  const head = new THREE.CapsuleGeometry(0.035, 0.08, 4, 8);
  part(head, body, 0.21, 0.15, 0, Math.PI / 2 - 0.3);
  const leg = new THREE.CapsuleGeometry(0.018, 0.14, 2, 6);
  part(leg, body, 0.1, -0.1, 0, 0.6);
  part(leg, body, -0.11, -0.1, 0, -0.5);
  const seat = new THREE.BoxGeometry(0.1, 0.03, 0.12);
  part(seat, saddle, -0.01, 0.07, 0, 0);
  for (const g of [torso, neck, head, leg, seat]) g.dispose();
}

// —— 摩天輪（5×3） ——
// 輪體（輪圈、輪輻、橫桿、輪轂）繞水平軸旋轉；車廂由 RideAnimator 以 InstancedMesh 建立並保持直立。
function ferrisWheel(c: Ctx): void {
  const { b, lib, t, group } = c;
  plinth(c, 4.8, 2.8, FERRIS.plinth.y);
  const cy = FERRIS.cy;
  const R = FERRIS.R;
  const zr = 0.24;
  // A 字支架
  for (const sz of [-1, 1]) {
    const zt = sz * 0.44;
    const zb = sz * 0.7;
    beam(b, t.steel, { x: -1.45, y: 0.12, z: zb }, { x: 0, y: cy, z: zt }, 0.055);
    beam(b, t.steel, { x: 1.45, y: 0.12, z: zb }, { x: 0, y: cy, z: zt }, 0.055);
    beam(b, t.steel, { x: -0.95, y: 0.95, z: sz * 0.62 }, { x: 0.95, y: 0.95, z: sz * 0.62 }, 0.03);
  }
  beam(b, t.steel, { x: 0, y: cy, z: -0.5 }, { x: 0, y: cy, z: 0.5 }, 0.07, 12);
  // 輪體（以輪心為原點）
  const rotor = new StaticBatcher();
  beam(rotor, t.navy, { x: 0, y: 0, z: -0.3 }, { x: 0, y: 0, z: 0.3 }, 0.17, 18);
  const torus = new THREE.TorusGeometry(R, 0.04, 8, 96);
  const inner = new THREE.TorusGeometry(R * 0.62, 0.025, 6, 72);
  for (const sz of [-1, 1]) {
    rotor.addAt(torus, t.teal, 0, 0, sz * zr);
    rotor.addAt(inner, t.teal, 0, 0, sz * zr);
  }
  torus.dispose();
  inner.dispose();
  for (let i = 0; i < FERRIS.cabins; i++) {
    const a = cabinAngle(i, 0);
    const px = Math.cos(a) * R;
    const py = Math.sin(a) * R;
    for (const sz of [-1, 1]) beam(rotor, t.steel, { x: 0, y: 0, z: sz * 0.28 }, { x: px, y: py, z: sz * zr }, 0.014, 5);
    beam(rotor, t.steel, { x: px, y: py, z: -zr }, { x: px, y: py, z: zr }, 0.02, 6);
  }
  rideDecor(c, 'ferris-wheel', { moving: rotor, base: b });
  const wheel = movingGroup('rotor', rotor);
  wheel.position.y = cy;
  group.add(wheel);
  for (const m of ferrisCabins(c)) group.add(m);
  // 登乘平台（延伸到最下方車廂前）與出入口台階
  const pl = FERRIS.platform;
  box(b, t.deck, pl.x1 - pl.x0, 0.1, pl.z1 - pl.z0, (pl.x0 + pl.x1) / 2, pl.y - 0.05, (pl.z0 + pl.z1) / 2, { r: 0.02 });
  for (const x of [pl.x0 + 0.05, pl.x1 - 0.05]) beam(b, t.iron, { x, y: pl.y, z: pl.z0 + 0.05 }, { x, y: pl.y + 0.2, z: pl.z0 + 0.05 }, 0.012, 6);
  const L = RIDE_LAYOUTS['ferris-wheel'];
  box(b, lib.curbStone, 0.55, 0.05, 0.18, L.queue[0].x, 0.025, 1.45, { r: 0.012 });
  box(b, lib.curbStone, 0.55, 0.05, 0.18, L.exit[L.exit.length - 1].x, 0.025, 1.45, { r: 0.012 });
  queueRails(c, L.queue, FERRIS.plinth.y, 2.5, 1.5);
}

/**
 * 摩天輪車廂：開放式吊籃（籃身、骨架、頂棚）各一個 InstancedMesh，16 個實例。
 * 實例原點為輪圈吊點，車廂垂掛其下並保持直立；位置由 RideAnimator 每幀更新。
 */
function ferrisCabins(c: Ctx): THREE.InstancedMesh[] {
  const { t } = c;
  const tub = new THREE.CylinderGeometry(0.2, 0.16, 0.17, 18, 1, true);
  const floor = new THREE.CircleGeometry(0.16, 18).rotateX(-Math.PI / 2).translate(0, -0.085, 0);
  const tubGeo = mergeGeometries([tub.toNonIndexed(), floor.toNonIndexed()], false)!;
  tubGeo.translate(0, -0.45, 0);
  tub.dispose();
  floor.dispose();
  const parts: THREE.BufferGeometry[] = [];
  for (const [x, z] of [[-0.15, -0.15], [0.15, -0.15], [-0.15, 0.15], [0.15, 0.15]]) {
    parts.push(new THREE.CylinderGeometry(0.008, 0.008, 0.36, 5).translate(x * 0.9, -0.2, z * 0.9).toNonIndexed());
  }
  parts.push(new THREE.CylinderGeometry(0.012, 0.012, 0.06, 6).translate(0, -0.01, 0).toNonIndexed());
  const frameGeo = mergeGeometries(parts, false)!;
  for (const g of parts) g.dispose();
  const roofGeo = new THREE.ConeGeometry(0.22, 0.09, 18).translate(0, -0.005, 0);
  const make = (g: THREE.BufferGeometry, mat: THREE.Material, name: string) => {
    const m = new THREE.InstancedMesh(g, mat, FERRIS.cabins);
    m.name = name;
    m.frustumCulled = false;
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    return m;
  };
  const meshes = [make(tubGeo, t.cabinShell, 'ferris-cabin-tub'), make(frameGeo, t.iron, 'ferris-cabin-frame'), make(roofGeo, t.cream, 'ferris-cabin-roof')];
  const color = new THREE.Color();
  for (let i = 0; i < FERRIS.cabins; i++) meshes[0].setColorAt(i, color.set(t.cabinColors[i % t.cabinColors.length]));
  setFerrisCabins(meshes, 0);
  return meshes;
}

const cabinMatrix = new THREE.Matrix4();
/** 依輪體角度更新車廂位置（車廂不隨輪體旋轉，保持直立） */
export function setFerrisCabins(meshes: readonly THREE.InstancedMesh[], wheel: number): void {
  for (let i = 0; i < FERRIS.cabins; i++) {
    const a = cabinAngle(i, wheel);
    cabinMatrix.makeTranslation(Math.cos(a) * FERRIS.R, FERRIS.cy + Math.sin(a) * FERRIS.R, 0);
    for (const m of meshes) m.setMatrixAt(i, cabinMatrix);
  }
  for (const m of meshes) m.instanceMatrix.needsUpdate = true;
}

// —— 海盜船（5×3） ——
// 船體（含吊臂、座椅、桅杆）繞支點擺動；支架、登船梯與平台固定。整體後移，前方為排隊區與登船梯。
function pirateShip(c: Ctx): void {
  const { b, lib, t, group } = c;
  plinth(c, 4.8, 2.8, PIRATE.plinth.y);
  const py = PIRATE.pivotY;
  const z0 = PIRATE.z0;
  for (const sz of [-1, 1]) {
    const z = z0 + sz * 1.05;
    beam(b, t.navy, { x: -1.9, y: 0.12, z }, { x: 0, y: py + 0.08, z }, 0.065, 10);
    beam(b, t.navy, { x: 1.9, y: 0.12, z }, { x: 0, y: py + 0.08, z }, 0.065, 10);
    beam(b, t.navy, { x: -1.2, y: 0.9, z }, { x: 1.2, y: 0.9, z }, 0.035, 8);
  }
  beam(b, t.navy, { x: 0, y: py + 0.08, z: z0 - 1.12 }, { x: 0, y: py + 0.08, z: z0 + 1.12 }, 0.08, 12);
  // 擺動部分（以支點為原點）
  const sw = new StaticBatcher();
  const dy = -py;
  for (const sz of [-1, 1]) {
    for (const sx of [-1, 1]) beam(sw, t.steel, { x: 0, y: 0, z: sz * 0.4 }, { x: sx * 0.95, y: 1.06 + dy, z: sz * 0.4 }, 0.04, 8);
  }
  const s = new THREE.Shape();
  s.moveTo(-2.05, 0.62);
  s.quadraticCurveTo(-1.7, -0.02, -0.85, -0.1);
  s.lineTo(0.85, -0.1);
  s.quadraticCurveTo(1.7, -0.02, 2.05, 0.62);
  s.lineTo(1.8, 0.62);
  s.quadraticCurveTo(1.6, 0.32, 1.3, 0.3);
  s.lineTo(-1.3, 0.3);
  s.quadraticCurveTo(-1.6, 0.32, -1.8, 0.62);
  s.lineTo(-2.05, 0.62);
  const hull = new THREE.ExtrudeGeometry(s, { depth: 0.78, bevelEnabled: true, bevelThickness: 0.07, bevelSize: 0.05, bevelSegments: 3, curveSegments: 18 });
  hull.translate(0, 0.75 + dy, -0.39);
  sw.add(hull, t.hull);
  hull.dispose();
  box(sw, t.mustard, 2.6, 0.06, 0.95, 0, 0.95 + dy, 0);
  box(sw, t.deck, 2.6, 0.04, 0.76, 0, PIRATE.deckY + dy, 0);
  // 6 排座椅（每排兩個座位，乘客面向船中央）
  for (const x of PIRATE.rows) {
    box(sw, t.primary, 0.12, 0.1, 0.62, x, 1.13 + dy, 0, { r: 0.02 });
    const back = x < 0 ? x - 0.075 : x + 0.075;
    box(sw, t.primary, 0.04, 0.2, 0.62, back, 1.24 + dy, 0, { r: 0.015 });
  }
  beam(sw, t.hull, { x: 1.55, y: 1.06 + dy, z: 0 }, { x: 1.55, y: 2.0 + dy, z: 0 }, 0.03);
  const sail = new THREE.PlaneGeometry(0.5, 0.45, 8, 4);
  const pos = sail.attributes.position;
  for (let i = 0; i < pos.count; i++) pos.setZ(i, Math.cos((pos.getX(i) / 0.5) * Math.PI) * 0.05);
  sail.computeVertexNormals();
  sail.rotateY(Math.PI / 2);
  sw.addAt(sail, t.sail, 1.55, 1.6 + dy, 0.04);
  sail.dispose();
  const flag = new THREE.PlaneGeometry(0.22, 0.13);
  sw.addAt(flag, t.flag, 1.66, 1.94 + dy, 0);
  flag.dispose();
  rideDecor(c, 'pirate-ship', { moving: sw, base: b });
  const swing = movingGroup('swing', sw);
  swing.position.set(0, py, z0);
  group.add(swing);
  // 登船梯（沿 x 方向爬升）與平台
  const st = PIRATE.stairs;
  const steps = 7;
  const run = (st.x1 - st.x0) / steps;
  for (let k = 0; k < steps; k++) {
    const top = (st.top * (k + 1)) / steps;
    const x = st.x1 - run * (k + 0.5);
    box(b, t.deck, run + 0.01, top, st.z1 - st.z0, x, top / 2, (st.z0 + st.z1) / 2);
  }
  const ld = PIRATE.landing;
  box(b, t.deck, ld.x1 - ld.x0, 0.06, st.z1 - st.z0, (ld.x0 + ld.x1) / 2, st.top - 0.03, (st.z0 + st.z1) / 2, { r: 0.01 });
  for (const x of [ld.x0 + 0.03, ld.x1 - 0.03]) beam(b, t.iron, { x, y: 0.12, z: st.z1 - 0.03 }, { x, y: st.top, z: st.z1 - 0.03 }, 0.02, 6);
  beam(b, t.iron, { x: ld.x0, y: st.top + 0.2, z: st.z1 }, { x: st.x1, y: 0.2 + PIRATE.plinth.y, z: st.z1 }, 0.01, 5);
  beam(b, t.iron, { x: ld.x0, y: st.top + 0.2, z: st.z1 }, { x: ld.x1, y: st.top + 0.2, z: st.z1 }, 0.01, 5);
  const L = RIDE_LAYOUTS['pirate-ship'];
  box(b, lib.curbStone, 0.55, 0.05, 0.18, L.queue[0].x, 0.025, 1.45, { r: 0.012 });
  box(b, lib.curbStone, 0.55, 0.05, 0.18, L.exit[L.exit.length - 1].x, 0.025, 1.45, { r: 0.012 });
  queueRails(c, L.queue, PIRATE.plinth.y, 2.5, 1.5);
}

// —— 小型店舖共用 ——
function kiosk(c: Ctx, wall: THREE.Material, roof: THREE.Material, awning: THREE.Material, bodyW: number, bodyX: number): void {
  const { b, lib, fm } = c;
  plinth(c, 1.85, 1.85);
  box(b, wall, bodyW, 0.78, 1.15, bodyX, 0.47, -0.15, { r: 0.04 });
  box(b, roof, bodyW + 0.2, 0.08, 1.4, bodyX, 0.9, -0.1, { r: 0.025 });
  box(b, awning, bodyW + 0.05, 0.025, 0.5, bodyX, 0.76, 0.62, { rotX: 0.38 });
  const glass = new THREE.PlaneGeometry(bodyW * 0.68, 0.3);
  b.addAt(glass, lib.glass, bodyX, 0.57, 0.426);
  glass.dispose();
  box(b, fm.woodBench, bodyW * 0.8, 0.05, 0.16, bodyX, 0.39, 0.48, { r: 0.01 });
}

// —— 漢堡店（2×2） ——
function burgerShop(c: Ctx): void {
  const { b, fm, lib } = c;
  kiosk(c, fm.paintCream, fm.paintRed, fm.stripeRed, 1.5, 0);
  // 屋頂大漢堡招牌
  beam(b, lib.ironPaint, { x: 0.35, y: 0.94, z: -0.1 }, { x: 0.35, y: 1.12, z: -0.1 }, 0.025);
  const x = 0.35;
  const z = -0.1;
  cyl(b, fm.bun, 0.27, 0.25, 0.08, x, 1.16, z, 28);
  cyl(b, fm.patty, 0.29, 0.29, 0.06, x, 1.23, z, 28);
  cyl(b, fm.lettuce, 0.31, 0.31, 0.02, x, 1.27, z, 28);
  const top = new THREE.SphereGeometry(0.27, 28, 12, 0, Math.PI * 2, 0, Math.PI / 2);
  b.addAt(top, fm.bun, x, 1.28, z, 0, 1, 0.62, 1);
  top.dispose();
  // 戶外桌
  cyl(b, fm.woodBench, 0.2, 0.2, 0.03, -0.55, 0.32, 0.62, 20);
  cyl(b, lib.ironPaint, 0.02, 0.03, 0.24, -0.55, 0.2, 0.62, 8);
}

// —— 飲料店（2×2） ——
function drinkShop(c: Ctx): void {
  const { b, fm, lib } = c;
  kiosk(c, fm.paintTeal, fm.paintCream, fm.stripeTeal, 1.1, -0.32);
  // 大杯招牌
  const x = -0.32;
  const z = -0.15;
  cyl(b, fm.paintCream, 0.2, 0.15, 0.42, x, 1.15, z, 28);
  cyl(b, fm.paintTeal, 0.19, 0.18, 0.1, x, 1.17, z, 28);
  cyl(b, fm.paintCream, 0.215, 0.215, 0.04, x, 1.38, z, 28);
  beam(b, fm.paintRed, { x: x + 0.05, y: 1.38, z }, { x: x + 0.12, y: 1.62, z: z + 0.02 }, 0.018);
  // 陽傘桌椅
  const tx = 0.55;
  const tz = 0.25;
  cyl(b, fm.woodBench, 0.22, 0.22, 0.03, tx, 0.33, tz, 20);
  beam(b, lib.ironPaint, { x: tx, y: 0.08, z: tz }, { x: tx, y: 0.95, z: tz }, 0.015);
  const umb = new THREE.ConeGeometry(0.42, 0.16, 16, 1, true);
  b.addAt(umb, fm.stripeTeal, tx, 0.9, tz);
  umb.dispose();
  for (const dz of [-0.3, 0.3]) cyl(b, fm.woodBench, 0.08, 0.08, 0.03, tx + 0.05, 0.22, tz + dz, 14);
}

// —— 公共廁所（2×2） ——
function restroom(c: Ctx): void {
  const { b, fm, lib } = c;
  plinth(c, 1.85, 1.85);
  box(b, fm.stoneWall, 1.6, 0.78, 1.3, 0, 0.47, -0.12, { r: 0.03 });
  box(b, lib.curbStone, 1.66, 0.06, 1.36, 0, 0.11, -0.12, { r: 0.02 });
  // 雙斜屋頂（三角形擠出）
  const s = new THREE.Shape();
  s.moveTo(-0.95, 0);
  s.lineTo(0.95, 0);
  s.lineTo(0, 0.48);
  s.lineTo(-0.95, 0);
  const roof = new THREE.ExtrudeGeometry(s, { depth: 1.55, bevelEnabled: true, bevelThickness: 0.02, bevelSize: 0.02, bevelSegments: 1 });
  roof.translate(0, 0.86, -0.12 - 0.775);
  b.add(roof, fm.slateRoof);
  roof.dispose();
  // 兩扇門與標誌
  const door = new THREE.PlaneGeometry(0.3, 0.52);
  const disc = new THREE.CylinderGeometry(0.07, 0.07, 0.015, 20);
  disc.rotateX(Math.PI / 2);
  for (const [dx, mat] of [[-0.38, fm.paintNavy], [0.38, fm.paintRed]] as const) {
    b.addAt(door, fm.woodBench, dx, 0.36, 0.531);
    b.addAt(disc, mat, dx, 0.72, 0.535);
  }
  door.dispose();
  disc.dispose();
  // 洗手台小牆
  box(b, fm.stoneWall, 0.08, 0.5, 0.35, 0, 0.33, 0.68, { r: 0.02 });
}

// —— 休息長椅（2×1） ——
function bench(c: Ctx): void {
  const { b, fm, lib } = c;
  box(b, lib.paving, 1.9, 0.03, 0.85, 0, 0.015, 0, { r: 0.01 });
  // 座面與椅背木條
  for (const dz of [-0.06, 0.02, 0.1]) box(b, fm.woodBench, 1.0, 0.025, 0.06, 0, 0.18, dz, { r: 0.008 });
  for (const [dy, dz] of [[0.27, -0.13], [0.35, -0.15]]) box(b, fm.woodBench, 1.0, 0.06, 0.025, 0, dy, dz, { r: 0.008, rotX: -0.18 });
  for (const sx of [-0.44, 0.44]) {
    beam(b, lib.ironPaint, { x: sx, y: 0.03, z: 0.12 }, { x: sx, y: 0.18, z: 0.1 }, 0.015, 6);
    beam(b, lib.ironPaint, { x: sx, y: 0.03, z: -0.1 }, { x: sx, y: 0.38, z: -0.16 }, 0.015, 6);
    beam(b, lib.ironPaint, { x: sx, y: 0.18, z: 0.12 }, { x: sx, y: 0.18, z: -0.12 }, 0.012, 6);
  }
  // 路燈與垃圾桶
  beam(b, lib.ironPaint, { x: 0.78, y: 0.03, z: -0.15 }, { x: 0.78, y: 1.15, z: -0.15 }, 0.022, 8);
  sphere(b, lib.lampGlass, 0.07, 0.78, 1.2, -0.15);
  cyl(b, lib.ironPaint, 0.075, 0.07, 0.05, 0.78, 1.28, -0.15, 14);
  cyl(b, lib.ironPaint, 0.085, 0.075, 0.24, -0.78, 0.15, -0.05, 16);
  cyl(b, lib.ironPaint, 0.09, 0.09, 0.02, -0.78, 0.28, -0.05, 16);
}

// —— 景觀樹（1×1） ——
let treeCanopy: THREE.BufferGeometry | null = null;
function parkTree(c: Ctx): void {
  const { b, lib } = c;
  const ring = new THREE.CylinderGeometry(0.4, 0.42, 0.08, 32, 1, true);
  b.addAt(ring, lib.curbStone, 0, 0.04, 0);
  ring.dispose();
  cyl(b, lib.curbStone, 0.42, 0.42, 0.015, 0, 0.0075, 0, 32);
  cyl(b, lib.bark, 0.37, 0.37, 0.02, 0, 0.07, 0, 32);
  cyl(b, lib.bark, 0.04, 0.07, 0.9, 0, 0.5, 0, 9);
  treeCanopy ??= (() => {
    const g = broadleafCanopy(17, 2, 5);
    g.scale(1.05, 1.35, 1.05);
    g.translate(0, 0.62, 0);
    return g;
  })();
  const canopy = new THREE.Mesh(treeCanopy, lib.foliage);
  canopy.castShadow = canopy.receiveShadow = true;
  c.group.add(canopy);
}


// —— 垃圾桶（1×1）：入口（投入口）朝南，滿載時由 LitterView 疊加溢出垃圾 ——
function trashBin(c: Ctx): void {
  const { b, fm, lib } = c;
  cyl(b, lib.curbStone, 0.24, 0.25, 0.04, 0, 0.02, -0.05, 24);
  // 墨綠鑄鐵桶身＋黃銅箍
  cyl(b, fm.binGreen, 0.15, 0.13, 0.36, 0, 0.22, -0.05, 22);
  for (const y of [0.1, 0.34]) cyl(b, lib.brass, 0.155, 0.155, 0.015, 0, y, -0.05, 22, true);
  // 圓頂桶蓋與前方投入口
  const dome = new THREE.SphereGeometry(0.16, 20, 8, 0, Math.PI * 2, 0, Math.PI / 2);
  b.addAt(dome, fm.binGreen, 0, 0.4, -0.05, 0, 1, 0.45, 1);
  dome.dispose();
  box(b, lib.ironPaint, 0.12, 0.05, 0.02, 0, 0.36, 0.09, { r: 0.008 });
  cyl(b, lib.brass, 0.022, 0.022, 0.03, 0, 0.48, -0.05, 10);
}

// —— 員工休息室（2×2）：入口在左前方（本地格 0,1 朝南） ——
function staffRoom(c: Ctx): void {
  const { b, fm, lib } = c;
  plinth(c, 1.85, 1.85);
  box(b, lib.plaster, 1.5, 0.7, 1.1, 0.05, 0.43, -0.2, { r: 0.03 });
  box(b, lib.curbStone, 1.56, 0.06, 1.16, 0.05, 0.11, -0.2, { r: 0.02 });
  // 單斜屋頂（往後傾）
  box(b, lib.roofGreen, 1.7, 0.06, 1.35, 0.05, 0.86, -0.2, { r: 0.02, rotX: -0.16 });
  // 門（左前）、門牌、窗（右前）
  const door = new THREE.PlaneGeometry(0.3, 0.5);
  b.addAt(door, fm.woodBench, -0.45, 0.33, 0.351);
  door.dispose();
  box(b, fm.paintNavy, 0.28, 0.08, 0.015, -0.45, 0.66, 0.355, { r: 0.006 });
  const win = new THREE.PlaneGeometry(0.42, 0.24);
  b.addAt(win, lib.glass, 0.35, 0.5, 0.351);
  win.dispose();
  box(b, fm.woodBench, 0.48, 0.03, 0.04, 0.35, 0.36, 0.37, { r: 0.006 });
  // 門口小雨遮
  box(b, fm.paintNavy, 0.46, 0.025, 0.24, -0.45, 0.66, 0.47, { rotX: 0.25 });
  // 清潔推車（右前）
  box(b, fm.paintMustard, 0.34, 0.2, 0.2, 0.45, 0.2, 0.62, { r: 0.02 });
  cyl(b, fm.binGreen, 0.07, 0.07, 0.16, 0.37, 0.38, 0.62, 14);
  for (const dx of [0.32, 0.58]) {
    const w = new THREE.CylinderGeometry(0.04, 0.04, 0.02, 12);
    w.rotateZ(Math.PI / 2);
    b.addAt(w, lib.ironPaint, dx, 0.06, 0.73);
    w.dispose();
  }
  beam(b, lib.ironPaint, { x: 0.62, y: 0.25, z: 0.62 }, { x: 0.68, y: 0.52, z: 0.62 }, 0.01, 6);
  // 靠牆掃帚
  beam(b, fm.woodBench, { x: 0.82, y: 0.08, z: 0.4 }, { x: 0.72, y: 0.7, z: 0.36 }, 0.012, 6);
  box(b, fm.paintMustard, 0.14, 0.08, 0.04, 0.83, 0.1, 0.4, { r: 0.01 });
}

const BUILDERS: Record<string, (c: Ctx) => void> = {
  carousel,
  'ferris-wheel': ferrisWheel,
  'pirate-ship': pirateShip,
  'burger-shop': burgerShop,
  'drink-shop': drinkShop,
  restroom,
  bench,
  'park-tree': parkTree,
  'trash-bin': trashBin,
  'staff-room': staffRoom,
};

export interface FacilityPrototype {
  readonly object: THREE.Group;
  /** 模型高度（世界單位），用於放置提示圖示 */
  readonly height: number;
}

/** 有外觀主題的模型（遊樂設施）；其他模型一律使用經典原版 */
const THEMED = new Set(['carousel', 'ferris-wheel', 'pirate-ship']);

/**
 * 模型登錄表：模型鍵值＋外觀 → 原型（延遲建立，實例以 clone 共用幾何與材質）。
 * M08-B：每種設施每個外觀只建立一次原型；同外觀的所有設施共用幾何與主題材質。
 */
export class FacilityModelLibrary {
  private readonly cache = new Map<string, FacilityPrototype>();
  private readonly lib: MaterialLibrary;
  private readonly fm: FacilityMaterials;
  readonly themes: RideThemeLibrary;

  constructor(lib: MaterialLibrary, fm: FacilityMaterials) {
    this.lib = lib;
    this.fm = fm;
    this.themes = new RideThemeLibrary(lib, fm);
  }

  /** 已建立的原型數（效能統計） */
  get prototypeCount(): number {
    return this.cache.size;
  }

  has(model: string): boolean {
    return model in BUILDERS;
  }

  get(model: string, skin: RideSkin = DEFAULT_SKIN): FacilityPrototype {
    const theme: RideSkin = THEMED.has(model) ? skin : DEFAULT_SKIN;
    const key = `${model}|${theme}`;
    let proto = this.cache.get(key);
    if (proto) return proto;
    const build = BUILDERS[model];
    if (!build) throw new Error(`No model for ${model}`);
    const group = new THREE.Group();
    const b = new StaticBatcher();
    build({ lib: this.lib, fm: this.fm, t: this.themes.get(theme), b, group });
    const merged = b.build(`${model}-static`);
    for (const child of [...merged.children]) group.add(child);
    group.name = `facility-${model}`;
    group.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        o.castShadow = true;
        o.receiveShadow = true;
        o.matrixAutoUpdate = false;
        o.updateMatrix();
      }
    });
    const bbox = new THREE.Box3().setFromObject(group);
    proto = { object: group, height: bbox.max.y };
    this.cache.set(key, proto);
    return proto;
  }

  dispose(): void {
    for (const p of this.cache.values()) {
      p.object.traverse((o) => {
        if (o instanceof THREE.Mesh) o.geometry.dispose();
      });
    }
    treeCanopy?.dispose();
    treeCanopy = null;
    this.cache.clear();
    this.themes.dispose();
  }
}
