/**
 * M10 雲霄飛車共用軌道架構（純數學，不依賴 Three.js）。
 *
 * 軌道資料（藍圖）與視覺完全分離：藍圖是一串有順序、首尾相接的軌道段（TrackSegment），
 * 每段有類型（車站、直線、平面轉彎、鏈條爬升、下坡、高架弧線〔山丘〕、傾斜轉彎、垂直迴環、
 * 動力輪胎、彈射、煞車）、平面長度、轉向角（曲率）、高度變化與結束坡度、最大傾斜角。
 * buildCenterline 依序接成連續曲線（平面曲率兩端緩和、高度用三次 Hermite 讓坡度連續、
 * 迴環依曲率積分成底部較緩、頂部較急的水滴形），buildTrackPath 再依弧長等距取樣（約 0.05 格），
 * 得到每個取樣點的位置、切線、上方向、右方向、曲率向量、段落類型與傾斜角。
 * 模型、列車、乘客、物理與驗證都只讀這份取樣資料，未來的軌道編輯器只要輸出同樣的藍圖即可共用。
 *
 * 框架（frame）：一般路段以「世界上方向投影到切線的垂直面」為基準再加上傾斜角；
 * 迴環與接近垂直的路段改用平行移動（parallel transport），因此迴環頂端自然倒轉、不會翻轉跳動；
 * 平行移動區段結束時與一般框架的角度差平均分散到整段，維持連續。
 *
 * 弧長原點 s = 0 為車站停車點（第一節車廂前端），列車沿 +s 前進；一圈長度 length，s 以 length 循環。
 * 單位：地格（1 格 ≈ 3 公尺），本地座標與其他設施相同（占地中心為原點、+Z 為正面）。
 */

export type SegType = 'station' | 'straight' | 'turn' | 'lift' | 'drop' | 'hill' | 'banked' | 'loop' | 'powered' | 'launch' | 'brake';

export const SEG_TYPES: readonly SegType[] = ['station', 'straight', 'turn', 'lift', 'drop', 'hill', 'banked', 'loop', 'powered', 'launch', 'brake'];

export const SEG_LABELS: Record<SegType, string> = {
  station: '車站',
  straight: '直線',
  turn: '平面轉彎',
  lift: '鏈條爬升',
  drop: '下坡',
  hill: '高架弧線',
  banked: '傾斜轉彎',
  loop: '垂直迴環',
  powered: '動力輪胎',
  launch: '彈射加速',
  brake: '煞車',
};

/**
 * 軌道段（藍圖的基本單位，依序首尾相接）：
 *  len   平面長度（地格；迴環段不使用，由形狀決定）
 *  turn  平面轉向角（度；正值＝由上往下看逆時針，例如向東行駛轉向北）
 *  rise  高度變化（地格）；grade 為此段結束時的坡度（dy/dl，預設 0＝水平），起點坡度沿用上一段
 *  bank  最大傾斜角（度）；實際傾斜依測得速度自動計算，讓轉彎時側向 G 力接近 0，不超過此值
 *  loop  垂直迴環：底部半徑 rb、頂部半徑 rt（水滴形，底部較緩、頂部較急）、橫向位移 shift（正值向左）
 */
export interface TrackSegment {
  readonly type: SegType;
  readonly len?: number;
  readonly turn?: number;
  readonly rise?: number;
  readonly grade?: number;
  readonly bank?: number;
  readonly loop?: { readonly rb: number; readonly rt: number; readonly shift: number };
}

/** 起點：車站段起點位置與行駛方向（yaw，(sin, cos) 為 (x, z) 方向；π/2＝向東） */
export interface TrackStart {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly heading: number;
}

