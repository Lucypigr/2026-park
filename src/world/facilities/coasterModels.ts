import * as THREE from 'three';
import { BLUEPRINTS, isCoasterModel, type CoasterBlueprint, type CoasterModel, type CoasterStyle } from '../../rides/coaster/blueprints';
import { buildCoaster } from '../../rides/coaster/coaster';
import { coasterLayout } from '../../rides/coaster/coasterRides';
import { carOffset } from '../../rides/coaster/physics';
import { frameAt, newFrame, SEG_TYPES, type TrackPath } from '../../rides/coaster/track';
import { StaticBatcher } from '../StaticBatcher';
import { beam, box, cyl, queueRails, sphere, type Ctx } from './modelKit';
import type { RideThemeMats } from './rideThemes';

/**
 * M10 雲霄飛車模型（程式生成，寫實微縮模型風）。
 *  - 軌道、支架、車站全部由 rides/coaster 的軌道取樣（TrackPath）產生，與模擬、驗證、乘客座位共用同一條曲線。
 *  - 靜態部分依材質合併（StaticBatcher）；列車每種材質一個 InstancedMesh（每節車廂一個實例），
 *    由 applyCoasterPose 以模擬的動畫值（列車前端弧長 s）每幀更新，乘客座位使用相同的車廂框架。
 *  - 四種風格：家庭（低矮單管支柱）、木製（木造桁架、木軌枕）、鋼製（雙軌＋管狀脊樑、迴環）、彈射（三角桁架＋線性馬達）。
 *  - 顏色經外觀主題的材質角色取得，三種外觀共用同一套幾何。
 */

const TYPE = (name: (typeof SEG_TYPES)[number]) => SEG_TYPES.indexOf(name);
const T_STATION = TYPE('station');
const T_LIFT = TYPE('lift');
const T_LAUNCH = TYPE('launch');
const T_BRAKE = TYPE('brake');
const T_LOOP = TYPE('loop');

/** 各風格的軌道尺寸（地格；1 格≈3 公尺） */
interface TrackLook {
  gauge: number;
  railR: number;
  /** 脊樑（null＝無） */
  spine: { u: number; r: number } | null;
  /** 軌枕間距（取樣數）與尺寸 */
  tieEvery: number;
  tie: { w: number; h: number; d: number; u: number };
  /** 支柱間距（地格）與半徑 */
  supportEvery: number;
  supportR: number;
}

const LOOKS: Record<CoasterStyle, TrackLook> = {
  family: { gauge: 0.075, railR: 0.014, spine: { u: -0.07, r: 0.026 }, tieEvery: 5, tie: { w: 0.2, h: 0.022, d: 0.03, u: -0.03 }, supportEvery: 0.9, supportR: 0.024 },
  wooden: { gauge: 0.085, railR: 0, spine: null, tieEvery: 2, tie: { w: 0.32, h: 0.024, d: 0.045, u: -0.05 }, supportEvery: 0.55, supportR: 0.016 },
  steel: { gauge: 0.085, railR: 0.017, spine: { u: -0.1, r: 0.04 }, tieEvery: 5, tie: { w: 0.22, h: 0.02, d: 0.026, u: -0.035 }, supportEvery: 1.05, supportR: 0.038 },
  launch: { gauge: 0.085, railR: 0.017, spine: { u: -0.13, r: 0.024 }, tieEvery: 4, tie: { w: 0.22, h: 0.02, d: 0.026, u: -0.035 }, supportEvery: 1.1, supportR: 0.036 },
};

interface StyleMats {
  rail: THREE.Material;
  spine: THREE.Material;
  tie: THREE.Material;
  support: THREE.Material;
  roof: THREE.Material;
  trim: THREE.Material;
}

function styleMats(style: CoasterStyle, t: RideThemeMats): StyleMats {
  switch (style) {
    case 'family':
      return { rail: t.primary, spine: t.primary, tie: t.navy, support: t.cream, roof: t.canopy, trim: t.mustard };
    case 'wooden':
      return { rail: t.iron, spine: t.wood, tie: t.deck, support: t.wood, roof: t.primary, trim: t.cream };
    case 'steel':
      return { rail: t.teal, spine: t.teal, tie: t.navy, support: t.cream, roof: t.navy, trim: t.mustard };
    default:
      return { rail: t.steel, spine: t.primary, tie: t.navy, support: t.navy, roof: t.primary, trim: t.cream };
  }
}

