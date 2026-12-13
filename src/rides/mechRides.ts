/**
 * M10 機械式遊樂設施（8 種）的幾何、動作與座位（純數學，不依賴 Three.js）。
 * 模型（world/facilities/mechModels）、模擬（RideSystem）與遊客座位（RidePoses）共用同一份公式：
 * 動畫值 anim＝本輪進度 u（0–1，以實際運轉時間正規化；升級縮短運轉時間時整段動作等比例加快），
 * 停止時 u＝0 與 u＝1 的姿勢完全相同（整數圈數、包絡歸零），因此登乘位置固定、不會跳動。
 *
 * 本地座標與 rideGeometry 相同：占地中心為原點、+Z 為正面（南），單位為地格（約 3 公尺）。
 */
import type { Pt, SeatPose } from './rideGeometry';
import { envelope, plateau, qFromBasis, qIdent, qMul, qPitch, qRot, qYaw, smoothstep, xfMul, type Q, type V3, type Xf } from './xf';

export type MechModel = 'coffee-cups' | 'bumper-cars' | 'swing-chairs' | 'observation-tower' | 'drop-tower' | 'magic-carpet' | 'extreme-flipper' | 'octopus';

export const MECH_MODELS: readonly MechModel[] = ['coffee-cups', 'bumper-cars', 'swing-chairs', 'observation-tower', 'drop-tower', 'magic-carpet', 'extreme-flipper', 'octopus'];

export const isMechModel = (m: string): m is MechModel => (MECH_MODELS as readonly string[]).includes(m);

/** 一個時間點的部件姿勢：剛體部件（名稱 → 變換）與重複部件（名稱 → 每個實例的變換） */
export interface MechPose {
  readonly rigid: Map<string, Xf>;
  readonly inst: Map<string, Xf[]>;
}

export interface MechLayout {
  readonly queue: readonly Pt[];
  readonly spacing: number;
  readonly board: readonly Pt[];
  readonly exit: readonly Pt[];
  readonly frontZ: number;
}

export interface MechKind {
  readonly id: MechModel;
  readonly seats: number;
  readonly layout: MechLayout;
  /** 剛體部件名稱（模型以同名 Object3D 對應） */
  readonly rigid: readonly string[];
  /** 重複部件（模型以同名 InstancedMesh 對應）與數量 */
  readonly inst: Readonly<Record<string, number>>;
  /** 平台上的環狀步道（登乘／下乘時沿圓弧走到座位，避免穿過其他車廂） */
  readonly ring: { readonly cx: number; readonly cz: number; readonly r: number } | null;
  pose(u: number, out: MechPose): void;
  /** 座位 i 的臀部位置與朝向（本地座標） */
  seat(i: number, p: MechPose, out: SeatPose): void;
  /** 遊客步行時的地面高度 */
  height(x: number, z: number): number;
}

const P = (x: number, z: number): Pt => ({ x, z });
const TAU = Math.PI * 2;
/** 1 格 ≈ 3 公尺：重力加速度 9.81 m/s² ≈ 3.27 格/s² */
export const G_TILES = 9.81 / 3;

/** 面向 (dx, dz) 的 yaw（yaw a 面向 (sin a, cos a)） */
const yawTo = (dx: number, dz: number) => Math.atan2(dx, dz);

function setXf(m: Map<string, Xf>, k: string, x: number, y: number, z: number, q: Q): void {
  const o = m.get(k);
  if (o) {
    o.x = x;
    o.y = y;
    o.z = z;
    o.q = q;
  } else m.set(k, { x, y, z, q });
}

function instArr(p: MechPose, k: string, n: number): Xf[] {
  let a = p.inst.get(k);
  if (!a) {
    a = Array.from({ length: n }, () => ({ x: 0, y: 0, z: 0, q: qIdent() }));
    p.inst.set(k, a);
  }
  return a;
}