/** 由軌道段產生的密集中心線（尚未依弧長等距取樣） */
export interface Centerline {
  readonly pts: Float64Array;
  /** 每個點所屬的段落索引 */
  readonly seg: Uint16Array;
  /** 每個點的最大傾斜角（度） */
  readonly bankMax: Float32Array;
  /** 修正前的封閉誤差（終點與起點的距離，地格）與方向誤差（度） */
  readonly closeError: number;
  /** 修正前的座標（設計與除錯用） */
  readonly raw: Float64Array;
  readonly headingError: number;
  readonly gradeError: number;
}

const STEP = 0.02;

/**
 * 依序把軌道段接起來（平面：曲率沿段落平滑變化；高度：三次 Hermite，坡度連續；迴環：依曲率積分的水滴形）。
 * 終點與起點的小誤差（設計時的四捨五入）沿非車站段平均分散修正；誤差大小保留給驗證判斷。
 */
export function buildCenterline(segs: readonly TrackSegment[], start: TrackStart): Centerline {
  const pts: number[] = [];
  const segIdx: number[] = [];
  const bankArr: number[] = [];
  const plan: number[] = [];
  let x = start.x;
  let y = start.y;
  let z = start.z;
  let psi = start.heading;
  let grade = 0;
  let d = 0;
  const push = (k: number, bank: number) => {
    pts.push(x, y, z);
    segIdx.push(k);
    bankArr.push(bank);
    plan.push(d);
  };
  segs.forEach((sg, k) => {
    const bank = sg.bank ?? 0;
    if (sg.loop) {
      const { rb, rt, shift } = sg.loop;
      const fx = Math.sin(psi);
      const fz = Math.cos(psi);
      // 左方向（psi 增加的一側）：(cos ψ, −sin ψ)
      const lx = Math.cos(psi);
      const lz = -Math.sin(psi);
      let phi = 0;
      let fwd = 0;
      let up = 0;
      const x0 = x;
      const y0 = y;
      const z0 = z;
      const dphi = 0.01;
      while (phi < Math.PI * 2 - 1e-9) {
        const k1 = 1 / rb + (1 / rt - 1 / rb) * (1 - Math.cos(phi)) / 2;
        const ds = dphi / k1;
        const mid = phi + dphi / 2;
        fwd += Math.cos(mid) * ds;
        up += Math.sin(mid) * ds;
        phi += dphi;
        const sh = shift * smooth(Math.min(1, phi / (Math.PI * 2)));
        x = x0 + fx * fwd + lx * sh;
        z = z0 + fz * fwd + lz * sh;
        y = y0 + up;
        d += ds;
        push(k, 0);
      }
      grade = 0;
      return;
    }
    const L = Math.max(STEP, sg.len ?? 1);
    const turn = ((sg.turn ?? 0) * Math.PI) / 180;
    const rise = sg.rise ?? 0;
    const m0 = grade;
    const m1 = sg.grade ?? 0;
    const y0 = y;
    const n = Math.max(1, Math.ceil(L / STEP));
    const h = L / n;
    // 平面曲率：平均值 ×（1 − 0.8·cos 2πu），兩端緩和
    const avg = turn / L;
    for (let i = 1; i <= n; i++) {
      const u0 = (i - 1) / n;
      const u1 = i / n;
      const um = (u0 + u1) / 2;
      const kappa = avg * (1 - 0.8 * Math.cos(2 * Math.PI * um));
      const pm = psi + (kappa * h) / 2;
      x += Math.sin(pm) * h;
      z += Math.cos(pm) * h;
      psi += kappa * h;
      // Hermite：y(u) = h00·y0 + h10·m0·L + h01·y1 + h11·m1·L
      const u = u1;
      const h00 = 2 * u * u * u - 3 * u * u + 1;
      const h10 = u * u * u - 2 * u * u + u;
      const h01 = -2 * u * u * u + 3 * u * u;
      const h11 = u * u * u - u * u;
      y = h00 * y0 + h10 * m0 * L + h01 * (y0 + rise) + h11 * m1 * L;
      d += h;
      push(k, bank);
    }
    grade = m1;
  });
  // 封閉誤差：最後一點應回到起點
  const n = segIdx.length;
  const ex = start.x - x;
  const ey = start.y - y;
  const ez = start.z - z;
  let dpsi = (psi - start.heading) % (Math.PI * 2);
  if (dpsi > Math.PI) dpsi -= Math.PI * 2;
  if (dpsi < -Math.PI) dpsi += Math.PI * 2;
  // 依非車站段的累計平面距離分散修正
  const w = new Float64Array(n);
  let acc = 0;
  for (let i = 0; i < n; i++) {
    const ds = i === 0 ? plan[0] : plan[i] - plan[i - 1];
    if (segs[segIdx[i]].type !== 'station') acc += ds;
    w[i] = acc;
  }
  const out = new Float64Array(n * 3);
  for (let i = 0; i < n; i++) {
    const f = acc > 0 ? w[i] / acc : 0;
    out[i * 3] = pts[i * 3] + ex * f;
    out[i * 3 + 1] = pts[i * 3 + 1] + ey * f;
    out[i * 3 + 2] = pts[i * 3 + 2] + ez * f;
  }
  return {
    pts: out,
    seg: Uint16Array.from(segIdx),
    bankMax: Float32Array.from(bankArr),
    closeError: Math.hypot(ex, ey, ez),
    raw: Float64Array.from(pts),
    headingError: Math.abs((dpsi * 180) / Math.PI),
    gradeError: Math.abs(grade),
  };
}

