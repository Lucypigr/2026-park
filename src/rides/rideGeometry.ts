/**
 * 遊樂設施的幾何與動畫參數（純數學，不依賴 Three.js）。
 * 模型（world/facilities）、模擬（rides/RideSystem）與遊客視圖共用同一份資料，
 * 確保座位位置、排隊路線與營運動畫一致。
 *
 * 本地座標：設施占地中心為原點、地面 y = 0，旋轉 0 時 +X 向東、+Z 向南（設施正面），單位為地格。
 */

import { isMechModel, MECH_KINDS, MECH_MODELS, mechBoardTail, mechExitHead, mechSeat, type MechModel } from './mechRides';
import type { Q } from './xf';
import { isCoasterModel, COASTER_MODELS, type CoasterModel } from './coaster/blueprints';
import { coasterBoardTail, coasterExitHead, coasterHeight, coasterLayout, coasterSeat, coasterSeatCount } from './coaster/coasterRides';

export interface Pt {
  readonly x: number;
  readonly z: number;
}

/** 原有三種設施＋M10 機械式設施＋M10 雲霄飛車（軌道與列車見 coaster/） */
export type ClassicModel = 'carousel' | 'ferris-wheel' | 'pirate-ship';
export type RideModel = ClassicModel | MechModel | CoasterModel;

/** 登乘方式：group＝整批同時上下（旋轉木馬、海盜船）；index＝逐廂轉到登乘口（摩天輪） */
export type LoadMode = 'group' | 'index';

/** 搭乘者姿勢（本地座標）：y 為臀部高度；yaw 為面向（0＝朝 +Z）；roll 為繞本地 Z 軸的擺動角 */
export interface SeatPose {
  x: number;
  y: number;
  z: number;
  yaw: number;
  roll: number;
  straddle: boolean;
  /** M10：完整朝向（設施本地座標的四元數）；有值時取代 yaw／roll */
  q?: Q | null;
}

// —— 旋轉木馬 ——
export const CAROUSEL = {
  /** 原始模型縮小並後移，前方留出排隊區 */
  scale: 0.82,
  offsetZ: -0.35,
  seats: 12,
  horseR: 1.38,
  /** 原始模型單位：木馬身體高度 0.55 + (i % 3) × 0.07 */
  horseY: (i: number) => 0.55 + (i % 3) * 0.07,
  /** 上下起伏振幅（原始模型單位） */
  bob: 0.05,
  /** 最高角速度（弧度／秒） */
  omega: 0.8,
  /** 起動／停止緩衝秒數 */
  ramp: 2.5,
  /** 平台上步行的環狀走道半徑（縮放後） */
  walkR: 0.72,
  /** 可站立平台半徑（縮放後） */
  deckR: 1.45,
  baseR: 1.6,
} as const;

export const carouselCenter = (): Pt => ({ x: 0, z: CAROUSEL.offsetZ });

/** 木馬 i 在轉盤上的基準角（原始模型：x = cos α · r，z = sin α · r） */
export const horseAngle = (i: number) => (i / CAROUSEL.seats) * Math.PI * 2;

/** 偶數／奇數木馬的起伏（原始模型單位），與轉動角度連動，停止時靜止 */
export const carouselBob = (angle: number, odd: boolean) => (odd ? -1 : 1) * CAROUSEL.bob * Math.sin(angle * 2.5);

// —— 摩天輪 ——
export const FERRIS = {
  cy: 2.75,
  R: 2.05,
  cabins: 16,
  /** 車廂吊點到乘客臀部的距離 */
  seatDrop: 0.4,
  /** 乘客在車廂內稍微靠後坐 */
  seatZ: -0.05,
  /** 登乘平台（本地座標範圍與頂面高度） */
  platform: { x0: -0.8, x1: 0.8, z0: 0.3, z1: 1.3, y: 0.22 },
  plinth: { hx: 2.4, hz: 1.4, y: 0.12 },
} as const;

export const FERRIS_STEP = (Math.PI * 2) / FERRIS.cabins;

/** 車廂 i 目前的角度（0＝右側水平，逆時針；-π/2＝最下方登乘口） */
export const cabinAngle = (i: number, wheel: number) => i * FERRIS_STEP + wheel;

/** 目前位於最下方登乘口的車廂 */
export function loadingCabin(wheel: number): number {
  const k = Math.round((-Math.PI / 2 - wheel) / FERRIS_STEP);
  return ((k % FERRIS.cabins) + FERRIS.cabins) % FERRIS.cabins;
}

/** 一趟營運轉一整圈，起停平順（速度在兩端為 0） */
export const ferrisRunAngle = (u: number) => Math.PI * 2 * (u - Math.sin(Math.PI * 2 * u) / (Math.PI * 2));

