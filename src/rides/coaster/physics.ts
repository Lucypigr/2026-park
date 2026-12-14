/**
 * M10 雲霄飛車簡化能量動力學（純數學、固定步長、可重現）。
 *
 * 列車視為沿軌道弧長 s 運動的單一質點群（各車廂在 s − 車廂偏移）：
 *   a = −g · 平均(各車廂切線的 y 分量) − (滾動摩擦 μg + 空氣阻力 k·v²)
 * 再依車廂所在段落套用設備：
 *   鏈條爬升 lift：速度低於鏈條速度時由鏈條帶到鏈條速度（防倒退），高於時自由滑行；
 *   動力輪胎 powered／車站 station：推進或減速到設定速度；
 *   彈射 launch：線性馬達加速到目標速度（推力與位於彈射段的車廂數成正比）；
 *   煞車 brake：高於煞車速度時減速；
 *   回到車站：以固定減速度精準停在停車點（s = 一圈長度）。
 * 失敗條件：非動力段速度降到接近 0（動能不足、停在坡上）或倒退、超過時間上限、數值異常。
 *
 * 以 1/60 秒固定步長預先計算整圈的 s(t)；營運時以經過時間查表插值，因此暫停、倍速與背景分頁
 * 都得到完全相同的結果（與遊戲其他模擬一樣只由 ParkOps 的固定步長推進）。
 */
import { G_TILES } from '../mechRides';
import { frameAt, newFrame, segTypeAt, typeAt, type SegType, type TrackPath } from './track';

/** 列車：車廂數、每節排數與每排座位、車廂長度與間距（地格） */
export interface TrainSpec {
  readonly cars: number;
  readonly rows: number;
  readonly perRow: number;
  readonly carLength: number;
  /** 相鄰車廂（前端到前端）的距離 */
  readonly spacing: number;
  /** 乘客臀部在軌道面上方的高度 */
  readonly seatY: number;
  /** 前後排距離、左右座位距離 */
  readonly rowPitch: number;
  readonly seatGap: number;
}

export interface PhysicsSpec {
  /** 鏈條速度、鏈條帶動加速度 */
  readonly liftSpeed: number;
  readonly liftAccel: number;
  /** 車站出發／進站輪胎速度、動力輪胎段速度、輪胎加減速度 */
  readonly stationSpeed: number;
  readonly poweredSpeed: number;
  readonly driveAccel: number;
  /** 出發前檢查安全壓桿的秒數 */
  readonly dispatchHold: number;
  /** 彈射目標速度與加速度（無彈射段時不使用） */
  readonly launchSpeed: number;
  readonly launchAccel: number;
  /** 煞車段目標速度與減速度、進站停車減速度 */
  readonly brakeSpeed: number;
  readonly brakeDecel: number;
  readonly stopDecel: number;
  /** 滾動摩擦係數、空氣阻力係數（1／格） */
  readonly friction: number;
  readonly drag: number;
}

/** 測試運轉的軌道統計（公尺、公里／小時、秒、G） */
export interface CoasterStats {
  readonly length: number;
  readonly maxHeight: number;
  readonly maxDrop: number;
  readonly avgSpeed: number;
  readonly maxSpeed: number;
  readonly lapTime: number;
  readonly sharpTurns: number;
  readonly inversions: number;
  readonly airtime: number;
  readonly maxVertG: number;
  readonly minVertG: number;
  readonly maxLatG: number;
}

/** 預先計算的一圈運轉（含出發前檢查） */
export interface LapProfile {
  readonly ok: boolean;
  /** 失敗原因（繁體中文）；成功為 null */
  readonly reason: string | null;
  /** 失敗時列車前端的弧長位置 */
  readonly failAt: number | null;
  /** 步長（秒） */
  readonly h: number;
  /** 每一步的列車前端弧長與速度（含出發前檢查） */
  readonly s: Float32Array;
  readonly v: Float32Array;
  /** 總秒數（出發前檢查＋一圈） */
  readonly duration: number;
  readonly hold: number;
  readonly stats: CoasterStats | null;
}

