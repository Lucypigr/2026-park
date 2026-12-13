import * as THREE from 'three';
import { CAROUSEL, FERRIS, PIRATE } from '../../rides/rideGeometry';
import type { StaticBatcher } from '../StaticBatcher';
import type { RideThemeMats } from './rideThemes';

/**
 * M08-B：遊樂設施外觀主題的裝飾零件（程式生成，與主體同一個 StaticBatcher 合併，依材質合併為少數 Draw Call）。
 * 只加在不影響遊玩的位置：不覆蓋占地外、出入口、排隊線、座位或乘客位置；可動部件上的裝飾隨部件一起轉動／擺動。
 *  - 海濱度假：三角旗串、救生圈、麻繩索具與小旗。
 *  - 蒸氣工業：齒輪、銅管、鉚釘、鍋爐與煙囪。
 * 經典原版沒有額外裝飾。
 */
interface DecorCtx {
  t: RideThemeMats;
}

export interface DecorTargets {
  /** 可動部件（旋轉木馬轉盤、摩天輪輪體、海盜船船體）的本地座標批次 */
  moving: StaticBatcher;
  /** 固定部分（旋轉木馬為縮放後的底座本地座標；摩天輪與海盜船為占地座標） */
  base: StaticBatcher;
}

export function rideDecor(c: DecorCtx, model: 'carousel' | 'ferris-wheel' | 'pirate-ship', d: DecorTargets): void {
  const skin = c.t.skin;
  if (skin === 'classic') return;
  if (model === 'carousel') (skin === 'seaside' ? carouselSeaside : carouselSteam)(c.t, d);
  else if (model === 'ferris-wheel') (skin === 'seaside' ? ferrisSeaside : ferrisSteam)(c.t, d);
  else (skin === 'seaside' ? pirateSeaside : pirateSteam)(c.t, d);
}

// —— 幾何小工具 ——

const UP = new THREE.Vector3(0, 1, 0);
const m4 = new THREE.Matrix4();
const q = new THREE.Quaternion();
const e = new THREE.Euler();
const one = new THREE.Vector3(1, 1, 1);
const v1 = new THREE.Vector3();
const v2 = new THREE.Vector3();

type V3 = { x: number; y: number; z: number };

function put(b: StaticBatcher, g: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): void {
  q.setFromEuler(e.set(rx, ry, rz));
  b.add(g, mat, m4.compose(v2.set(x, y, z), q, one));
  g.dispose();
}

function beam(b: StaticBatcher, mat: THREE.Material, a: V3, c: V3, r: number, radial = 6): void {
  v1.set(c.x - a.x, c.y - a.y, c.z - a.z);
  const len = v1.length();
  if (len < 1e-4) return;
  const g = new THREE.CylinderGeometry(r, r, len, radial, 1, false);
  q.setFromUnitVectors(UP, v1.normalize());
  b.add(g, mat, m4.compose(v2.set((a.x + c.x) / 2, (a.y + c.y) / 2, (a.z + c.z) / 2), q, one));
  g.dispose();
}

/** 齒輪（沿本地 z 軸的厚度；rx／ry 決定朝向） */
function gear(b: StaticBatcher, mat: THREE.Material, r: number, teeth: number, thick: number, x: number, y: number, z: number, rx = 0, ry = 0): void {
  const s = new THREE.Shape();
  const ri = r * 0.84;
  for (let i = 0; i < teeth * 2; i++) {
    const a0 = (i / (teeth * 2)) * Math.PI * 2;
    const a1 = ((i + 1) / (teeth * 2)) * Math.PI * 2;
    const rr = i % 2 === 0 ? r : ri;
    if (i === 0) s.moveTo(Math.cos(a0) * rr, Math.sin(a0) * rr);
    else s.lineTo(Math.cos(a0) * rr, Math.sin(a0) * rr);
    s.lineTo(Math.cos(a1) * rr, Math.sin(a1) * rr);
  }
  const hole = new THREE.Path();
  hole.absarc(0, 0, r * 0.3, 0, Math.PI * 2, true);
  s.holes.push(hole);
  const g = new THREE.ExtrudeGeometry(s, { depth: thick, bevelEnabled: false, curveSegments: 4 });
  g.translate(0, 0, -thick / 2);
  put(b, g, mat, x, y, z, rx, ry);
}