function seatFrom(parent: Xf, lx: number, ly: number, lz: number, lq: Q, out: SeatPose): void {
  const s = xfMul(parent, { x: lx, y: ly, z: lz, q: lq });
  out.x = s.x;
  out.y = s.y;
  out.z = s.z;
  out.q = s.q;
  out.yaw = 0;
  out.roll = 0;
  out.straddle = false;
}

const circleH = (cx: number, cz: number, r: number, top: number, rim: number, rimH: number) => (x: number, z: number) => {
  const d = Math.hypot(x - cx, z - cz);
  return d <= r ? top : d <= rim ? rimH : 0;
};

// —— 排隊動線（3×3 與 4×4 共用樣式） ——
const QUEUE3: Pt[] = [P(-1.0, 1.49), P(-1.0, 1.36), P(0.4, 1.36), P(0.4, 1.14), P(-1.38, 1.14), P(-1.38, 0.92), P(0.2, 0.92)];
const EXIT3_TAIL: Pt[] = [P(1.0, 1.0), P(1.0, 1.49)];
const QUEUE4: Pt[] = [P(-1.5, 1.99), P(-1.5, 1.84), P(0.6, 1.84), P(0.6, 1.62), P(-1.85, 1.62), P(-1.85, 1.4), P(0.6, 1.4)];
const EXIT4_TAIL: Pt[] = [P(1.5, 1.3), P(1.5, 1.99)];

// ———————————————— 旋轉咖啡杯（3×3） ————————————————
export const CUPS = { cx: 0, cz: -0.32, R: 1.1, deckY: 0.14, cups: 6, cupR: 0.25, ringR: 0.64, seatOff: 0.1, hip: 0.14 } as const;

const coffeeCups: MechKind = {
  id: 'coffee-cups',
  seats: 12,
  layout: { queue: QUEUE3, spacing: 0.2, board: [P(0.35, 0.8)], exit: [P(0.7, 0.72), ...EXIT3_TAIL], frontZ: 1.44 },
  rigid: ['turntable'],
  inst: { cup: CUPS.cups },
  ring: { cx: CUPS.cx, cz: CUPS.cz, r: 1.0 },
  pose(u, p) {
    const T = -TAU * 2 * plateau(u, 0.18);
    const tq = qYaw(T);
    setXf(p.rigid, 'turntable', CUPS.cx, CUPS.deckY, CUPS.cz, tq);
    const tt = p.rigid.get('turntable')!;
    const cups = instArr(p, 'cup', CUPS.cups);
    for (let k = 0; k < CUPS.cups; k++) {
      const a = (k / CUPS.cups) * TAU;
      const spin = (k % 2 ? 1 : -1) * TAU * (3 + (k % 3)) * plateau(u, 0.22);
      xfMul(tt, { x: Math.cos(a) * CUPS.ringR, y: 0, z: Math.sin(a) * CUPS.ringR, q: qYaw(spin) }, cups[k]);
    }
  },
  seat(i, p, out) {
    const cup = p.inst.get('cup')![Math.floor(i / 2)];
    const side = i % 2 ? 1 : -1;
    seatFrom(cup, side * CUPS.seatOff, CUPS.hip, 0, qYaw(side > 0 ? -Math.PI / 2 : Math.PI / 2), out);
  },
  height: circleH(CUPS.cx, CUPS.cz, CUPS.R, CUPS.deckY, CUPS.R + 0.12, 0.08),
};

// ———————————————— 碰碰車（4×4） ————————————————
export const BUMPER = {
  cx: 0,
  cz: -0.45,
  floor: { x0: -1.8, x1: 1.8, z0: -1.88, z1: 0.98 },
  floorY: 0.09,
  roofY: 1.05,
  lanes: [
    { hx: 1.35, hz: 1.0, rc: 0.55, laps: 2, dir: 1, cars: 9 },
    { hx: 0.7, hz: 0.45, rc: 0.3, laps: 3, dir: -1, cars: 7 },
  ],
  hip: 0.12,
} as const;