export const LAP_STEP = 1 / 60;
const MAX_TIME = 300;
export const M_PER_TILE = 3;
const KMH = M_PER_TILE * 3.6;
/** 停住判定：非動力段速度低於此值持續 STALL_TIME 秒 */
const STALL_V = 0.04;
const STALL_TIME = 1;
/** 進站停車：最低爬行速度（格／秒） */
const CREEP = 0.25;
/** 急彎：水平轉彎半徑小於此值（格）且持續一段距離 */
const SHARP_R = 1.2;
const SHARP_MIN_LEN = 0.4;

/** 車廂 k 的中心相對列車前端的距離 */
export const carOffset = (t: TrainSpec, k: number) => k * t.spacing + t.carLength / 2;
export const trainLength = (t: TrainSpec) => (t.cars - 1) * t.spacing + t.carLength;
export const trainSeats = (t: TrainSpec) => t.cars * t.rows * t.perRow;

const DRIVEN: ReadonlySet<SegType> = new Set(['station', 'powered', 'lift', 'launch', 'brake']);

/**
 * 模擬一圈（空車或載客結果相同：簡化模型不考慮乘客重量）。
 * efficiency 為 M08-B「營運效率」的效果值（0／0.1／0.2）：縮短出發前檢查、加快車站輪胎與鏈條速度。
 */
export function simulateLap(path: TrackPath, train: TrainSpec, phys: PhysicsSpec, efficiency = 0): LapProfile {
  const h = LAP_STEP;
  const L = path.length;
  const g = G_TILES;
  const hold = Math.round(phys.dispatchHold * (1 - efficiency) * 60) / 60;
  const liftV = phys.liftSpeed * (1 + efficiency);
  const stationV = phys.stationSpeed * (1 + efficiency);
  const offs = Array.from({ length: train.cars }, (_, k) => carOffset(train, k));
  const sArr: number[] = [];
  const vArr: number[] = [];
  for (let t = 0; t < hold - 1e-9; t += h) {
    sArr.push(0);
    vArr.push(0);
  }
  let s = 0;
  let v = 0;
  let t = 0;
  let stall = 0;
  let fail: string | null = null;
  const f = newFrame();
  // 最後進站：列車前端進入車站段（s ≥ L + stationStart）之後
  const stationEntry = L + path.stationStart;
  while (s < L) {
    let slope = 0;
    let lift = false;
    let launch = false;
    let onLaunch = 0;
    let brake = false;
    let station = false;
    let powered = false;
    for (const o of offs) {
      const sc = s - o;
      const ty = segTypeAt(path, sc);
      frameAt(path, sc, f);
      slope += f.ty;
      if (ty === 'lift') lift = true;
      else if (ty === 'launch') {
        launch = true;
        onLaunch++;
      }
      else if (ty === 'brake') brake = true;
      else if (ty === 'station') station = true;
      else if (ty === 'powered') powered = true;
    }
    slope /= offs.length;
    let a = -g * slope - (v > 0 ? phys.friction * g + phys.drag * v * v : 0);
    const final = s >= stationEntry;
    let v1 = v + a * h;
    // 設備優先序：彈射 > 鏈條 > 輪胎（列車跨兩種段落時，由較強的設備帶動）
    // 線性馬達裝在軌道上、每節車廂底部有感應鰭：推力與位於彈射段的車廂數成正比
    if (launch && v1 < phys.launchSpeed) v1 = Math.min(phys.launchSpeed, v1 + ((phys.launchAccel * onLaunch) / offs.length) * h);
    if (lift && !launch && v1 < liftV) v1 = Math.min(liftV, Math.max(v1, v + phys.liftAccel * h));
    if (brake && v1 > phys.brakeSpeed) v1 = Math.max(phys.brakeSpeed, v1 - phys.brakeDecel * h);
    if (((station && !final) || powered) && !launch && !lift) {
      const target = station ? stationV : phys.poweredSpeed;
      if (v1 < target) v1 = Math.min(target, Math.max(v1, v + phys.driveAccel * h));
      else if (v1 > target) v1 = Math.max(target, v1 - phys.driveAccel * h);
    }
    if (final) {
      // 進站：以固定減速度停在 s = L；速度過低時輪胎以爬行速度帶進站
      const rest = L - s;
      const cap = Math.sqrt(2 * phys.stopDecel * rest);
      v1 = Math.min(v1, Math.max(cap, 0.02), stationV);
      if (v1 < Math.min(CREEP, cap)) v1 = Math.min(CREEP, cap);
      if (rest <= Math.max(1e-4, v1 * h)) {
        s = L;
        v = 0;
        sArr.push(s);
        vArr.push(0);
        t += h;
        break;
      }
    }
    if (!Number.isFinite(v1)) {
      fail = '數值異常';
      break;
    }
    if (v1 < 0) {
      fail = '列車倒退（動能不足，無法越過坡頂）';
      break;
    }
    const drivenHere = lift || launch || station || powered || final;
    if (v1 < STALL_V && !drivenHere) {
      stall += h;
      if (stall >= STALL_TIME) {
        fail = '列車停在軌道上（動能不足）';
        break;
      }
    } else stall = 0;
    v = v1;
    s = Math.min(L, s + v * h);
    t += h;
    sArr.push(s);
    vArr.push(v);
    if (t > MAX_TIME) {
      fail = '超過時間上限仍未回到車站';
      break;
    }
  }
  const sF = Float32Array.from(sArr);
  const vF = Float32Array.from(vArr);
  if (fail) {
    return { ok: false, reason: fail, failAt: s, h, s: sF, v: vF, duration: sArr.length * h, hold, stats: null };
  }
  const stats = lapStats(path, train, sF, vF, hold, h);
  return { ok: true, reason: null, failAt: null, h, s: sF, v: vF, duration: sArr.length * h, hold, stats };
}