/** 救生圈：白色圓環＋四段強調色（朝向：環面法線沿 yaw 方向的水平向量） */
function lifeRing(b: StaticBatcher, t: RideThemeMats, x: number, y: number, z: number, yaw: number, R = 0.11): void {
  put(b, new THREE.TorusGeometry(R, R * 0.32, 8, 24), t.cream, x, y, z, 0, yaw);
  for (let k = 0; k < 4; k++) {
    const g = new THREE.TorusGeometry(R, R * 0.335, 8, 6, Math.PI / 5);
    g.rotateZ(k * (Math.PI / 2) - Math.PI / 10);
    put(b, g, t.accent, x, y, z, 0, yaw);
  }
}

/** 三角旗串：兩點之間的繩子與交錯顏色的小三角旗（垂下） */
function bunting(b: StaticBatcher, t: RideThemeMats, a: V3, c: V3, n: number, size = 0.09, sag = 0.06): void {
  const pts: V3[] = [];
  for (let i = 0; i <= n; i++) {
    const u = i / n;
    pts.push({ x: a.x + (c.x - a.x) * u, y: a.y + (c.y - a.y) * u - Math.sin(u * Math.PI) * sag, z: a.z + (c.z - a.z) * u });
  }
  for (let i = 1; i < pts.length; i++) beam(b, t.rope, pts[i - 1], pts[i], 0.006, 4);
  const yaw = Math.atan2(-(c.z - a.z), c.x - a.x);
  for (let i = 0; i < n; i++) {
    const p = pts[i];
    const p2 = pts[i + 1];
    const tri = new THREE.Shape();
    tri.moveTo(-size / 2, 0);
    tri.lineTo(size / 2, 0);
    tri.lineTo(0, -size * 1.3);
    tri.lineTo(-size / 2, 0);
    const g = new THREE.ShapeGeometry(tri);
    put(b, g, i % 2 ? t.cream : t.flag, (p.x + p2.x) / 2, (p.y + p2.y) / 2, (p.z + p2.z) / 2, 0, yaw);
  }
}

/** 小三角旗（旗桿頂） */
function pennant(b: StaticBatcher, mat: THREE.Material, pole: THREE.Material, x: number, y: number, z: number, h: number, yaw = 0): void {
  beam(b, pole, { x, y, z }, { x, y: y + h, z }, 0.01, 5);
  const tri = new THREE.Shape();
  tri.moveTo(0, 0);
  tri.lineTo(0.2, -0.05);
  tri.lineTo(0, -0.1);
  tri.lineTo(0, 0);
  put(b, new THREE.ShapeGeometry(tri), mat, x, y + h, z, 0, yaw);
}

function rivetRing(b: StaticBatcher, mat: THREE.Material, r: number, y: number, n: number, size = 0.022, cz = 0): void {
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    put(b, new THREE.SphereGeometry(size, 6, 4), mat, Math.cos(a) * r, y, cz + Math.sin(a) * r);
  }
}

/** 鍋爐與煙囪（蒸氣工業固定裝飾） */
function boiler(b: StaticBatcher, t: RideThemeMats, x: number, y: number, z: number): void {
  put(b, new THREE.CylinderGeometry(0.2, 0.22, 0.5, 18), t.navy, x, y + 0.25, z);
  for (const h of [0.06, 0.25, 0.44]) put(b, new THREE.TorusGeometry(0.212, 0.012, 6, 24), t.brass, x, y + h, z, Math.PI / 2);
  put(b, new THREE.SphereGeometry(0.2, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2), t.iron, x, y + 0.5, z);
  put(b, new THREE.CylinderGeometry(0.06, 0.07, 0.62, 12), t.iron, x + 0.06, y + 0.82, z - 0.04);
  put(b, new THREE.CylinderGeometry(0.085, 0.07, 0.06, 12), t.brass, x + 0.06, y + 1.15, z - 0.04);
  // 壓力錶
  put(b, new THREE.CylinderGeometry(0.06, 0.06, 0.02, 16), t.cream, x, y + 0.34, z + 0.21, Math.PI / 2);
  beam(b, t.accent, { x: x + 0.15, y: y + 0.1, z: z + 0.1 }, { x: x + 0.15, y: y + 0.42, z: z + 0.1 }, 0.018);
}