/** 圓角矩形路線上弧長比例 t（0–1）的位置與切線（順時針：由上往下看 +X → +Z） */
function roundedRect(t: number, hx: number, hz: number, rc: number): { x: number; z: number; tx: number; tz: number } {
  const sx = 2 * (hx - rc);
  const sz = 2 * (hz - rc);
  const arc = (Math.PI / 2) * rc;
  const L = 2 * sx + 2 * sz + 4 * arc;
  let s = (((t % 1) + 1) % 1) * L;
  // 從北邊直線的西端開始，順時針（往東）
  const segs: ((d: number) => { x: number; z: number; tx: number; tz: number })[] = [
    (d) => ({ x: -sx / 2 + d, z: -hz, tx: 1, tz: 0 }),
    (d) => corner(sx / 2, -sz / 2, -Math.PI / 2, d / rc),
    (d) => ({ x: hx, z: -sz / 2 + d, tx: 0, tz: 1 }),
    (d) => corner(sx / 2, sz / 2, 0, d / rc),
    (d) => ({ x: sx / 2 - d, z: hz, tx: -1, tz: 0 }),
    (d) => corner(-sx / 2, sz / 2, Math.PI / 2, d / rc),
    (d) => ({ x: -hx, z: sz / 2 - d, tx: 0, tz: -1 }),
    (d) => corner(-sx / 2, -sz / 2, Math.PI, d / rc),
  ];
  const lens = [sx, arc, sz, arc, sx, arc, sz, arc];
  function corner(cx: number, cz: number, a0: number, da: number) {
    const a = a0 + da;
    return { x: cx + Math.cos(a) * rc, z: cz + Math.sin(a) * rc, tx: -Math.sin(a), tz: Math.cos(a) };
  }
  for (let k = 0; k < 8; k++) {
    if (s <= lens[k] || k === 7) return segs[k](Math.min(s, lens[k]));
    s -= lens[k];
  }
  return segs[0](0);
}

/** 預先決定的碰撞時點（每台車不同、每輪相同，可重現） */
const bumpTimes = (car: number) => [0, 1, 2, 3, 4].map((j) => 0.18 + 0.14 * j + ((car * 0.037) % 0.09));

const bumperCars: MechKind = {
  id: 'bumper-cars',
  seats: 16,
  layout: { queue: QUEUE4, spacing: 0.22, board: [P(0.75, 1.25), P(0.2, 1.05)], exit: [P(1.2, 1.05), ...EXIT4_TAIL], frontZ: 1.94 },
  rigid: [],
  inst: { car: 16 },
  ring: null,
  pose(u, p) {
    const cars = instArr(p, 'car', 16);
    const env = envelope(u, 0.1, 0.12);
    const n0 = BUMPER.lanes[0].cars;
    for (let i = 0; i < 16; i++) {
      const outer = i < n0;
      const lane = BUMPER.lanes[outer ? 0 : 1];
      const k = outer ? i : i - n0;
      const t0 = (k + (outer ? 0 : 0.5)) / lane.cars;
      const t = t0 + lane.dir * lane.laps * plateau(u, 0.12);
      const pt = roundedRect(t, lane.hx, lane.hz, lane.rc);
      // 車道內左右閃避（每台車相位不同）
      const w = 0.085 * env * Math.sin(TAU * 5 * u + i * 1.3);
      let bump = 0;
      for (const tb of bumpTimes(i)) bump += Math.exp(-(((u - tb) / 0.014) ** 2)) * (i % 2 ? 1 : -1);
      bump *= env;
      const dirX = pt.tx * lane.dir;
      const dirZ = pt.tz * lane.dir;
      const x = BUMPER.cx + pt.x + -dirZ * w - dirX * 0.05 * Math.abs(bump);
      const z = BUMPER.cz + pt.z + dirX * w - dirZ * 0.05 * Math.abs(bump);
      const yaw = yawTo(dirX, dirZ) + 0.25 * env * Math.cos(TAU * 5 * u + i * 1.3) + 0.55 * bump;
      const c = cars[i];
      c.x = x;
      c.y = BUMPER.floorY;
      c.z = z;
      c.q = qYaw(yaw);
    }
  },
  seat(i, p, out) {
    seatFrom(p.inst.get('car')![i], 0, BUMPER.hip, -0.03, qIdent(), out);
  },
  height: (x, z) => {
    const f = BUMPER.floor;
    return x >= f.x0 && x <= f.x1 && z >= f.z0 && z <= f.z1 ? BUMPER.floorY : 0;
  },
};