/** 依預先計算的運轉表，取得經過 t 秒時列車前端的弧長 */
export function profileS(p: LapProfile, t: number): number {
  const n = p.s.length;
  if (n === 0) return 0;
  const f = t / p.h;
  if (f <= 0) return p.s[0];
  if (f >= n - 1) return p.s[n - 1];
  const i = Math.floor(f);
  return p.s[i] + (p.s[i + 1] - p.s[i]) * (f - i);
}

export function profileV(p: LapProfile, t: number): number {
  const n = p.v.length;
  if (n === 0) return 0;
  const i = Math.max(0, Math.min(n - 1, Math.round(t / p.h)));
  return p.v[i];
}

/** 軌道靜態統計：長度、最高點、最大落差、翻轉數、急彎數 */
export function trackShape(path: TrackPath): { length: number; maxHeight: number; maxDrop: number; inversions: number; sharpTurns: number } {
  const n = path.n;
  let maxY = 0;
  for (let i = 0; i < n; i++) maxY = Math.max(maxY, path.pos[i * 3 + 1]);
  // 最大落差：每個局部高點往後連續下降（允許 0.1 格以內的小起伏）的高度差
  let maxDrop = 0;
  for (let i = 0; i < n; i++) {
    const y0 = path.pos[i * 3 + 1];
    const prev = path.pos[((i - 1 + n) % n) * 3 + 1];
    const next = path.pos[((i + 1) % n) * 3 + 1];
    if (!(y0 >= prev && y0 > next)) continue;
    let lo = y0;
    for (let k = 1; k < n; k++) {
      const y = path.pos[((i + k) % n) * 3 + 1];
      if (y < lo) lo = y;
      else if (y > lo + 0.1) break;
    }
    maxDrop = Math.max(maxDrop, y0 - lo);
  }
  // 翻轉：上方向朝下（U.y < −0.3）的連續區段數
  let inversions = 0;
  let inv = path.up[1] < -0.3;
  for (let i = 1; i <= n; i++) {
    const now = path.up[(i % n) * 3 + 1] < -0.3;
    if (now && !inv) inversions++;
    inv = now;
  }
  // 急彎：水平曲率半徑 < SHARP_R 且連續長度 ≥ SHARP_MIN_LEN（迴環不計）
  let sharp = 0;
  let run = 0;
  for (let i = 0; i <= n; i++) {
    const k = i % n;
    const t = [path.tan[k * 3], path.tan[k * 3 + 1], path.tan[k * 3 + 2]];
    const h = Math.hypot(t[0], t[2]);
    const kr = h > 0.3 ? Math.abs(path.curv[k * 3] * -t[2] + path.curv[k * 3 + 2] * t[0]) / h : 0;
    const isSharp = typeAt(path, k) !== 'loop' && kr > 1 / SHARP_R;
    if (isSharp) run += path.ds;
    else {
      if (run >= SHARP_MIN_LEN) sharp++;
      run = 0;
    }
  }
  return { length: path.length * M_PER_TILE, maxHeight: maxY * M_PER_TILE, maxDrop: maxDrop * M_PER_TILE, inversions, sharpTurns: sharp };
}