/** 依弧長等距取樣的軌道（所有向量為單位向量；陣列長度 3n） */
export interface TrackPath {
  readonly n: number;
  readonly ds: number;
  readonly length: number;
  readonly pos: Float64Array;
  readonly tan: Float64Array;
  readonly up: Float64Array;
  readonly right: Float64Array;
  /** 曲率向量 dT/ds（已平滑） */
  readonly curv: Float64Array;
  /** 段落類型（SEG_TYPES 索引）與所屬軌道段 */
  readonly type: Uint8Array;
  readonly seg: Uint16Array;
  /** 實際傾斜角（弧度，正值＝向右傾） */
  readonly bank: Float64Array;
  /** 車站段在 s 上的範圍 [stationStart, 0]（stationStart 為負值，表示停車點後方的車站長度） */
  readonly stationStart: number;
  readonly stationEnd: number;
}

/** 某弧長位置的框架（插值結果） */
export interface TrackFrame {
  x: number;
  y: number;
  z: number;
  tx: number;
  ty: number;
  tz: number;
  ux: number;
  uy: number;
  uz: number;
  rx: number;
  ry: number;
  rz: number;
  type: SegType;
}

export const newFrame = (): TrackFrame => ({ x: 0, y: 0, z: 0, tx: 0, ty: 0, tz: 1, ux: 0, uy: 1, uz: 0, rx: -1, ry: 0, rz: 0, type: 'straight' });

const RESAMPLE = 0.05;
/** 一般框架與平行移動的切換：切線接近垂直（|T·Y| > 此值）時改用平行移動 */
const PT_SLOPE = 0.9;
/** 尚未測得速度時（預覽）傾斜角完全生效的轉彎曲率（1／半徑，地格） */
const BANK_FULL_CURV = 1 / 2.2;
/** 傾斜角平滑範圍（± 取樣數，約 ±0.5 格） */
const BANK_SMOOTH = 10;
/** 重力（地格／秒²），與 mechRides.G_TILES 相同 */
const G = 9.81 / 3;

type V = [number, number, number];

const smooth = (t: number) => t * t * (3 - 2 * t);

/** 以 axis（單位向量）為軸旋轉向量 v 角度 a（Rodrigues） */
function rotAxis(v: V, axis: V, a: number): V {
  const c = Math.cos(a);
  const s = Math.sin(a);
  const d = v[0] * axis[0] + v[1] * axis[1] + v[2] * axis[2];
  const cx = axis[1] * v[2] - axis[2] * v[1];
  const cy = axis[2] * v[0] - axis[0] * v[2];
  const cz = axis[0] * v[1] - axis[1] * v[0];
  return [v[0] * c + cx * s + axis[0] * d * (1 - c), v[1] * c + cy * s + axis[1] * d * (1 - c), v[2] * c + cz * s + axis[2] * d * (1 - c)];
}