// ———————————————— 旋轉飛椅（4×4） ————————————————
export const SWING = { cx: 0, cz: -0.42, deckR: 1.15, deckY: 0.1, mastH: 2.35, crownRest: 1.2, crownLift: 0.72, crownR: 0.78, chain: 0.68, chairs: 16, maxTilt: 0.86, hip: 0.13 } as const;

/** 旋轉速度（0–1，相對最高速） */
const swingSpeed = (u: number) => {
  const h = 1e-3;
  return Math.min(1, ((plateau(u + h, 0.22) - plateau(u - h, 0.22)) / (2 * h)) * (1 - 0.22));
};

const swingChairs: MechKind = {
  id: 'swing-chairs',
  seats: 16,
  layout: { queue: QUEUE4, spacing: 0.22, board: [P(0.75, 1.25), P(0.15, 0.95)], exit: [P(0.9, 0.85), ...EXIT4_TAIL], frontZ: 1.94 },
  rigid: ['crown'],
  inst: { chair: SWING.chairs },
  ring: { cx: SWING.cx, cz: SWING.cz, r: 1.05 },
  pose(u, p) {
    const phi = TAU * 4 * plateau(u, 0.22);
    const cy = SWING.crownRest + SWING.crownLift * envelope(u, 0.14, 0.18);
    setXf(p.rigid, 'crown', SWING.cx, cy, SWING.cz, qYaw(phi));
    const v = swingSpeed(u);
    // 傾角隨速度增加（離心力 ∝ 角速度²）
    const th = SWING.maxTilt * v * v;
    const chairs = instArr(p, 'chair', SWING.chairs);
    for (let i = 0; i < SWING.chairs; i++) {
      const a = (i / SWING.chairs) * TAU - phi;
      const ox = Math.cos(a);
      const oz = Math.sin(a);
      // 前進方向（yaw 增加時位置角減少）
      const tx = Math.sin(a);
      const tz = -Math.cos(a);
      const r = SWING.crownR + SWING.chain * Math.sin(th);
      const c = chairs[i];
      c.x = SWING.cx + ox * r;
      c.y = cy - SWING.chain * Math.cos(th);
      c.z = SWING.cz + oz * r;
      const Y: V3 = [-Math.sin(th) * ox, Math.cos(th), -Math.sin(th) * oz];
      const Z: V3 = [tx, 0, tz];
      const X: V3 = [Y[1] * Z[2] - Y[2] * Z[1], Y[2] * Z[0] - Y[0] * Z[2], Y[0] * Z[1] - Y[1] * Z[0]];
      c.q = qFromBasis(X, Y, Z);
    }
  },
  seat(i, p, out) {
    seatFrom(p.inst.get('chair')![i], 0, -SWING.hip, -0.02, qIdent(), out);
  },
  height: circleH(SWING.cx, SWING.cz, SWING.deckR, SWING.deckY, SWING.deckR + 0.1, 0.06),
};

// ———————————————— 高空觀景塔（3×3） ————————————————
export const TOWER = { cx: 0, cz: -0.2, height: 6.8, columnR: 0.2, top: 5.0, cabinIn: 0.3, cabinOut: 0.8, floorY: 0.16, seats: 16, seatR: 0.56, hip: 0.16, baseR: 0.95 } as const;

const towerLift = (u: number) => TOWER.top * smoothstep(0.06, 0.42, u) * (1 - smoothstep(0.6, 0.95, u));