// —— 海盜船 ——
export const PIRATE = {
  /** 船體與支架整體後移，前方留出排隊區與登船梯 */
  z0: -0.3,
  pivotY: 2.55,
  deckY: 1.06,
  seatY: 1.21,
  rows: [-1.0, -0.6, -0.2, 0.2, 0.6, 1.0] as readonly number[],
  seatHalfZ: 0.18,
  /** 最大擺角（弧度）與週期 */
  amplitude: 0.78,
  period: 4,
  /** 登船梯（沿 x 方向爬升）與平台 */
  stairs: { x0: 0.05, x1: 0.95, z0: 0.22, z1: 0.5, top: 0.95 },
  landing: { x0: -0.65, x1: 0.05 },
  plinth: { hx: 2.4, hz: 1.4, y: 0.12 },
} as const;

const smooth = (e0: number, e1: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

/** 海盜船擺角：逐漸加大、維持、逐漸減小；營運結束時回到 0 */
export function pirateSwing(t: number, duration: number): number {
  const u = t / duration;
  const env = smooth(0, 0.3, u) * (1 - smooth(0.7, 1, u));
  return PIRATE.amplitude * env * Math.sin((Math.PI * 2 * t) / PIRATE.period);
}

/** 旋轉木馬角速度：起動與停止各有緩衝 */
export function carouselOmega(t: number, duration: number): number {
  return CAROUSEL.omega * smooth(0, CAROUSEL.ramp, t) * (1 - smooth(duration - CAROUSEL.ramp, duration, t));
}

// —— 排隊與動線（本地座標） ——

export interface RideLayout {
  readonly model: RideModel;
  readonly load: LoadMode;
  /** 排隊路線：入口邊緣 → 隊首 */
  readonly queue: readonly Pt[];
  readonly spacing: number;
  /** 隊首 → 登乘點（摩天輪為登乘平台；旋轉木馬之後再沿轉盤走到座位；海盜船為登船平台） */
  readonly board: readonly Pt[];
  /** 下乘點 → 出口邊緣 */
  readonly exit: readonly Pt[];
  /** 占地前緣（遊客在入口／出口之間移動的內側走道 z） */
  readonly frontZ: number;
}

const P = (x: number, z: number): Pt => ({ x, z });

const CLASSIC_LAYOUTS: Readonly<Record<ClassicModel, RideLayout>> = {
  carousel: {
    model: 'carousel',
    load: 'group',
    queue: [P(-0.4, 1.99), P(-0.4, 1.85), P(-1.85, 1.85), P(-1.85, 1.62), P(-0.25, 1.62), P(-0.25, 1.39), P(-1.85, 1.39)],
    spacing: 0.21,
    board: [P(-1.05, 1.12)],
    exit: [P(0.95, 1.1), P(0.5, 1.62), P(0.5, 1.99)],
    frontZ: 1.94,
  },
  'ferris-wheel': {
    model: 'ferris-wheel',
    load: 'index',
    queue: [P(-1.0, 1.48), P(-2.3, 1.42), P(-2.3, -1.25), P(-2.06, -1.25), P(-2.06, 1.2), P(-1.82, 1.2), P(-1.82, -1.25), P(-1.58, -1.25), P(-1.58, 1.2)],
    spacing: 0.24,
    board: [P(-1.0, 1.15), P(-0.5, 0.95), P(-0.1, 0.45)],
    exit: [P(0.12, 0.45), P(0.6, 0.9), P(1.0, 1.2), P(1.0, 1.48)],
    frontZ: 1.44,
  },
  'pirate-ship': {
    model: 'pirate-ship',
    load: 'group',
    queue: [P(-1.0, 1.48), P(-1.35, 1.35), P(0.15, 1.35), P(0.15, 1.13), P(-1.35, 1.13), P(-1.35, 0.91), P(0.15, 0.91), P(0.15, 0.69), P(-1.35, 0.69)],
    spacing: 0.22,
    board: [P(-1.35, 0.56), P(1.12, 0.56), P(1.12, 0.36), P(0.95, 0.36), P(0.05, 0.36)],
    exit: [P(0.05, 0.36), P(0.95, 0.36), P(1.12, 0.45), P(1.0, 0.8), P(1.0, 1.48)],
    frontZ: 1.44,
  },
};

export const RIDE_LAYOUTS: Readonly<Record<RideModel, RideLayout>> = {
  ...CLASSIC_LAYOUTS,
  ...(Object.fromEntries(MECH_MODELS.map((m) => [m, { model: m, load: 'group', ...MECH_KINDS[m].layout }])) as Record<MechModel, RideLayout>),
  ...(Object.fromEntries(COASTER_MODELS.map((m) => [m, { model: m, load: 'group', ...coasterLayout(m) }])) as Record<CoasterModel, RideLayout>),
};

export function layoutFor(defId: string): RideLayout | null {
  return (RIDE_LAYOUTS as Record<string, RideLayout>)[defId] ?? null;
}

/** 折線總長 */
export function polyLength(pts: readonly Pt[]): number {
  let L = 0;
  for (let i = 1; i < pts.length; i++) L += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z);
  return L;
}

