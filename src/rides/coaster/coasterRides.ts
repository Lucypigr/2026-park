/**
 * M10 雲霄飛車在營運系統中的幾何（純數學，不依賴 Three.js）：排隊線、登乘月台、座位、上下車路線、地面高度。
 * 與機械式設施相同的介面（rideGeometry 依模型分派），因此 FIFO 排隊、登乘付款、運轉成本、下乘、
 * 故障／保養、升級、外觀、存檔都沿用原有系統。
 *
 * 動畫值 anim＝列車前端在軌道上的弧長 s（0＝車站停車點；一圈結束時為一圈長度，與 0 位置相同）。
 * 車廂 k 的中心在 s − carOffset(k)，乘客座位以車廂框架（前進＝切線、上＝軌道上方向、右＝月台側）定位。
 */
import type { Pt, SeatPose } from '../rideGeometry';
import { qFromBasis } from '../xf';
import { BLUEPRINTS, COASTER_MODELS, type CoasterModel } from './blueprints';
import { buildCoaster } from './coaster';
import { carOffset, trainSeats } from './physics';
import { frameAt, newFrame } from './track';

export interface CoasterLayout {
  readonly queue: readonly Pt[];
  readonly spacing: number;
  readonly board: readonly Pt[];
  readonly exit: readonly Pt[];
  readonly frontZ: number;
}

const P = (x: number, z: number): Pt => ({ x, z });
const ROW = 0.22;

/** 排隊區：車站月台正面到占地前緣之間，入口（左前角）往右來回折返；出口在右前角 */
function buildLayout(m: CoasterModel): CoasterLayout {
  const bp = BLUEPRINTS[m];
  const st = bp.station;
  const W = bp.size.w;
  const D = bp.size.d;
  const edge = D / 2 - 0.01;
  const ex = -W / 2 + 0.5;
  const xx = W / 2 - 0.5;
  const z0 = st.platformZ1 + 0.14;
  const z1 = D / 2 - 0.12;
  const right = Math.min(xx - 0.75, st.x1 - 0.3);
  const rows: number[] = [];
  for (let z = z1; z >= z0 - 1e-6; z -= ROW) rows.push(z);
  const queue: Pt[] = [P(ex, edge)];
  rows.forEach((z, k) => {
    const a = k % 2 === 0 ? ex : right;
    const b = k % 2 === 0 ? right : ex + 0.15;
    if (k === 0) queue.push(P(ex, z));
    else queue.push(P(a, z));
    queue.push(P(b, z));
  });
  const walkZ = (st.platformZ0 + st.platformZ1) / 2;
  const last = queue[queue.length - 1];
  // 登乘點：隊首往後（北）走上月台
  const board = [P(last.x, walkZ)];
  const exit = [P(Math.min(st.x1 + 0.1, xx - 0.2), walkZ), P(xx, z0 - 0.04), P(xx, edge)];
  return { queue, spacing: ROW, board, exit, frontZ: edge - 0.05 };
}

const layouts = new Map<CoasterModel, CoasterLayout>();
export function coasterLayout(m: CoasterModel): CoasterLayout {
  let l = layouts.get(m);
  if (!l) {
    l = buildLayout(m);
    layouts.set(m, l);
  }
  return l;
}

export const coasterSeatCount = (m: CoasterModel) => trainSeats(BLUEPRINTS[m].train);

const frame = newFrame();

/** 座位 i 的車廂、排、左右索引 */
export function seatSlot(m: CoasterModel, i: number): { car: number; row: number; col: number } {
  const t = BLUEPRINTS[m].train;
  const perCar = t.rows * t.perRow;
  const car = Math.floor(i / perCar);
  const r = i % perCar;
  return { car, row: Math.floor(r / t.perRow), col: r % t.perRow };
}

/** 座位在車廂內的偏移（右＝月台側、上、前） */
export function seatLocal(m: CoasterModel, i: number): { r: number; u: number; f: number } {
  const t = BLUEPRINTS[m].train;
  const { row, col } = seatSlot(m, i);
  return { r: (col - (t.perRow - 1) / 2) * t.seatGap, u: t.seatY, f: ((t.rows - 1) / 2 - row) * t.rowPitch };
}

/** 乘客姿勢（本地座標）：列車前端在弧長 s */
export function coasterSeat(m: CoasterModel, i: number, s: number, out: SeatPose): SeatPose {
  const bp = BLUEPRINTS[m];
  const { path } = buildCoaster(bp);
  const { car } = seatSlot(m, i);
  const l = seatLocal(m, i);
  const f = frameAt(path, s - carOffset(bp.train, car), frame);
  out.x = f.x + f.rx * l.r + f.ux * l.u + f.tx * l.f;
  out.y = f.y + f.ry * l.r + f.uy * l.u + f.ty * l.f;
  out.z = f.z + f.rz * l.r + f.uz * l.u + f.tz * l.f;
  out.q = qFromBasis([-f.rx, -f.ry, -f.rz], [f.ux, f.uy, f.uz], [f.tx, f.ty, f.tz]);
  out.yaw = 0;
  out.roll = 0;
  out.straddle = false;
  return out;
}

/** 座位旁的月台站立點（列車停在車站時） */
export function coasterSeatGround(m: CoasterModel, i: number): Pt {
  const p = coasterSeat(m, i, 0, { x: 0, y: 0, z: 0, yaw: 0, roll: 0, straddle: false });
  const st = BLUEPRINTS[m].station;
  return P(p.x, (st.platformZ0 + st.platformZ1) / 2);
}

export function coasterBoardTail(m: CoasterModel, seat: number): Pt[] {
  const g = coasterSeatGround(m, seat);
  const p = coasterSeat(m, seat, 0, { x: 0, y: 0, z: 0, yaw: 0, roll: 0, straddle: false });
  return [g, P(p.x, p.z)];
}

export function coasterExitHead(m: CoasterModel, seat: number): Pt[] {
  const g = coasterSeatGround(m, seat);
  const p = coasterSeat(m, seat, 0, { x: 0, y: 0, z: 0, yaw: 0, roll: 0, straddle: false });
  return [P(p.x, p.z), g];
}

/** 登乘順序：靠月台的座位、離登乘點近的車廂先坐 */
const orders = new Map<CoasterModel, number[]>();
export function coasterSeatOrder(m: CoasterModel): number[] {
  let o = orders.get(m);
  if (!o) {
    const b = coasterLayout(m).board[0];
    const n = coasterSeatCount(m);
    const cols = BLUEPRINTS[m].train.perRow;
    o = Array.from({ length: n }, (_, i) => i).sort((a, c) => {
      const pa = coasterSeatGround(m, a);
      const pc = coasterSeatGround(m, c);
      // 先依車廂（距離登乘點），同一車廂內靠月台側（col 大）先坐
      const ka = Math.round(Math.abs(pa.x - b.x) * 2);
      const kc = Math.round(Math.abs(pc.x - b.x) * 2);
      return ka - kc || seatSlot(m, c).col - seatSlot(m, a).col || a - c;
    });
    if (cols < 1) o = [];
    orders.set(m, o);
  }
  return o;
}

/** 遊客步行時的地面高度：登乘月台 */
export function coasterHeight(m: CoasterModel, x: number, z: number): number {
  const st = BLUEPRINTS[m].station;
  const W = BLUEPRINTS[m].size.w;
  if (z >= st.platformZ0 - 0.02 && z <= st.platformZ1 + 0.02 && x >= -W / 2 + 0.2 && x <= W / 2 - 0.2) return st.platformY;
  return 0;
}

export { COASTER_MODELS };
