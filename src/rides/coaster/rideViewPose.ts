/**
 * M10 搭乘視角的鏡頭姿勢（純數學，不依賴 Three.js；設施本地座標）。
 *  - 第一人稱：第一節車廂前排座位的眼睛高度，前方＝軌道切線、上方＝軌道上方向（迴環中跟著倒轉）。
 *  - 第三人稱：列車後方軌道上方的追蹤鏡頭，看向列車中段，上方固定為世界上方。
 *  - 減少晃動：第一人稱的上方向往世界上方混合（減少左右傾斜，倒轉段除外）並降低視野；第三人稱拉高拉遠。
 * 與乘客座位使用同一條軌道曲線與車廂弧長（carOffset），不建立任何遊客或交易。
 */
import { BLUEPRINTS, type CoasterModel } from './blueprints';
import { buildCoaster } from './coaster';
import { carOffset, trainLength } from './physics';
import { frameAt, newFrame } from './track';

export type RideViewMode = 'first' | 'third';

export interface ViewPose {
  x: number;
  y: number;
  z: number;
  /** 前方與上方（單位向量，互相正交） */
  fx: number;
  fy: number;
  fz: number;
  ux: number;
  uy: number;
  uz: number;
  /** 建議垂直視野（度） */
  fov: number;
}

export const RIDE_VIEW_RULES = {
  /** 第一人稱：眼睛在座位上方、座位前方的距離（地格） */
  eyeUp: 0.27,
  eyeFwd: 0.04,
  fov: 72,
  /** 減少晃動：上方向混合世界上方的比例、視野 */
  reduceBlend: 0.7,
  reduceFov: 60,
  /** 第三人稱：後方距離（列車尾端之後）、高度；減少晃動時 */
  chaseBack: 1.3,
  chaseUp: 1.0,
  reduceBack: 1.9,
  reduceUp: 1.6,
  chaseFov: 60,
} as const;

export const newViewPose = (): ViewPose => ({ x: 0, y: 0, z: 0, fx: 0, fy: 0, fz: 1, ux: 0, uy: 1, uz: 0, fov: 60 });

const f = newFrame();
const g = newFrame();

function normalize(v: [number, number, number]): [number, number, number] {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

/** 列車前端在弧長 s 時的鏡頭姿勢 */
export function rideViewPose(model: CoasterModel, s: number, mode: RideViewMode, reduce: boolean, out: ViewPose): ViewPose {
  const bp = BLUEPRINTS[model];
  const { path } = buildCoaster(bp);
  const R = RIDE_VIEW_RULES;
  const t = bp.train;
  if (mode === 'first') {
    frameAt(path, s - carOffset(t, 0), f);
    const front = ((t.rows - 1) / 2) * t.rowPitch + R.eyeFwd;
    out.x = f.x + f.ux * (t.seatY + R.eyeUp) + f.tx * front;
    out.y = f.y + f.uy * (t.seatY + R.eyeUp) + f.ty * front;
    out.z = f.z + f.uz * (t.seatY + R.eyeUp) + f.tz * front;
    let up: [number, number, number] = [f.ux, f.uy, f.uz];
    if (reduce && f.uy > 0.1) {
      // 混合比例隨上方向平滑變化（接近垂直或倒轉時逐漸降為 0），避免在門檻處跳動
      const k = R.reduceBlend * Math.min(1, (f.uy - 0.1) / 0.5);
      up = normalize([f.ux * (1 - k), f.uy * (1 - k) + k, f.uz * (1 - k)]);
    }
    // 上方向與前方正交化
    const d = up[0] * f.tx + up[1] * f.ty + up[2] * f.tz;
    up = normalize([up[0] - d * f.tx, up[1] - d * f.ty, up[2] - d * f.tz]);
    out.fx = f.tx;
    out.fy = f.ty;
    out.fz = f.tz;
    out.ux = up[0];
    out.uy = up[1];
    out.uz = up[2];
    out.fov = reduce ? R.reduceFov : R.fov;
    return out;
  }
  // 第三人稱：鏡頭在列車尾端後方的軌道上方，看向列車中段
  const len = trainLength(t);
  frameAt(path, s - len / 2, f);
  frameAt(path, s - len - (reduce ? R.reduceBack : R.chaseBack), g);
  const up = reduce ? R.reduceUp : R.chaseUp;
  out.x = g.x;
  out.y = Math.max(g.y, f.y) + up;
  out.z = g.z;
  const fwd = normalize([f.x - out.x, f.y + 0.15 - out.y, f.z - out.z]);
  out.fx = fwd[0];
  out.fy = fwd[1];
  out.fz = fwd[2];
  // 世界上方對前方正交化
  const d = fwd[1];
  const u = normalize([-d * fwd[0], 1 - d * fwd[1], -d * fwd[2]]);
  out.ux = u[0];
  out.uy = u[1];
  out.uz = u[2];
  out.fov = R.chaseFov;
  return out;
}