/** 折線上距起點 s 的點 */
export function polyPoint(pts: readonly Pt[], s: number): Pt {
  let rest = Math.max(0, s);
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const d = Math.hypot(b.x - a.x, b.z - a.z);
    if (rest <= d || i === pts.length - 1) {
      const t = d > 0 ? Math.min(1, rest / d) : 1;
      return { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t };
    }
    rest -= d;
  }
  return pts[pts.length - 1];
}

/** 折線上 s0 → s1 之間（含終點）的轉折點，用於沿排隊線前進或倒退 */
export function polySlice(pts: readonly Pt[], s0: number, s1: number): Pt[] {
  const out: Pt[] = [];
  const cum: number[] = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z));
  if (s1 >= s0) {
    for (let i = 0; i < pts.length; i++) if (cum[i] > s0 + 1e-6 && cum[i] < s1 - 1e-6) out.push(pts[i]);
  } else {
    for (let i = pts.length - 1; i >= 0; i--) if (cum[i] < s0 - 1e-6 && cum[i] > s1 + 1e-6) out.push(pts[i]);
  }
  out.push(polyPoint(pts, s1));
  return out;
}

// —— 座位 ——

/** 座位的本地姿勢（anim：旋轉木馬／摩天輪為累積角度，海盜船為擺角） */
export function seatPose(model: RideModel, i: number, anim: number, out: SeatPose): SeatPose {
  out.q = null;
  if (isMechModel(model)) return mechSeat(model, i, anim, out);
  if (isCoasterModel(model)) return coasterSeat(model, i, anim, out);
  if (model === 'carousel') {
    const a = horseAngle(i);
    const px = Math.cos(a) * CAROUSEL.horseR;
    const pz = Math.sin(a) * CAROUSEL.horseR;
    // 與 Three.js rotation.y = anim 相同的旋轉
    const c = Math.cos(anim);
    const s = Math.sin(anim);
    const s0 = CAROUSEL.scale;
    out.x = (px * c + pz * s) * s0;
    out.z = (-px * s + pz * c) * s0 + CAROUSEL.offsetZ;
    out.y = (CAROUSEL.horseY(i) + 0.1 + carouselBob(anim, i % 2 === 1)) * s0;
    out.yaw = Math.PI - a + anim;
    out.roll = 0;
    out.straddle = true;
    return out;
  }
  if (model === 'ferris-wheel') {
    const t = cabinAngle(i, anim);
    out.x = Math.cos(t) * FERRIS.R;
    out.y = FERRIS.cy + Math.sin(t) * FERRIS.R - FERRIS.seatDrop;
    out.z = FERRIS.seatZ;
    out.yaw = 0;
    out.roll = 0;
    out.straddle = false;
    return out;
  }
  // 海盜船：6 排 × 2 側，面向船中央
  const row = Math.floor(i / 2);
  const x = PIRATE.rows[row];
  const z = PIRATE.z0 + (i % 2 === 0 ? -PIRATE.seatHalfZ : PIRATE.seatHalfZ);
  const ry = PIRATE.seatY - PIRATE.pivotY;
  const c = Math.cos(anim);
  const s = Math.sin(anim);
  out.x = x * c - ry * s;
  out.y = PIRATE.pivotY + x * s + ry * c;
  out.z = z;
  out.yaw = x < 0 ? Math.PI / 2 : -Math.PI / 2;
  out.roll = anim;
  out.straddle = false;
  return out;
}

export function seatCount(model: RideModel): number {
  if (isMechModel(model)) return MECH_KINDS[model].seats;
  if (isCoasterModel(model)) return coasterSeatCount(model);
  return model === 'ferris-wheel' ? FERRIS.cabins : 12;
}

/** 旋轉木馬：座位在平台上的站立點（地面投影）與角度 */
function carouselSeatGround(i: number, anim: number): { p: Pt; ang: number } {
  const pose = seatPose('carousel', i, anim, { x: 0, y: 0, z: 0, yaw: 0, roll: 0, straddle: true });
  const c = carouselCenter();
  return { p: { x: pose.x, z: pose.z }, ang: Math.atan2(pose.z - c.z, pose.x - c.x) };
}