function norm(v: V): V {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

export interface PathOptions {
  /** 停車點距車站段末端的距離 */
  readonly stopMargin?: number;
  /** 測得的速度（地格／秒，依弧長 s）：提供時傾斜角取「側向 G 力為 0」的理想值（不超過段落上限） */
  readonly speed?: ((s: number) => number) | null;
}

/**
 * 由密集中心線建立依弧長等距取樣的軌道。第一段必須是車站段（起點＝車站起點）。
 */
export function buildTrackPath(cl: Centerline, segs: readonly TrackSegment[], start: TrackStart, opts: PathOptions = {}): TrackPath {
  if (segs[0]?.type !== 'station') throw new Error('第一段必須是車站');
  const stopMargin = opts.stopMargin ?? 0.25;
  // 密集點：起點 + 產生的點（最後一點經修正後與起點重合，捨去）
  const m = cl.seg.length;
  const nd = m;
  const dense = new Float64Array(nd * 3);
  const dSeg = new Uint16Array(nd);
  const dBank = new Float64Array(nd);
  dense[0] = start.x;
  dense[1] = start.y;
  dense[2] = start.z;
  dSeg[0] = 0;
  dBank[0] = cl.bankMax[0];
  for (let i = 0; i < m - 1; i++) {
    dense[(i + 1) * 3] = cl.pts[i * 3];
    dense[(i + 1) * 3 + 1] = cl.pts[i * 3 + 1];
    dense[(i + 1) * 3 + 2] = cl.pts[i * 3 + 2];
    dSeg[i + 1] = cl.seg[i];
    dBank[i + 1] = cl.bankMax[i];
  }
  const cum = new Float64Array(nd + 1);
  for (let i = 0; i < nd; i++) {
    const a = i * 3;
    const b = ((i + 1) % nd) * 3;
    cum[i + 1] = cum[i] + Math.hypot(dense[b] - dense[a], dense[b + 1] - dense[a + 1], dense[b + 2] - dense[a + 2]);
  }
  const length0 = cum[nd];
  let lastStation = 0;
  while (lastStation + 1 < nd && dSeg[lastStation + 1] === 0) lastStation++;
  const stationEndRaw = cum[lastStation];
  const stop = stationEndRaw - stopMargin;
  // 依弧長等距重新取樣，原點在停車點
  const n = Math.max(16, Math.round(length0 / RESAMPLE));
  const ds = length0 / n;
  const pos = new Float64Array(n * 3);
  const type = new Uint8Array(n);
  const seg = new Uint16Array(n);
  const bankMax = new Float64Array(n);
  let j = 0;
  for (let i = 0; i < n; i++) {
    let s = (stop + i * ds) % length0;
    if (s < 0) s += length0;
    if (cum[j] > s) j = 0;
    while (j < nd - 1 && cum[j + 1] < s) j++;
    const a = j * 3;
    const b = ((j + 1) % nd) * 3;
    const L = cum[j + 1] - cum[j];
    const t = L > 0 ? (s - cum[j]) / L : 0;
    pos[i * 3] = dense[a] + (dense[b] - dense[a]) * t;
    pos[i * 3 + 1] = dense[a + 1] + (dense[b + 1] - dense[a + 1]) * t;
    pos[i * 3 + 2] = dense[a + 2] + (dense[b + 2] - dense[a + 2]) * t;
    const k = t < 0.5 ? j : (j + 1) % nd;
    seg[i] = dSeg[k];
    type[i] = SEG_TYPES.indexOf(segs[dSeg[k]].type);
    bankMax[i] = (dBank[k] * Math.PI) / 180;
  }
  // 切線（中央差分）
  const tan = new Float64Array(n * 3);
  for (let i = 0; i < n; i++) {
    const a = ((i - 1 + n) % n) * 3;
    const b = ((i + 1) % n) * 3;
    tan.set(norm([pos[b] - pos[a], pos[b + 1] - pos[a + 1], pos[b + 2] - pos[a + 2]]), i * 3);
  }
  const T = (i: number): V => {
    const k = (((i % n) + n) % n) * 3;
    return [tan[k], tan[k + 1], tan[k + 2]];
  };
  // 曲率向量（±w 樣本的切線差）再做滑動平均
  const curv0 = new Float64Array(n * 3);
  const w = 3;
  for (let i = 0; i < n; i++) {
    const a = T(i - w);
    const b = T(i + w);
    for (let k = 0; k < 3; k++) curv0[i * 3 + k] = (b[k] - a[k]) / (2 * w * ds);
  }
  const curv = new Float64Array(n * 3);
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < 3; k++) {
      let sum = 0;
      for (let d = -2; d <= 2; d++) sum += curv0[((((i + d) % n) + n) % n) * 3 + k];
      curv[i * 3 + k] = sum / 5;
    }
  }
  // 傾斜角：右轉為正；有測得速度時取理想傾斜 atan(v²κ/g)，否則依曲率比例；不超過段落上限，再平滑
  const bank0 = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const t = T(i);
    const h = Math.hypot(t[0], t[2]);
    if (h < 0.3 || bankMax[i] <= 0) continue;
    // 右方向（水平）＝ T × Y ／|…| = (−tz, 0, tx)/h
    const kr = (curv[i * 3] * -t[2] + curv[i * 3 + 2] * t[0]) / h;
    const v = opts.speed ? opts.speed(i * ds) : 0;
    const ideal = opts.speed ? Math.atan2(v * v * kr, G) : bankMax[i] * Math.max(-1, Math.min(1, kr / BANK_FULL_CURV));
    bank0[i] = Math.max(-bankMax[i], Math.min(bankMax[i], ideal));
  }
  const bank = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let sum = 0;
    for (let d = -BANK_SMOOTH; d <= BANK_SMOOTH; d++) sum += bank0[(((i + d) % n) + n) % n];
    bank[i] = sum / (BANK_SMOOTH * 2 + 1);
  }
  // 上方向：一般框架＝世界上方向投影＋傾斜；迴環與接近垂直段用平行移動
  const up = new Float64Array(n * 3);
  const isPT = new Uint8Array(n);
  for (let i = 0; i < n; i++) isPT[i] = SEG_TYPES[type[i]] === 'loop' || Math.abs(tan[i * 3 + 1]) > PT_SLOPE ? 1 : 0;
  const worldUp = (i: number): V => {
    const t = T(i);
    const d = t[1];
    return rotAxis(norm([-d * t[0], 1 - d * t[1], -d * t[2]]), t, bank[i]);
  };
  for (let i = 0; i < n; i++) if (!isPT[i]) up.set(worldUp(i), i * 3);
  if (isPT[0]) throw new Error('車站不可為迴環或垂直段');
  let i = 0;
  while (i < n) {
    if (!isPT[i]) {
      i++;
      continue;
    }
    const a = i;
    while (i < n && isPT[i]) i++;
    const b = i - 1;
    let u: V = [up[(a - 1) * 3], up[(a - 1) * 3 + 1], up[(a - 1) * 3 + 2]];
    for (let k = a; k <= b + 1; k++) {
      const t = T(k);
      const d = u[0] * t[0] + u[1] * t[1] + u[2] * t[2];
      u = norm([u[0] - d * t[0], u[1] - d * t[1], u[2] - d * t[2]]);
      if (k <= b) up.set(u, k * 3);
    }
    // 結束點的目標（一般框架）與平行移動結果的角度差，平均分散到整段
    const e = (b + 1) % n;
    const target: V = [up[e * 3], up[e * 3 + 1], up[e * 3 + 2]];
    const te = T(e);
    const cr: V = [u[1] * target[2] - u[2] * target[1], u[2] * target[0] - u[0] * target[2], u[0] * target[1] - u[1] * target[0]];
    const ang = Math.atan2(cr[0] * te[0] + cr[1] * te[1] + cr[2] * te[2], u[0] * target[0] + u[1] * target[1] + u[2] * target[2]);
    const cnt = b - a + 2;
    for (let k = a; k <= b; k++) up.set(norm(rotAxis([up[k * 3], up[k * 3 + 1], up[k * 3 + 2]], T(k), (ang * (k - a + 1)) / cnt)), k * 3);
  }
  // 右方向 R = T × U
  const right = new Float64Array(n * 3);
  for (let k = 0; k < n; k++) {
    const t = T(k);
    const u: V = [up[k * 3], up[k * 3 + 1], up[k * 3 + 2]];
    right.set(norm([t[1] * u[2] - t[2] * u[1], t[2] * u[0] - t[0] * u[2], t[0] * u[1] - t[1] * u[0]]), k * 3);
  }
  // 實際傾斜角（相對世界上方向投影）：一般段即 bank；平行移動段另算
  return { n, ds, length: length0, pos, tan, up, right, curv, type, seg, bank, stationStart: -stop, stationEnd: stopMargin };
}