// —— 旋轉木馬 ——（座標為原始模型單位；轉盤半徑約 1.75，頂棚 2.02）

function carouselSeaside(t: RideThemeMats, d: DecorTargets): void {
  // 頂棚垂邊下的三角旗串（隨轉盤轉動）
  const n = 12;
  for (let i = 0; i < n; i++) {
    const a0 = (i / n) * Math.PI * 2;
    const a1 = ((i + 1) / n) * Math.PI * 2;
    bunting(d.moving, t, { x: Math.cos(a0) * 1.98, y: 1.25, z: Math.sin(a0) * 1.98 }, { x: Math.cos(a1) * 1.98, y: 1.25, z: Math.sin(a1) * 1.98 }, 3, 0.11, 0.05);
  }
  // 中柱四面的救生圈、頂端小旗
  for (let k = 0; k < 4; k++) {
    const a = (k / 4) * Math.PI * 2 + Math.PI / 4;
    lifeRing(d.moving, t, Math.cos(a) * 0.36, 0.62, Math.sin(a) * 0.36, -a + Math.PI / 2, 0.1);
  }
  pennant(d.moving, t.flag, t.iron, 0, 2.42, 0, 0.32);
  // 底座外緣的麻繩
  d.base.add(new THREE.TorusGeometry(1.93, 0.022, 6, 64).rotateX(Math.PI / 2).translate(0, 0.1, 0), t.rope);
}

function carouselSteam(t: RideThemeMats, d: DecorTargets): void {
  // 中柱外的大齒輪與銅管、頂棚邊緣鉚釘、頂端煙囪
  gear(d.moving, t.brass, 0.46, 16, 0.05, 0, 0.62, 0, Math.PI / 2);
  gear(d.moving, t.accent, 0.3, 12, 0.04, 0, 1.12, 0, Math.PI / 2);
  for (let k = 0; k < 4; k++) {
    const a = (k / 4) * Math.PI * 2;
    beam(d.moving, t.accent, { x: Math.cos(a) * 0.36, y: 0.2, z: Math.sin(a) * 0.36 }, { x: Math.cos(a) * 0.36, y: 1.32, z: Math.sin(a) * 0.36 }, 0.022);
  }
  rivetRing(d.moving, t.brass, 2.03, 1.3, 32, 0.02);
  rivetRing(d.moving, t.brass, 2.03, 1.4, 32, 0.02);
  d.moving.add(new THREE.CylinderGeometry(0.07, 0.09, 0.34, 14).translate(0, 2.52, 0), t.iron);
  d.moving.add(new THREE.CylinderGeometry(0.1, 0.075, 0.06, 14).translate(0, 2.71, 0), t.brass);
  // 底座外緣的鉚釘鐵環
  d.base.add(new THREE.TorusGeometry(1.94, 0.025, 6, 64).rotateX(Math.PI / 2).translate(0, 0.1, 0), t.iron);
  rivetRing(d.base, t.brass, 1.94, 0.12, 24, 0.02);
  void CAROUSEL;
}

// —— 摩天輪 ——（moving：輪心為原點；base：占地座標）