/** 沿旋轉木馬環狀走道從角度 a0 走到 a1（取較短方向），回傳折線點 */
function carouselArc(a0: number, a1: number): Pt[] {
  const c = carouselCenter();
  let d = a1 - a0;
  d = Math.atan2(Math.sin(d), Math.cos(d));
  const n = Math.max(1, Math.ceil(Math.abs(d) / 0.35));
  const out: Pt[] = [];
  for (let k = 0; k <= n; k++) {
    const a = a0 + (d * k) / n;
    out.push({ x: c.x + Math.cos(a) * CAROUSEL.walkR, z: c.z + Math.sin(a) * CAROUSEL.walkR });
  }
  return out;
}

/** 登乘最後一段：登乘點之後走到座位（旋轉木馬：平台上的木馬旁；其他：登乘點即為上座位置） */
export function boardTail(model: RideModel, seat: number, anim: number): Pt[] {
  if (isMechModel(model)) return mechBoardTail(model, seat);
  if (isCoasterModel(model)) return coasterBoardTail(model, seat);
  if (model === 'carousel') {
    const c = carouselCenter();
    const b = RIDE_LAYOUTS.carousel.board[RIDE_LAYOUTS.carousel.board.length - 1];
    const s = carouselSeatGround(seat, anim);
    return [...carouselArc(Math.atan2(b.z - c.z, b.x - c.x), s.ang), s.p];
  }
  if (model === 'pirate-ship') return [pirateLanding(seat)];
  return [];
}

/** 下乘起點之後到出口折線起點的路線（旋轉木馬：從座位沿走道到出口點） */
export function exitHead(model: RideModel, seat: number, anim: number): Pt[] {
  if (isMechModel(model)) return mechExitHead(model, seat);
  if (isCoasterModel(model)) return coasterExitHead(model, seat);
  if (model === 'carousel') {
    const c = carouselCenter();
    const x = RIDE_LAYOUTS.carousel.exit[0];
    const s = carouselSeatGround(seat, anim);
    return [s.p, ...carouselArc(s.ang, Math.atan2(x.z - c.z, x.x - c.x))];
  }
  if (model === 'pirate-ship') return [pirateLanding(seat)];
  return [];
}

/** 海盜船：每個座位在登船平台上的上下船位置（分散避免重疊） */
export function pirateLanding(seat: number): Pt {
  return { x: PIRATE.landing.x0 + 0.08 + (Math.floor(seat / 2) % 6) * 0.1, z: 0.3 + (seat % 2) * 0.12 };
}

/** 遊客在設施內步行時腳下的高度（平台、階梯） */
export function heightAt(model: RideModel, x: number, z: number): number {
  if (isMechModel(model)) return MECH_KINDS[model].height(x, z);
  if (isCoasterModel(model)) return coasterHeight(model, x, z);
  if (model === 'carousel') {
    const r = Math.hypot(x, z - CAROUSEL.offsetZ);
    if (r <= CAROUSEL.deckR) return 0.13;
    if (r <= CAROUSEL.baseR) return 0.08;
    return 0;
  }
  if (model === 'ferris-wheel') {
    const pl = FERRIS.platform;
    if (x >= pl.x0 && x <= pl.x1 && z >= pl.z0 && z <= pl.z1) return pl.y;
    return Math.abs(x) <= FERRIS.plinth.hx && Math.abs(z) <= FERRIS.plinth.hz ? FERRIS.plinth.y : 0;
  }
  const st = PIRATE.stairs;
  if (z >= st.z0 - 0.04 && z <= st.z1 + 0.04) {
    if (x >= PIRATE.landing.x0 && x < st.x0) return st.top;
    if (x >= st.x0 && x <= st.x1) return Math.max(PIRATE.plinth.y, (st.top * (st.x1 - x)) / (st.x1 - st.x0));
  }
  return Math.abs(x) <= PIRATE.plinth.hx && Math.abs(z) <= PIRATE.plinth.hz ? PIRATE.plinth.y : 0;
}

// —— 本地 ↔ 地格座標 ——

/** 本地座標（旋轉 0）→ 地格座標系；center 為占地中心（地格座標），rot 為建造旋轉 */
export function localToTile(center: Pt, rot: number, p: Pt): Pt {
  switch (rot & 3) {
    case 0:
      return { x: center.x + p.x, z: center.z + p.z };
    case 1:
      return { x: center.x - p.z, z: center.z + p.x };
    case 2:
      return { x: center.x - p.x, z: center.z - p.z };
    default:
      return { x: center.x + p.z, z: center.z - p.x };
  }
}

/** 地格座標 → 本地座標（localToTile 的反運算） */
export function tileToLocal(center: Pt, rot: number, p: Pt): Pt {
  const dx = p.x - center.x;
  const dz = p.z - center.z;
  switch (rot & 3) {
    case 0:
      return { x: dx, z: dz };
    case 1:
      return { x: dz, z: -dx };
    case 2:
      return { x: -dx, z: -dz };
    default:
      return { x: -dz, z: dx };
  }
}
