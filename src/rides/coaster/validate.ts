/**
 * M10 軌道有效性檢查（純資料，測試運轉前執行；失敗時列出原因，不得開放營運）。
 *  封閉迴路、方向與坡度一致、車站段（第一段、直線、水平、長度足夠）、無零長度段、無數值異常或跳點、
 *  框架連續（迴環不翻轉）、在占地範圍內且高於地面、不與其他建築重疊（占地格皆屬此設施）、
 *  軌道彼此間距足夠（允許立體交叉）、月台與排隊區上方淨空、列車能跑完一圈（由物理測試運轉判定）。
 */
import { trainLength } from './physics';
import type { BuiltCoaster } from './coaster';
import { typeAt } from './track';

export interface TrackIssue {
  readonly code: 'closure' | 'station' | 'segment' | 'nan' | 'jump' | 'frame' | 'bounds' | 'ground' | 'clearance' | 'queue' | 'building' | 'lap';
  readonly message: string;
}

export interface TrackValidation {
  readonly ok: boolean;
  readonly issues: readonly TrackIssue[];
}

/** 驗證門檻（地格） */
export const TRACK_RULES = {
  /** 設計封閉誤差上限（修正前）、方向誤差（度）、坡度誤差 */
  maxCloseError: 0.6,
  maxHeadingError: 0.5,
  maxGradeError: 0.05,
  /** 軌道中心距占地邊緣的最小距離、最低軌道面高度 */
  edgeMargin: 0.15,
  minRailY: 0.15,
  /** 不相鄰的軌道（沿軌道相距超過 clearSpan）之間最小三維距離（立體交叉需垂直錯開） */
  minClearance: 0.55,
  clearSpan: 2.0,
  /** 月台與排隊區（車站正面一側）上方的淨空高度 */
  queueHeadroom: 1.2,
  /** 相鄰取樣點的切線／上方向最大夾角（度） */
  maxBendStep: 12,
} as const;

/**
 * occupied：可選，回報本地座標 (x, z) 所在地格是否屬於此設施（建造系統提供）；
 * 未提供時只檢查占地範圍。
 */
export function validateTrack(c: BuiltCoaster, occupied?: (x: number, z: number) => boolean): TrackValidation {
  const issues: TrackIssue[] = [];
  const add = (code: TrackIssue['code'], message: string) => {
    if (!issues.some((i) => i.code === code)) issues.push({ code, message });
  };
  const { bp, centerline: cl, path } = c;
  const R = TRACK_RULES;
  // 封閉與一致
  if (cl.closeError > R.maxCloseError) add('closure', `軌道未封閉：終點與車站相差 ${(cl.closeError * 3).toFixed(1)} 公尺`);
  if (cl.headingError > R.maxHeadingError) add('closure', `軌道終點方向與車站不一致（相差 ${cl.headingError.toFixed(1)}°）`);
  if (cl.gradeError > R.maxGradeError) add('closure', '軌道回到車站時不是水平');
  // 車站段
  const st = bp.segments[0];
  if (!st || st.type !== 'station') add('station', '第一段必須是車站');
  else {
    if ((st.turn ?? 0) !== 0 || (st.rise ?? 0) !== 0 || (st.grade ?? 0) !== 0) add('station', '車站段必須是水平直線');
    const need = trainLength(bp.train) + 0.35;
    if ((st.len ?? 0) < need) add('station', `車站長度不足（需要 ${(need * 3).toFixed(1)} 公尺以容納整列車）`);
  }
  bp.segments.forEach((s, k) => {
    if (s.type === 'station' && k > 0) add('station', '只能有一個車站段');
    if (!s.loop && !((s.len ?? 0) > 0.05)) add('segment', `第 ${k + 1} 段長度為 0`);
    if (s.loop && !(s.loop.rb > 0.3 && s.loop.rt > 0.2)) add('segment', `第 ${k + 1} 段迴環尺寸無效`);
  });
  // 取樣檢查
  const n = path.n;
  const P = path.pos;
  const hx = bp.size.w / 2 - R.edgeMargin;
  const hz = bp.size.d / 2 - R.edgeMargin;
  const cosStep = Math.cos((R.maxBendStep * Math.PI) / 180);
  for (let i = 0; i < n; i++) {
    const x = P[i * 3];
    const y = P[i * 3 + 1];
    const z = P[i * 3 + 2];
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z) || !Number.isFinite(path.up[i * 3 + 1])) {
      add('nan', '軌道資料有數值錯誤');
      break;
    }
    const j = (i + 1) % n;
    const d = Math.hypot(P[j * 3] - x, P[j * 3 + 1] - y, P[j * 3 + 2] - z);
    if (d < path.ds * 0.5 || d > path.ds * 1.5) add('jump', '軌道有跳點或重疊點');
    const tDot = path.tan[i * 3] * path.tan[j * 3] + path.tan[i * 3 + 1] * path.tan[j * 3 + 1] + path.tan[i * 3 + 2] * path.tan[j * 3 + 2];
    const uDot = path.up[i * 3] * path.up[j * 3] + path.up[i * 3 + 1] * path.up[j * 3 + 1] + path.up[i * 3 + 2] * path.up[j * 3 + 2];
    if (tDot < cosStep) add('jump', '軌道方向突然轉折');
    if (uDot < cosStep) add('frame', '軌道框架翻轉（列車姿勢不連續）');
    if (Math.abs(x) > hx || Math.abs(z) > hz) add('bounds', '軌道超出設施占地範圍');
    if (y < R.minRailY) add('ground', '軌道低於地面');
    if (occupied && !occupied(x, z)) add('building', '軌道經過不屬於此設施的地格（與其他建築重疊）');
    // 月台與排隊區（車站正面一側）：非車站段不可低空經過
    if (typeAt(path, i) !== 'station' && z > bp.station.z + 0.2 && y < R.queueHeadroom) add('queue', '軌道穿過月台或排隊區');
  }
  // 軌道彼此間距：空間雜湊，只比較沿軌道相距超過 clearSpan 的取樣點
  const cell = R.minClearance;
  const grid = new Map<string, number[]>();
  const key = (x: number, y: number, z: number) => `${Math.floor(x / cell)},${Math.floor(y / cell)},${Math.floor(z / cell)}`;
  for (let i = 0; i < n; i++) {
    const k = key(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]);
    const a = grid.get(k);
    if (a) a.push(i);
    else grid.set(k, [i]);
  }
  const span = Math.round(R.clearSpan / path.ds);
  outer: for (let i = 0; i < n; i++) {
    const cx = Math.floor(P[i * 3] / cell);
    const cy = Math.floor(P[i * 3 + 1] / cell);
    const cz = Math.floor(P[i * 3 + 2] / cell);
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        for (let dz = -1; dz <= 1; dz++) {
          const a = grid.get(`${cx + dx},${cy + dy},${cz + dz}`);
          if (!a) continue;
          for (const j of a) {
            let sep = Math.abs(i - j);
            sep = Math.min(sep, n - sep);
            if (sep <= span) continue;
            const d = Math.hypot(P[j * 3] - P[i * 3], P[j * 3 + 1] - P[i * 3 + 1], P[j * 3 + 2] - P[i * 3 + 2]);
            if (d < R.minClearance) {
              add('clearance', `軌道彼此過近（相距 ${(d * 3).toFixed(1)} 公尺）；交叉處需上下錯開`);
              break outer;
            }
          }
        }
  }
  if (!c.lap.ok) add('lap', `測試列車無法跑完一圈：${c.lap.reason}`);
  return { ok: issues.length === 0, issues };
}