function ferrisSeaside(t: RideThemeMats, d: DecorTargets): void {
  const R = FERRIS.R;
  // 輪圈上的小三角旗（車廂之間）
  for (let i = 0; i < FERRIS.cabins; i++) {
    const a = ((i + 0.5) / FERRIS.cabins) * Math.PI * 2;
    const x = Math.cos(a) * (R + 0.02);
    const y = Math.sin(a) * (R + 0.02);
    const tri = new THREE.Shape();
    tri.moveTo(0, 0.06);
    tri.lineTo(0.14, 0);
    tri.lineTo(0, -0.06);
    tri.lineTo(0, 0.06);
    put(d.moving, new THREE.ShapeGeometry(tri), i % 2 ? t.cream : t.flag, x, y, 0, 0, 0, a);
  }
  // 輪轂兩側救生圈
  for (const sz of [-1, 1]) lifeRing(d.moving, t, 0, 0, sz * 0.33, sz > 0 ? 0 : Math.PI, 0.13);
  // 支架之間的旗串（後方，不擋登乘平台）與 A 字架上的救生圈
  const cy = FERRIS.cy;
  bunting(d.base, t, { x: -1.2, y: 1.2, z: -0.66 }, { x: 0, y: cy - 0.25, z: -0.47 }, 6, 0.1, 0.08);
  bunting(d.base, t, { x: 0, y: cy - 0.25, z: -0.47 }, { x: 1.2, y: 1.2, z: -0.66 }, 6, 0.1, 0.08);
  lifeRing(d.base, t, -1.05, 0.72, 0.72, 0, 0.12);
  lifeRing(d.base, t, 1.05, 0.72, 0.72, 0, 0.12);
  // 後方角落：繫船柱與麻繩
  for (const x of [-2.1, 2.1]) {
    d.base.add(new THREE.CylinderGeometry(0.06, 0.07, 0.26, 12).translate(x, FERRIS.plinth.y + 0.13, -1.1), t.navy);
    d.base.add(new THREE.TorusGeometry(0.075, 0.02, 6, 16).rotateX(Math.PI / 2).translate(x, FERRIS.plinth.y + 0.2, -1.1), t.rope);
  }
}

function ferrisSteam(t: RideThemeMats, d: DecorTargets): void {
  // 輪轂兩側的大齒輪（隨輪體轉動）與輪圈鉚釘
  for (const sz of [-1, 1]) {
    gear(d.moving, t.brass, 0.42, 18, 0.05, 0, 0, sz * 0.34);
    gear(d.moving, t.accent, 0.22, 10, 0.04, 0, 0, sz * 0.38);
    for (let i = 0; i < 32; i++) {
      const a = (i / 32) * Math.PI * 2;
      put(d.moving, new THREE.SphereGeometry(0.016, 6, 4), t.brass, Math.cos(a) * FERRIS.R, Math.sin(a) * FERRIS.R, sz * 0.27);
    }
  }
  // 後方鍋爐與通往輪軸的銅管
  const y0 = FERRIS.plinth.y;
  boiler(d.base, t, -2.0, y0, -0.95);
  beam(d.base, t.accent, { x: -1.85, y: y0 + 0.42, z: -0.85 }, { x: -1.0, y: y0 + 0.42, z: -0.85 }, 0.025);
  beam(d.base, t.accent, { x: -1.0, y: y0 + 0.42, z: -0.85 }, { x: -0.2, y: FERRIS.cy - 0.2, z: -0.55 }, 0.025);
  // 支架上的鉚釘板
  for (const sx of [-1, 1])
    for (const sz of [-1, 1]) {
      d.base.add(new THREE.BoxGeometry(0.22, 0.16, 0.03).translate(sx * 0.95, 0.95, sz * 0.63), t.brass);
    }
}

// —— 海盜船 ——（moving：支點為原點；base：占地座標）

function pirateSeaside(t: RideThemeMats, d: DecorTargets): void {
  const dy = -PIRATE.pivotY;
  // 船身兩側救生圈
  for (const sz of [-1, 1]) for (const x of [-1.2, 1.2]) lifeRing(d.moving, t, x, 0.62 + dy, sz * 0.49, sz > 0 ? 0 : Math.PI, 0.1);
  // 桅杆索具與旗串（桅杆在 x=1.55）
  const top = { x: 1.55, y: 2.0 + dy, z: 0 };
  for (const sz of [-1, 1]) beam(d.moving, t.rope, top, { x: 1.95, y: 0.66 + dy, z: sz * 0.36 }, 0.007, 4);
  bunting(d.moving, t, top, { x: -1.95, y: 0.72 + dy, z: 0 }, 12, 0.09, 0.12);
  // 船首小旗
  pennant(d.moving, t.flag, t.iron, -1.95, 0.7 + dy, 0, 0.3, Math.PI);
}