/** 依運轉表計算速度與 G 力（以列車中間車廂的乘客為準；G 力以 0.12 秒時間常數平滑，近似加速度計） */
function lapStats(path: TrackPath, train: TrainSpec, s: Float32Array, v: Float32Array, hold: number, h: number): CoasterStats {
  const shape = trackShape(path);
  const g = G_TILES;
  const mid = carOffset(train, Math.floor(train.cars / 2));
  const f = newFrame();
  let maxV = 0;
  let vert = 1;
  let lat = 0;
  let maxVert = 1;
  let minVert = 1;
  let maxLat = 0;
  let air = 0;
  const alpha = h / (0.12 + h);
  const start = Math.round(hold / h);
  for (let i = start; i < s.length; i++) {
    const vi = v[i];
    maxV = Math.max(maxV, vi);
    const at = i > 0 ? (v[i] - v[i - 1]) / h : 0;
    const sc = s[i] - mid;
    frameAt(path, sc, f);
    const k = Math.round(((((sc % path.length) + path.length) % path.length) / path.ds)) % path.n;
    const kx = path.curv[k * 3];
    const ky = path.curv[k * 3 + 1];
    const kz = path.curv[k * 3 + 2];
    // 感受到的加速度＝（運動加速度 − 重力）／g；重力為 (0, −g, 0)
    const ax = at * f.tx + vi * vi * kx;
    const ay = at * f.ty + vi * vi * ky + g;
    const az = at * f.tz + vi * vi * kz;
    const gv = (ax * f.ux + ay * f.uy + az * f.uz) / g;
    const gl = (ax * f.rx + ay * f.ry + az * f.rz) / g;
    vert += (gv - vert) * alpha;
    lat += (gl - lat) * alpha;
    maxVert = Math.max(maxVert, vert);
    minVert = Math.min(minVert, vert);
    maxLat = Math.max(maxLat, Math.abs(lat));
    if (vert < 0.2) air += h;
  }
  const lapTime = (s.length - start) * h;
  const r1 = (x: number) => Math.round(x * 10) / 10;
  const r2 = (x: number) => Math.round(x * 100) / 100;
  return {
    length: r1(shape.length),
    maxHeight: r1(shape.maxHeight),
    maxDrop: r1(shape.maxDrop),
    avgSpeed: r1((path.length / Math.max(lapTime, 1e-6)) * KMH),
    maxSpeed: r1(maxV * KMH),
    lapTime: r1(lapTime),
    sharpTurns: shape.sharpTurns,
    inversions: shape.inversions,
    airtime: r1(air),
    maxVertG: r2(maxVert),
    minVertG: r2(minVert),
    maxLatG: r2(maxLat),
  };
}

/** 是否為有動力或煞車的段落（驗證與介面用） */
export const isDriven = (t: SegType) => DRIVEN.has(t);