// —— 曲線取樣工具 ——

const m4 = new THREE.Matrix4();
const xa = new THREE.Vector3();
const ya = new THREE.Vector3();
const za = new THREE.Vector3();

/** 取樣 i 的框架（位置＋右／上／切線），i 會循環 */
function sample(path: TrackPath, i: number) {
  const k = ((i % path.n) + path.n) % path.n;
  const a = k * 3;
  return {
    px: path.pos[a], py: path.pos[a + 1], pz: path.pos[a + 2],
    tx: path.tan[a], ty: path.tan[a + 1], tz: path.tan[a + 2],
    ux: path.up[a], uy: path.up[a + 1], uz: path.up[a + 2],
    rx: path.right[a], ry: path.right[a + 1], rz: path.right[a + 2],
    type: path.type[k],
  };
}

/** 取樣 i 的「車廂座標」矩陣：本地 +X＝左（−右）、+Y＝軌道上方、+Z＝前進 */
function frameMatrix(path: TrackPath, i: number, du = 0, out = m4): THREE.Matrix4 {
  const f = sample(path, i);
  xa.set(-f.rx, -f.ry, -f.rz);
  ya.set(f.ux, f.uy, f.uz);
  za.set(f.tx, f.ty, f.tz);
  out.makeBasis(xa, ya, za);
  out.setPosition(f.px + f.ux * du, f.py + f.uy * du, f.pz + f.uz * du);
  return out;
}

/**
 * 沿軌道掃出斷面（profile 為車廂座標的 [右, 上] 點，封閉多邊形）。
 * 從取樣 i0 到 i1（含；i1 可超過 n 表示繞回），每 step 個取樣一圈。
 */