function pirateSteam(t: RideThemeMats, d: DecorTargets): void {
  const dy = -PIRATE.pivotY;
  // 船身上緣的鉚釘列與船尾煙囪
  for (const sz of [-1, 1]) {
    for (let i = 0; i <= 16; i++) put(d.moving, new THREE.SphereGeometry(0.018, 6, 4), t.brass, -1.6 + i * 0.2, 0.86 + dy, sz * 0.47);
  }
  d.moving.add(new THREE.CylinderGeometry(0.08, 0.1, 0.5, 14).translate(-1.6, 1.18 + dy, 0), t.iron);
  d.moving.add(new THREE.CylinderGeometry(0.11, 0.085, 0.06, 14).translate(-1.6, 1.45 + dy, 0), t.brass);
  // 支點兩端的齒輪（固定）與支架上的銅管
  const z0 = PIRATE.z0;
  for (const sz of [-1, 1]) {
    gear(d.base, t.brass, 0.3, 14, 0.05, 0, PIRATE.pivotY + 0.08, z0 + sz * 1.17);
    beam(d.base, t.accent, { x: -1.55, y: 0.35, z: z0 + sz * 1.1 }, { x: -0.25, y: PIRATE.pivotY - 0.15, z: z0 + sz * 1.1 }, 0.022);
  }
}

// —— M10 機械式設施：固定部分的主題裝飾（操作亭與高處吊點；不影響座位、排隊線與出入口） ——

export interface MechDecorAnchors {
  /** 操作亭位置與朝向（裝飾掛在亭子側面與屋頂） */
  readonly booth: { readonly x: number; readonly z: number; readonly rot: number };
  /** 三角旗串的高處吊點與兩個落點（占地內） */
  readonly top: V3;
  readonly ends: readonly [V3, V3];
}

export function mechDecor(t: RideThemeMats, b: StaticBatcher, a: MechDecorAnchors): void {
  if (t.skin === 'classic') return;
  const { x, z, rot } = a.booth;
  const side = (dx: number, dy: number, dz: number): V3 => ({ x: x + dx * Math.cos(rot) + dz * Math.sin(rot), y: dy, z: z - dx * Math.sin(rot) + dz * Math.cos(rot) });
  if (t.skin === 'seaside') {
    for (const e of a.ends) bunting(b, t, a.top, e, 8, 0.08, 0.12);
    const ring = side(0, 0.24, 0.16);
    lifeRing(b, t, ring.x, ring.y, ring.z, rot, 0.07);
    const p = side(0.12, 0.41, -0.08);
    pennant(b, t.flag, t.iron, p.x, p.y, p.z, 0.28, rot);
  } else {
    const g = side(0.17, 0.22, 0);
    gear(b, t.brass, 0.1, 12, 0.025, g.x, g.y, g.z, 0, rot + Math.PI / 2);
    const g2 = side(0.17, 0.32, 0.1);
    gear(b, t.iron, 0.06, 9, 0.02, g2.x, g2.y, g2.z, 0, rot + Math.PI / 2);
    const p0 = side(-0.12, 0.42, -0.1);
    const p1 = side(-0.12, 0.62, -0.1);
    beam(b, t.brass, { x: p0.x, y: p0.y, z: p0.z }, p1, 0.025, 10);
    put(b, new THREE.CylinderGeometry(0.035, 0.03, 0.05, 12), t.iron, p1.x, p1.y + 0.02, p1.z);
    for (const e of a.ends) beam(b, t.accent, { x: e.x, y: 0.02, z: e.z }, { x: e.x, y: 0.3, z: e.z }, 0.02, 8);
  }
}