const observationTower: MechKind = {
  id: 'observation-tower',
  seats: 16,
  layout: { queue: QUEUE3, spacing: 0.2, board: [P(0.35, 0.82)], exit: [P(0.62, 0.62), ...EXIT3_TAIL], frontZ: 1.44 },
  rigid: ['cabin'],
  inst: {},
  ring: { cx: TOWER.cx, cz: TOWER.cz, r: 0.7 },
  pose(u, p) {
    setXf(p.rigid, 'cabin', TOWER.cx, TOWER.floorY + towerLift(u), TOWER.cz, qYaw(TAU * plateau(u, 0.3)));
  },
  seat(i, p, out) {
    const a = (i / TOWER.seats) * TAU;
    const ox = Math.cos(a);
    const oz = Math.sin(a);
    seatFrom(p.rigid.get('cabin')!, ox * TOWER.seatR, TOWER.hip, oz * TOWER.seatR, qYaw(yawTo(ox, oz)), out);
  },
  height: circleH(TOWER.cx, TOWER.cz, TOWER.cabinOut, TOWER.floorY, TOWER.baseR, 0.12),
};

// ———————————————— 自由落體塔（3×3） ————————————————
export const DROP = { cx: 0, cz: -0.2, height: 7.4, mast: 0.24, top: 5.7, brakeAt: 1.5, brakeLen: 1.15, ringR: 0.62, seatR: 0.47, seats: 12, baseY: 0.12, hip: 0.3, nominal: 16 } as const;

/** 落體塔高度（u 以設計運轉時間 16 秒換算成秒）：爬升 → 停頓 → 自由落體（g）→ 磁力煞車 → 緩降 */
export function dropHeight(u: number): number {
  const T = DROP.nominal;
  const t = u * T;
  const tUp0 = 0.06 * T;
  const tUp1 = 0.46 * T;
  const tFall = 0.6 * T;
  if (t <= tFall) return DROP.top * smoothstep(tUp0, tUp1, t);
  const fallDist = DROP.top - DROP.brakeAt;
  const tf = Math.sqrt((2 * fallDist) / G_TILES);
  const dt = t - tFall;
  if (dt <= tf) return DROP.top - 0.5 * G_TILES * dt * dt;
  const vb = G_TILES * tf;
  const decel = (vb * vb) / (2 * DROP.brakeLen);
  const tb = vb / decel;
  const db = dt - tf;
  const low = DROP.brakeAt - DROP.brakeLen;
  if (db <= tb) return DROP.brakeAt - (vb * db - 0.5 * decel * db * db);
  // 煞車後緩降到底
  const t2 = tFall + tf + tb;
  return low * (1 - smoothstep(t2, t2 + 0.12 * T, t));
}

/** 落體塔目前的垂直速度（格/s，向下為負；介面與測試用） */
export function dropSpeed(u: number): number {
  const h = 1e-4;
  return (dropHeight(u + h) - dropHeight(u - h)) / (2 * h * DROP.nominal);
}

const dropTower: MechKind = {
  id: 'drop-tower',
  seats: 12,
  layout: { queue: QUEUE3, spacing: 0.2, board: [P(0.35, 0.82)], exit: [P(0.62, 0.62), ...EXIT3_TAIL], frontZ: 1.44 },
  rigid: ['gondola'],
  inst: {},
  ring: { cx: DROP.cx, cz: DROP.cz, r: 0.76 },
  pose(u, p) {
    const turn = TAU * smoothstep(0.06, 0.46, u);
    setXf(p.rigid, 'gondola', DROP.cx, DROP.baseY + dropHeight(u), DROP.cz, qYaw(turn));
  },
  seat(i, p, out) {
    const a = (i / DROP.seats) * TAU + Math.PI / DROP.seats;
    const ox = Math.cos(a);
    const oz = Math.sin(a);
    seatFrom(p.rigid.get('gondola')!, ox * DROP.seatR, DROP.hip, oz * DROP.seatR, qYaw(yawTo(ox, oz)), out);
  },
  height: circleH(DROP.cx, DROP.cz, 0.98, DROP.baseY, 1.08, 0.06),
};