/** s 以一圈長度循環到 [0, length) */
export function wrapS(path: TrackPath, s: number): number {
  const L = path.length;
  const r = s % L;
  return r < 0 ? r + L : r;
}

/** 取得弧長 s 的框架（相鄰取樣線性插值後重新正交化） */
export function frameAt(path: TrackPath, s: number, out: TrackFrame): TrackFrame {
  const f = wrapS(path, s) / path.ds;
  const i = Math.floor(f) % path.n;
  const j = (i + 1) % path.n;
  const t = f - Math.floor(f);
  const P = path.pos;
  const Tn = path.tan;
  const U = path.up;
  const a = i * 3;
  const b = j * 3;
  out.x = P[a] + (P[b] - P[a]) * t;
  out.y = P[a + 1] + (P[b + 1] - P[a + 1]) * t;
  out.z = P[a + 2] + (P[b + 2] - P[a + 2]) * t;
  let tx = Tn[a] + (Tn[b] - Tn[a]) * t;
  let ty = Tn[a + 1] + (Tn[b + 1] - Tn[a + 1]) * t;
  let tz = Tn[a + 2] + (Tn[b + 2] - Tn[a + 2]) * t;
  const tl = Math.hypot(tx, ty, tz) || 1;
  tx /= tl;
  ty /= tl;
  tz /= tl;
  let ux = U[a] + (U[b] - U[a]) * t;
  let uy = U[a + 1] + (U[b + 1] - U[a + 1]) * t;
  let uz = U[a + 2] + (U[b + 2] - U[a + 2]) * t;
  const d = ux * tx + uy * ty + uz * tz;
  ux -= d * tx;
  uy -= d * ty;
  uz -= d * tz;
  const ul = Math.hypot(ux, uy, uz) || 1;
  ux /= ul;
  uy /= ul;
  uz /= ul;
  out.tx = tx;
  out.ty = ty;
  out.tz = tz;
  out.ux = ux;
  out.uy = uy;
  out.uz = uz;
  out.rx = ty * uz - tz * uy;
  out.ry = tz * ux - tx * uz;
  out.rz = tx * uy - ty * ux;
  out.type = SEG_TYPES[path.type[t < 0.5 ? i : j]];
  return out;
}

/** 取樣點 i 的段落類型 */
export const typeAt = (path: TrackPath, i: number): SegType => SEG_TYPES[path.type[((i % path.n) + path.n) % path.n]];

/** 弧長 s 所在段落類型 */
export function segTypeAt(path: TrackPath, s: number): SegType {
  return SEG_TYPES[path.type[Math.round(wrapS(path, s) / path.ds) % path.n]];
}