function sweep(b: StaticBatcher, mat: THREE.Material, path: TrackPath, profile: readonly [number, number][], i0 = 0, i1 = path.n, step = 2): void {
  const rings: number[] = [];
  for (let i = i0; i < i1; i += step) rings.push(i);
  rings.push(i1);
  if (rings.length < 2) return;
  const m = profile.length;
  const pos = new Float32Array(rings.length * (m + 1) * 3);
  let w = 0;
  for (const i of rings) {
    const f = sample(path, i);
    for (let j = 0; j <= m; j++) {
      const [r, u] = profile[j % m];
      pos[w++] = f.px + f.rx * r + f.ux * u;
      pos[w++] = f.py + f.ry * r + f.uy * u;
      pos[w++] = f.pz + f.rz * r + f.uz * u;
    }
  }
  const idx: number[] = [];
  for (let k = 0; k < rings.length - 1; k++) {
    for (let j = 0; j < m; j++) {
      const a = k * (m + 1) + j;
      const c = a + m + 1;
      idx.push(a, c, a + 1, a + 1, c, c + 1);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  b.add(g, mat);
  g.dispose();
}

const circle = (r: number, cx: number, cy: number, n = 8): [number, number][] =>
  Array.from({ length: n }, (_, k) => [cx + Math.cos((-k / n) * Math.PI * 2) * r, cy + Math.sin((-k / n) * Math.PI * 2) * r] as [number, number]);
const rect = (w: number, h: number, cx: number, cy: number): [number, number][] => {
  const c = Math.min(w, h) * 0.18;
  const x0 = cx - w / 2;
  const x1 = cx + w / 2;
  const y0 = cy - h / 2;
  const y1 = cy + h / 2;
  return [[x0 + c, y0], [x1 - c, y0], [x1, y0 + c], [x1, y1 - c], [x1 - c, y1], [x0 + c, y1], [x0, y1 - c], [x0, y0 + c]].reverse() as [number, number][];
};

/** 連續同類型的取樣區間（例如鏈條、彈射段） */
function runsOf(path: TrackPath, type: number): [number, number][] {
  const out: [number, number][] = [];
  let start = -1;
  for (let i = 0; i <= path.n; i++) {
    const on = i < path.n && path.type[i] === type;
    if (on && start < 0) start = i;
    if (!on && start >= 0) {
      out.push([start, i - 1]);
      start = -1;
    }
  }
  return out;
}

/** 軌道附近的取樣索引（水平格狀雜湊），用於支柱避開下方或上方的其他軌道 */
class SampleGrid {
  private readonly cells = new Map<string, number[]>();
  constructor(private readonly path: TrackPath, private readonly cell = 0.25) {
    for (let i = 0; i < path.n; i++) {
      const key = this.key(path.pos[i * 3], path.pos[i * 3 + 2]);
      let list = this.cells.get(key);
      if (!list) this.cells.set(key, (list = []));
      list.push(i);
    }
  }
  private key(x: number, z: number): string {
    return `${Math.floor(x / this.cell)},${Math.floor(z / this.cell)}`;
  }
  /** 鉛直線 (x, z) 從地面到 yTop 之間，是否穿過距離 self 取樣較遠的其他軌道 */
  blocked(x: number, z: number, yTop: number, self: number, radius: number): boolean {
    const p = this.path;
    const cx = Math.floor(x / this.cell);
    const cz = Math.floor(z / this.cell);
    const near = Math.round(0.6 / p.ds);
    for (let a = cx - 1; a <= cx + 1; a++) {
      for (let c = cz - 1; c <= cz + 1; c++) {
        for (const i of this.cells.get(`${a},${c}`) ?? []) {
          let d = Math.abs(i - self);
          d = Math.min(d, p.n - d);
          if (d < near) continue;
          const y = p.pos[i * 3 + 1];
          if (y > yTop + 0.02) continue;
          if (Math.hypot(p.pos[i * 3] - x, p.pos[i * 3 + 2] - z) < radius) return true;
        }
      }
    }
    return false;
  }
}

// —— 軌道 ——

function buildTrack(c: Ctx, bp: CoasterBlueprint, path: TrackPath, M: StyleMats): void {
  const { b } = c;
  const L = LOOKS[bp.style];
  const g = L.gauge;
  if (bp.style === 'wooden') {
    // 木製：疊合木軌（深色木材）＋上方鋼製行走板
    for (const s of [-1, 1]) {
      sweep(b, M.spine, path, rect(0.05, 0.05, s * g, -0.035));
      sweep(b, M.rail, path, rect(0.034, 0.012, s * g, -0.004));
    }
    // 兩側護木（扶手狀縱樑）
    for (const s of [-1, 1]) sweep(b, M.support, path, rect(0.022, 0.03, s * 0.16, -0.06), 0, path.n, 3);
  } else {
    for (const s of [-1, 1]) sweep(b, M.rail, path, circle(L.railR, s * g, -L.railR, 8));
    if (L.spine) sweep(b, M.spine, path, circle(L.spine.r, 0, L.spine.u, 10), 0, path.n, 2);
    if (bp.style === 'launch') {
      // 三角桁架：兩條上弦管＋下方主管（spine）
      for (const s of [-1, 1]) sweep(b, M.spine, path, circle(0.014, s * 0.05, -0.06, 6), 0, path.n, 3);
    }
  }
  // 軌枕與連接件
  const tie = new THREE.BoxGeometry(L.tie.w, L.tie.h, L.tie.d);
  for (let i = 0; i < path.n; i += L.tieEvery) {
    b.add(tie, M.tie, frameMatrix(path, i, L.tie.u));
    if (L.spine && bp.style !== 'wooden') {
      // 軌枕到脊樑的斜撐（相鄰兩個軌枕一組）
      if ((i / L.tieEvery) % 2 === 0) {
        const f = sample(path, i);
        const sp = { x: f.px + f.ux * L.spine.u, y: f.py + f.uy * L.spine.u, z: f.pz + f.uz * L.spine.u };
        for (const s of [-1, 1]) {
          const r = { x: f.px + f.rx * s * g + f.ux * L.tie.u, y: f.py + f.ry * s * g + f.uy * L.tie.u, z: f.pz + f.rz * s * g + f.uz * L.tie.u };
          beam(b, M.tie, r, sp, 0.007, 5);
        }
      }
    }
  }
  tie.dispose();
  // 鏈條（升坡段中央）、煞車鰭片、彈射線性馬達鰭片、車站輪胎
  const chain = new THREE.BoxGeometry(0.03, 0.012, 0.05);
  for (const [a, e] of runsOf(path, T_LIFT)) {
    sweep(b, c.t.navy, path, rect(0.026, 0.012, 0, -0.012), a, e, 2);
    for (let i = a; i <= e; i += 2) b.add(chain, c.t.steel, frameMatrix(path, i, -0.004));
  }
  chain.dispose();
  const fin = new THREE.BoxGeometry(0.008, 0.05, 0.14);
  for (const [a, e] of runsOf(path, T_BRAKE)) for (let i = a + 2; i <= e - 2; i += 4) b.add(fin, c.lib.brass, frameMatrix(path, i, -0.05));
  for (const [a, e] of runsOf(path, T_LAUNCH)) {
    for (let i = a; i <= e; i += 3) {
      b.add(fin, M.trim, frameMatrix(path, i, -0.05));
      // 線性馬達的定子（兩側深色長條）
    }
    for (const s of [-1, 1]) sweep(b, c.t.navy, path, rect(0.016, 0.05, s * 0.022, -0.06), a, e, 3);
  }
  fin.dispose();
  const tyre = new THREE.CylinderGeometry(0.022, 0.022, 0.02, 12);
  tyre.rotateZ(Math.PI / 2);
  for (const [a, e] of runsOf(path, T_STATION)) for (let i = a + 3; i <= e; i += 6) b.add(tyre, c.lib.asphalt, frameMatrix(path, i, -0.03));
  tyre.dispose();
}

// —— 支架 ——

function buildSupports(c: Ctx, bp: CoasterBlueprint, path: TrackPath, M: StyleMats): void {
  const { b } = c;
  const L = LOOKS[bp.style];
  const st = bp.station;
  const grid = new SampleGrid(path);
  const every = Math.max(2, Math.round(L.supportEvery / path.ds));
  const hx = bp.size.w / 2 - 0.05;
  const hz = bp.size.d / 2 - 0.05;
  // 排隊區與月台不立支柱（validate 已確保經過排隊區上方的軌道夠高）
  const inQueue = (x: number, z: number) => z > st.platformZ0 - 0.06 && Math.abs(x) < hx + 1;
  const footing = new THREE.CylinderGeometry(L.supportR * 2.1, L.supportR * 2.4, 0.04, 14);
  for (let i = 0; i < path.n; i += every) {
    const f = sample(path, i);
    if (f.type === T_STATION) continue;
    if (f.uy < 0.55) continue; // 倒轉（迴環上半）不設落地支柱
    const under = bp.style === 'wooden' ? 0.07 : L.spine ? -L.spine.u + L.spine.r : 0.05;
    const top = { x: f.px - f.ux * under, y: f.py - f.uy * under, z: f.pz - f.uz * under };
    if (top.y < 0.1) {
      // 貼地段：短墩
      if (i % (every * 2) === 0) box(b, c.lib.curbStone, 0.12, Math.max(0.02, top.y), 0.12, top.x, Math.max(0.01, top.y / 2), top.z, { r: 0.01 });
      continue;
    }
    if (bp.style === 'wooden') {
      // 木造桁架（兩支立柱＋水平橫木＋交叉斜撐）
      let hxv = f.rx;
      let hzv = f.rz;
      const hl = Math.hypot(hxv, hzv) || 1;
      hxv /= hl;
      hzv /= hl;
      const w = 0.19;
      const posts = [-1, 1].map((s) => ({ x: top.x + hxv * w * s, z: top.z + hzv * w * s }));
      if (posts.some((p) => inQueue(p.x, p.z) || Math.abs(p.x) > hx || Math.abs(p.z) > hz || grid.blocked(p.x, p.z, top.y - 0.05, i, 0.16))) continue;
      for (const p of posts) {
        beam(b, M.support, { x: p.x, y: 0, z: p.z }, { x: p.x, y: top.y, z: p.z }, 0.018, 5);
        box(b, c.lib.curbStone, 0.07, 0.03, 0.07, p.x, 0.015, p.z);
      }
      const levels = Math.max(1, Math.floor(top.y / 0.38));
      for (let k = 1; k <= levels; k++) {
        const y = Math.min(top.y, k * 0.38);
        const y0 = (k - 1) * 0.38;
        beam(b, M.support, { x: posts[0].x, y, z: posts[0].z }, { x: posts[1].x, y, z: posts[1].z }, 0.011, 4);
        const [p, q] = k % 2 ? posts : [posts[1], posts[0]];
        beam(b, M.support, { x: p.x, y: y0, z: p.z }, { x: q.x, y, z: q.z }, 0.008, 4);
      }
      beam(b, M.support, { x: posts[0].x, y: top.y, z: posts[0].z }, { x: posts[1].x, y: top.y, z: posts[1].z }, 0.014, 4);
      continue;
    }
    if (inQueue(top.x, top.z) || Math.abs(top.x) > hx || Math.abs(top.z) > hz) continue;
    if (grid.blocked(top.x, top.z, top.y - 0.06, i, 0.12)) continue;
    beam(b, M.support, { x: top.x, y: 0.02, z: top.z }, top, L.supportR, 10);
    b.addAt(footing, c.lib.curbStone, top.x, 0.02, top.z);
    // 高支柱加上斜撐腳（鋼製／彈射）
    if (top.y > 2.2 && bp.style !== 'family') {
      for (const s of [-1, 1]) {
        const fx = top.x + f.rx * s * 0.45;
        const fz = top.z + f.rz * s * 0.45;
        if (inQueue(fx, fz) || Math.abs(fx) > hx || Math.abs(fz) > hz || grid.blocked(fx, fz, top.y * 0.55, i, 0.12)) continue;
        beam(b, M.support, { x: fx, y: 0.02, z: fz }, { x: top.x, y: top.y * 0.55, z: top.z }, L.supportR * 0.6, 8);
        b.addAt(footing, c.lib.curbStone, fx, 0.02, fz, 0, 0.7, 1, 0.7);
      }
    }
  }
  footing.dispose();
  // 迴環：兩側落地 A 形支架（扶住迴環下半）
  for (const [a, e] of runsOf(path, T_LOOP)) {
    const fa = sample(path, a + Math.round((e - a) * 0.22));
    const fe = sample(path, a + Math.round((e - a) * 0.78));
    for (const f of [fa, fe]) {
      beam(b, M.support, { x: f.px, y: 0.02, z: f.pz }, { x: f.px, y: f.py - 0.1, z: f.pz }, L.supportR * 0.8, 8);
    }
  }
}

// —— 車站、排隊區、入口 ——

function buildStation(c: Ctx, bp: CoasterBlueprint, M: StyleMats): void {
  const { b, lib, t } = c;
  const st = bp.station;
  const W = bp.size.w;
  const D = bp.size.d;
  const lay = coasterLayout(bp.model);
  const x0 = st.x0 - 0.25;
  const x1 = st.x1 + 0.35;
  const cx = (x0 + x1) / 2;
  const len = x1 - x0;
  // 車站地坪（軌道下方）與月台
  box(b, lib.curbStone, len + 0.2, 0.06, st.platformZ0 - (st.z - 0.45), cx, 0.03, (st.platformZ0 + st.z - 0.45) / 2, { r: 0.015 });
  box(b, t.deck, len, st.platformY, st.platformZ1 - st.platformZ0, cx, st.platformY / 2, (st.platformZ0 + st.platformZ1) / 2, { r: 0.012 });
  // 月台黃色安全線
  box(b, t.mustard, len - 0.04, 0.004, 0.025, cx, st.platformY + 0.002, st.platformZ0 + 0.03);
  // 月台後方（軌道另一側）操作台
  box(b, t.cream, 0.34, 0.36, 0.24, x0 + 0.3, 0.18, st.z - 0.38, { r: 0.02 });
  box(b, lib.glass, 0.28, 0.12, 0.01, x0 + 0.3, 0.27, st.z - 0.255);
  box(b, M.roof, 0.4, 0.04, 0.3, x0 + 0.3, 0.38, st.z - 0.38, { r: 0.012 });
  // 屋頂：四根立柱＋屋頂板（家庭款為條紋帆布、木製款為斜屋頂）
  const zb = st.z - 0.42;
  const zf = st.platformZ1 - 0.05;
  const roofY = bp.style === 'family' ? 1.0 : 1.2;
  const posts = Math.max(2, Math.round(len / 1.4) + 1);
  for (let k = 0; k < posts; k++) {
    const x = x0 + 0.08 + ((len - 0.16) * k) / (posts - 1);
    beam(b, t.iron, { x, y: 0, z: zb }, { x, y: roofY, z: zb }, 0.022, 8);
    beam(b, t.iron, { x, y: st.platformY, z: zf }, { x, y: roofY, z: zf }, 0.022, 8);
  }
  const depth = zf - zb + 0.3;
  const zc = (zb + zf) / 2;
  // 屋頂為開放式格柵（微縮模型可看見下方列車與乘客）：前後主樑＋橫向格條
  for (const z of [zb, zf]) box(b, M.trim, len + 0.3, 0.05, 0.05, cx, roofY, z, { r: 0.01 });
  for (let x = x0 - 0.1; x <= x1 + 0.1; x += 0.7) box(b, t.iron, 0.04, 0.04, depth, x, roofY + 0.045, zc, { r: 0.008 });
  const slatGap = bp.style === 'wooden' ? 0.11 : 0.14;
  for (let x = x0 - 0.12; x <= x1 + 0.12; x += slatGap) box(b, M.roof, 0.045, 0.025, depth - 0.04, x, roofY + 0.08, zc, { r: 0.006 });
  if (bp.style === 'family') {
    // 家庭款：前緣條紋布簾
    for (let k = 0, x = x0 - 0.1; x <= x1 + 0.1; x += 0.2, k++) box(b, k % 2 ? t.cream : t.primary, 0.2, 0.1, 0.012, x + 0.1, roofY - 0.06, zf + 0.15);
  }
  // 站名招牌（面向排隊區）
  box(b, t.cream, 1.1, 0.2, 0.03, cx, roofY + 0.2, zf + 0.14, { r: 0.015 });
  box(b, M.trim, 1.0, 0.13, 0.012, cx, roofY + 0.2, zf + 0.16, { r: 0.01 });
  // 登乘階梯（隊首走上月台）與出口坡道
  const bx = lay.board[0].x;
  for (let k = 0; k < 2; k++) box(b, lib.curbStone, 0.3, st.platformY * (1 - k * 0.5), 0.1, bx, (st.platformY * (1 - k * 0.5)) / 2, st.platformZ1 + 0.05 + k * 0.1);
  const ex = lay.exit[1].x;
  box(b, lib.curbStone, 0.3, st.platformY * 0.5, 0.14, ex, st.platformY * 0.25, st.platformZ1 + 0.07);
  // 月台前緣欄杆（留出登乘口與出口）
  const gaps = [bx, Math.min(st.x1 + 0.1, ex)];
  for (let x = x0 + 0.05; x < x1 - 0.05; x += 0.3) {
    if (gaps.some((g) => Math.abs(x - g) < 0.25)) continue;
    beam(b, t.iron, { x, y: st.platformY, z: st.platformZ1 - 0.02 }, { x, y: st.platformY + 0.18, z: st.platformZ1 - 0.02 }, 0.008, 5);
    const xn = Math.min(x + 0.3, x1 - 0.05);
    if (!gaps.some((g) => Math.abs(xn - g) < 0.25)) beam(b, t.brass, { x, y: st.platformY + 0.18, z: st.platformZ1 - 0.02 }, { x: xn, y: st.platformY + 0.18, z: st.platformZ1 - 0.02 }, 0.007, 5);
  }
  // 排隊區地面、欄杆與入口拱門
  const qz0 = st.platformZ1 + 0.02;
  const qz1 = D / 2 - 0.02;
  box(b, lib.paving, W - 0.1, 0.02, qz1 - qz0, 0, 0.01, (qz0 + qz1) / 2);
  queueRails(c, lay.queue, 0.02, W / 2, D / 2);
  const q0 = lay.queue[0];
  const e1 = lay.exit[lay.exit.length - 1];
  for (const [x, label] of [[q0.x, M.roof], [e1.x, t.cream]] as const) {
    for (const s of [-1, 1]) beam(b, t.iron, { x: x + s * 0.2, y: 0, z: D / 2 - 0.06 }, { x: x + s * 0.2, y: 0.6, z: D / 2 - 0.06 }, 0.016, 6);
    box(b, label, 0.5, 0.12, 0.03, x, 0.6, D / 2 - 0.06, { r: 0.012 });
  }
  box(b, t.mustard, 0.42, 0.06, 0.012, q0.x, 0.6, D / 2 - 0.04, { r: 0.006 });
  sphere(b, lib.lampGlass, 0.025, q0.x, 0.7, D / 2 - 0.06);
}

// —— 列車 ——

/** 由靜態部件建立重複部件（每種材質一個 InstancedMesh，userData.coasterPart＝部件名稱） */
function trainPart(c: Ctx, name: string, count: number, build: (b: StaticBatcher) => void, colorMat?: THREE.Material, colors?: readonly string[]): void {
  const sb = new StaticBatcher();
  build(sb);
  const g = sb.build(name, { palette: true, separate: colorMat ? new Set([colorMat]) : undefined });
  const color = new THREE.Color();
  for (const child of [...g.children]) {
    const m = child as THREE.Mesh;
    const im = new THREE.InstancedMesh(m.geometry, m.material as THREE.Material, count);
    im.name = `coaster-${name}`;
    im.userData.coasterPart = name;
    im.frustumCulled = false;
    im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    if (colorMat && colors && m.material === colorMat) for (let i = 0; i < count; i++) im.setColorAt(i, color.set(colors[i % colors.length]));
    c.group.add(im);
  }
}

function buildTrain(c: Ctx, bp: CoasterBlueprint): void {
  const { t } = c;
  const tr = bp.train;
  const Lc = tr.carLength;
  const width = tr.perRow * tr.seatGap + 0.1;
  const style = bp.style;
  trainPart(
    c,
    'car',
    tr.cars,
    (cb) => {
      // 底盤與輪組（車廂座標：+X＝左、+Y＝上、+Z＝前進；原點在軌道面中心）
      box(cb, t.navy, width * 0.7, 0.03, Lc * 0.86, 0, 0.03, 0, { r: 0.01 });
      for (const zz of [-Lc * 0.32, Lc * 0.32]) {
        for (const s of [-1, 1]) {
          const wheel = new THREE.CylinderGeometry(0.024, 0.024, 0.018, 12);
          wheel.rotateZ(Math.PI / 2);
          cb.addAt(wheel, t.steel, s * (LOOKS[style].gauge + 0.004), -0.008, zz);
          wheel.dispose();
        }
        box(cb, t.navy, LOOKS[style].gauge * 2 + 0.03, 0.025, 0.06, 0, 0.0, zz, { r: 0.008 });
      }
      // 車身（外殼，依車廂上色）
      const bodyH = style === 'wooden' ? 0.13 : style === 'family' ? 0.12 : 0.1;
      box(cb, t.cabinShell, width, bodyH, Lc * 0.94, 0, 0.05 + bodyH / 2, 0, { r: 0.03 });
      box(cb, t.cream, width + 0.008, 0.016, Lc * 0.95, 0, 0.05 + bodyH * 0.72, 0, { r: 0.006 });
      // 座椅（每排）：坐墊、椅背、頭枕與壓桿
      for (let row = 0; row < tr.rows; row++) {
        const f = ((tr.rows - 1) / 2 - row) * tr.rowPitch;
        const back = f - Math.max(0.1, Math.min(0.13, Lc / (tr.rows * 2.6)));
        for (let col = 0; col < tr.perRow; col++) {
          const x = -(col - (tr.perRow - 1) / 2) * tr.seatGap;
          box(cb, t.primary, tr.seatGap * 0.82, 0.03, 0.12, x, tr.seatY - 0.025, f - 0.02, { r: 0.012 });
          const backH = style === 'steel' || style === 'launch' ? 0.24 : 0.14;
          box(cb, t.primary, tr.seatGap * 0.82, backH, 0.035, x, tr.seatY - 0.02 + backH / 2, back, { r: 0.012 });
        }
        // 壓桿（橫跨整排）
        beam(cb, t.iron, { x: width / 2 - 0.02, y: tr.seatY + 0.09, z: f + 0.08 }, { x: -width / 2 + 0.02, y: tr.seatY + 0.09, z: f + 0.08 }, 0.009, 6);
      }
      // 後方連結器
      beam(cb, t.iron, { x: 0, y: 0.04, z: -Lc * 0.47 }, { x: 0, y: 0.04, z: -tr.spacing + Lc * 0.47 }, 0.01, 6);
    },
    t.cabinShell,
    t.cabinColors,
  );
  // 車頭（只有第一節）
  trainPart(c, 'nose', 1, (cb) => {
    const z = tr.carLength * 0.47;
    if (style === 'family') {
      box(cb, t.cabinShell, width * 0.9, 0.14, 0.14, 0, 0.12, z + 0.04, { r: 0.05 });
      sphere(cb, c.lib.lampGlass, 0.025, 0, 0.16, z + 0.11);
      cyl(cb, t.iron, 0.018, 0.022, 0.07, 0, 0.23, z + 0.04, 10);
    } else if (style === 'wooden') {
      box(cb, t.wood, width * 0.95, 0.15, 0.08, 0, 0.12, z + 0.03, { r: 0.02 });
      box(cb, t.mustard, width * 0.6, 0.05, 0.01, 0, 0.14, z + 0.075);
    } else {
      box(cb, t.cabinShell, width * 0.9, 0.12, 0.16, 0, 0.1, z + 0.05, { r: 0.05 });
      box(cb, t.navy, width * 0.7, 0.05, 0.05, 0, 0.15, z + 0.11, { r: 0.015 });
    }
  });
}

// —— 動畫 ——

export interface CoasterParts {
  readonly model: CoasterModel;
  readonly cars: THREE.InstancedMesh[];
  readonly nose: THREE.InstancedMesh[];
}

export function findCoasterParts(obj: THREE.Object3D, model: CoasterModel): CoasterParts {
  const cars: THREE.InstancedMesh[] = [];
  const nose: THREE.InstancedMesh[] = [];
  obj.traverse((o) => {
    const im = o as THREE.InstancedMesh;
    if (!im.isInstancedMesh) return;
    if (im.userData.coasterPart === 'car') cars.push(im);
    else if (im.userData.coasterPart === 'nose') nose.push(im);
  });
  return { model, cars, nose };
}

const frame = newFrame();
const mat = new THREE.Matrix4();

/** 車廂 k 的變換（本地座標）：列車前端在弧長 s */
export function coasterCarMatrix(model: CoasterModel, k: number, s: number, out: THREE.Matrix4): THREE.Matrix4 {
  const bp = BLUEPRINTS[model];
  const { path } = buildCoaster(bp);
  const f = frameAt(path, s - carOffset(bp.train, k), frame);
  xa.set(-f.rx, -f.ry, -f.rz);
  ya.set(f.ux, f.uy, f.uz);
  za.set(f.tx, f.ty, f.tz);
  out.makeBasis(xa, ya, za);
  out.setPosition(f.x, f.y, f.z);
  return out;
}

export function applyCoasterPose(parts: CoasterParts, s: number): void {
  const bp = BLUEPRINTS[parts.model];
  for (let k = 0; k < bp.train.cars; k++) {
    coasterCarMatrix(parts.model, k, s, mat);
    for (const im of parts.cars) im.setMatrixAt(k, mat);
    if (k === 0) for (const im of parts.nose) im.setMatrixAt(0, mat);
  }
  for (const im of parts.cars) im.instanceMatrix.needsUpdate = true;
  for (const im of parts.nose) im.instanceMatrix.needsUpdate = true;
}

// —— 組裝 ——

function coasterBuilder(model: CoasterModel) {
  return (c: Ctx): void => {
    const bp = BLUEPRINTS[model];
    const { path } = buildCoaster(bp);
    const M = styleMats(bp.style, c.t);
    buildTrack(c, bp, path, M);
    buildSupports(c, bp, path, M);
    buildStation(c, bp, M);
    buildTrain(c, bp);
  };
}

export const COASTER_BUILDERS: Readonly<Record<CoasterModel, (c: Ctx) => void>> = {
  'family-coaster': coasterBuilder('family-coaster'),
  'wooden-coaster': coasterBuilder('wooden-coaster'),
  'steel-coaster': coasterBuilder('steel-coaster'),
  'launch-coaster': coasterBuilder('launch-coaster'),
};

export { isCoasterModel };