// ———————————————— 魔毯飛船（4×4） ————————————————
export const CARPET = {
  pivotY: 1.5,
  pz: -0.47,
  arm: 1.1,
  towerX: 0.98,
  deck: { x0: -0.9, x1: 0.9, z0: -1.25, z1: 0.15 },
  deckY: 0.16,
  carpetY: 0.3,
  cols: [-0.5, -0.17, 0.17, 0.5] as readonly number[],
  rows: [-0.36, -0.12, 0.12, 0.36] as readonly number[],
  hip: 0.12,
  maxSwing: 2.35,
} as const;

export const carpetAngle = (u: number) => CARPET.maxSwing * envelope(u, 0.38, 0.3) * Math.sin(TAU * 6 * u);

const magicCarpet: MechKind = {
  id: 'magic-carpet',
  seats: 16,
  layout: { queue: QUEUE4, spacing: 0.22, board: [P(0.75, 1.25), P(0.1, 0.5)], exit: [P(0.95, 0.4), ...EXIT4_TAIL], frontZ: 1.94 },
  rigid: ['arm', 'carpet'],
  inst: {},
  ring: null,
  pose(u, p) {
    const phi = carpetAngle(u);
    const q = qPitch(phi);
    setXf(p.rigid, 'arm', 0, CARPET.pivotY, CARPET.pz, q);
    const [dx, dy, dz] = qRot(q, 0, -CARPET.arm, 0);
    // 平行四連桿：飛船底板保持水平
    setXf(p.rigid, 'carpet', 0, CARPET.pivotY + dy + (CARPET.carpetY - (CARPET.pivotY - CARPET.arm)), CARPET.pz + dz, qIdent());
    void dx;
  },
  seat(i, p, out) {
    seatFrom(p.rigid.get('carpet')!, CARPET.cols[i % 4], CARPET.hip, CARPET.rows[Math.floor(i / 4)], qIdent(), out);
  },
  height: (x, z) => {
    const d = CARPET.deck;
    if (x >= d.x0 && x <= d.x1 && z >= d.z0 && z <= d.z1) {
      if (Math.abs(x) <= 0.68 && Math.abs(z - CARPET.pz) <= 0.5) return CARPET.carpetY;
      return CARPET.deckY;
    }
    return 0;
  },
};

// ———————————————— 極限翻轉機（4×4） ————————————————
export const FLIPPER = {
  pivotY: 1.78,
  pz: -0.4,
  arm: 1.3,
  towerX: 1.32,
  armX: 1.08,
  deck: { x0: -1.15, x1: 1.15, z0: -0.95, z1: 0.3 },
  deckY: 0.16,
  cols: [-0.84, -0.6, -0.36, -0.12, 0.12, 0.36, 0.6, 0.84] as readonly number[],
  rows: [
    { z: 0.13, y: 0.08 },
    { z: -0.15, y: 0.17 },
  ] as readonly { z: number; y: number }[],
} as const;

/** 主臂角度：擺盪後連續兩圈翻轉，再擺盪回到原位 */
export const flipperArm = (u: number) => TAU * 2 * plateau(u, 0.3) + 0.75 * envelope(u, 0.2, 0.2) * Math.sin(TAU * 4 * u);
/** 座艙絕對俯仰角（與主臂獨立）：整體翻轉一圈並前後搖擺 */
export const flipperCabin = (u: number) => -TAU * plateau(u, 0.35) + 0.65 * envelope(u, 0.25, 0.25) * Math.sin(TAU * 3 * u);

const extremeFlipper: MechKind = {
  id: 'extreme-flipper',
  seats: 16,
  layout: { queue: QUEUE4, spacing: 0.22, board: [P(0.75, 1.25), P(0.1, 0.6)], exit: [P(1.0, 0.5), ...EXIT4_TAIL], frontZ: 1.94 },
  rigid: ['arms', 'gondola'],
  inst: {},
  ring: null,
  pose(u, p) {
    const a = flipperArm(u);
    const qa = qPitch(a);
    setXf(p.rigid, 'arms', 0, FLIPPER.pivotY, FLIPPER.pz, qa);
    const [, dy, dz] = qRot(qa, 0, -FLIPPER.arm, 0);
    setXf(p.rigid, 'gondola', 0, FLIPPER.pivotY + dy, FLIPPER.pz + dz, qPitch(flipperCabin(u)));
  },
  seat(i, p, out) {
    const row = FLIPPER.rows[Math.floor(i / 8)];
    seatFrom(p.rigid.get('gondola')!, FLIPPER.cols[i % 8], row.y, row.z, qIdent(), out);
  },
  height: (x, z) => {
    const d = FLIPPER.deck;
    return x >= d.x0 && x <= d.x1 && z >= d.z0 && z <= d.z1 ? FLIPPER.deckY : 0;
  },
};

// ———————————————— 章魚旋轉機（4×4） ————————————————
export const OCTO = { cx: 0, cz: -0.4, deckR: 1.62, deckY: 0.1, hubY: 1.3, pivotR: 0.26, arm: 1.1, arms: 8, rest: -0.52, hang: 0.62, cabinR: 0.24, hip: 0.13, seatX: 0.1 } as const;

export const octoHub = (u: number) => TAU * 3 * plateau(u, 0.2);
export const octoLift = (u: number, i: number) => OCTO.rest + envelope(u, 0.2, 0.2) * (0.5 + 0.28 * Math.sin(2 * octoHub(u) + (i * Math.PI) / 2));

const octopus: MechKind = {
  id: 'octopus',
  seats: 16,
  layout: { queue: QUEUE4, spacing: 0.22, board: [P(0.75, 1.25), P(0.2, 1.05)], exit: [P(1.0, 1.0), ...EXIT4_TAIL], frontZ: 1.94 },
  rigid: ['hub'],
  inst: { arm: OCTO.arms, cabin: OCTO.arms },
  ring: { cx: OCTO.cx, cz: OCTO.cz, r: 1.5 },
  pose(u, p) {
    const A = octoHub(u);
    setXf(p.rigid, 'hub', OCTO.cx, 0, OCTO.cz, qYaw(A));
    const hub = p.rigid.get('hub')!;
    const arms = instArr(p, 'arm', OCTO.arms);
    const cabins = instArr(p, 'cabin', OCTO.arms);
    const env = envelope(u, 0.2, 0.2);
    for (let i = 0; i < OCTO.arms; i++) {
      const a = (i / OCTO.arms) * TAU;
      const yaw = yawTo(Math.cos(a), Math.sin(a));
      const lift = octoLift(u, i);
      xfMul(hub, { x: Math.cos(a) * OCTO.pivotR, y: OCTO.hubY, z: Math.sin(a) * OCTO.pivotR, q: qMul(qYaw(yaw), qPitch(-lift)) }, arms[i]);
      const end = xfMul(arms[i], { x: 0, y: 0, z: OCTO.arm, q: qIdent() });
      const spin = (i % 2 ? 1 : -1) * TAU * (2 + (i % 3)) * plateau(u, 0.25) + 0.3 * env * Math.sin(TAU * 4 * u + i);
      const c = cabins[i];
      c.x = end.x;
      c.y = end.y - OCTO.hang;
      c.z = end.z;
      c.q = qYaw(A + yaw + spin);
    }
  },
  seat(i, p, out) {
    const c = p.inst.get('cabin')![Math.floor(i / 2)];
    seatFrom(c, (i % 2 ? 1 : -1) * OCTO.seatX, OCTO.hip, -0.02, qIdent(), out);
  },
  height: circleH(OCTO.cx, OCTO.cz, OCTO.deckR, OCTO.deckY, OCTO.deckR + 0.1, 0.05),
};

export const MECH_KINDS: Readonly<Record<MechModel, MechKind>> = {
  'coffee-cups': coffeeCups,
  'bumper-cars': bumperCars,
  'swing-chairs': swingChairs,
  'observation-tower': observationTower,
  'drop-tower': dropTower,
  'magic-carpet': magicCarpet,
  'extreme-flipper': extremeFlipper,
  octopus,
};

// —— 姿勢快取（同一時點的多個座位查詢只計算一次） ——
const cache = new Map<MechModel, { u: number; pose: MechPose }>();

export function mechPose(model: MechModel, u: number): MechPose {
  let c = cache.get(model);
  if (!c) {
    c = { u: Number.NaN, pose: { rigid: new Map(), inst: new Map() } };
    cache.set(model, c);
  }
  if (c.u !== u) {
    MECH_KINDS[model].pose(u, c.pose);
    c.u = u;
  }
  return c.pose;
}

/** 建立獨立的姿勢物件（模型動畫用，避免與座位快取互相覆寫） */
export function newMechPose(): MechPose {
  return { rigid: new Map(), inst: new Map() };
}

export function mechSeat(model: MechModel, i: number, u: number, out: SeatPose): SeatPose {
  MECH_KINDS[model].seat(i, mechPose(model, u), out);
  return out;
}

/** 座位在停止狀態（u＝0）的地面位置 */
export function mechSeatGround(model: MechModel, i: number): Pt {
  const s = mechSeat(model, i, 0, { x: 0, y: 0, z: 0, yaw: 0, roll: 0, straddle: false });
  return { x: s.x, z: s.z };
}

/** 沿環狀步道從角度 a0 走到 a1（較短方向） */
function arc(ring: { cx: number; cz: number; r: number }, a0: number, a1: number): Pt[] {
  let d = a1 - a0;
  d = Math.atan2(Math.sin(d), Math.cos(d));
  const n = Math.max(1, Math.ceil(Math.abs(d) / 0.35));
  const out: Pt[] = [];
  for (let k = 0; k <= n; k++) {
    const a = a0 + (d * k) / n;
    out.push({ x: ring.cx + Math.cos(a) * ring.r, z: ring.cz + Math.sin(a) * ring.r });
  }
  return out;
}

const angleOf = (ring: { cx: number; cz: number }, p: Pt) => Math.atan2(p.z - ring.cz, p.x - ring.cx);

/** 登乘最後一段：登乘點之後（環狀步道）走到座位 */
export function mechBoardTail(model: MechModel, seat: number): Pt[] {
  const k = MECH_KINDS[model];
  const s = mechSeatGround(model, seat);
  if (!k.ring) return [s];
  const b = k.layout.board[k.layout.board.length - 1];
  return [...arc(k.ring, angleOf(k.ring, b), angleOf(k.ring, s)), s];
}

/** 下乘第一段：座位 →（環狀步道）→ 出口折線起點之前 */
export function mechExitHead(model: MechModel, seat: number): Pt[] {
  const k = MECH_KINDS[model];
  const s = mechSeatGround(model, seat);
  if (!k.ring) return [s];
  return [s, ...arc(k.ring, angleOf(k.ring, s), angleOf(k.ring, k.layout.exit[0]))];
}

/** 登乘順序：離登乘點最近的座位先坐（每種設施固定） */
const orderCache = new Map<MechModel, number[]>();
export function mechSeatOrder(model: MechModel): number[] {
  let o = orderCache.get(model);
  if (!o) {
    const k = MECH_KINDS[model];
    const b = k.layout.board[k.layout.board.length - 1];
    o = Array.from({ length: k.seats }, (_, i) => i).sort((a, c) => {
      const pa = mechSeatGround(model, a);
      const pc = mechSeatGround(model, c);
      return Math.hypot(pa.x - b.x, pa.z - b.z) - Math.hypot(pc.x - b.x, pc.z - b.z) || a - c;
    });
    orderCache.set(model, o);
  }
  return o;
}
