/**
 * M10 雲霄飛車組裝：藍圖 → 中心線 → 軌道取樣 → 測試運轉（物理）→ 依測得速度自動傾斜的最終軌道。
 * 同一藍圖與營運效率只計算一次（快取），模型、模擬、驗證與介面共用同一份結果。
 */
import { blueprintStart, type CoasterBlueprint } from './blueprints';
import { profileV, simulateLap, type LapProfile } from './physics';
import { buildCenterline, buildTrackPath, type Centerline, type TrackPath } from './track';

export interface BuiltCoaster {
  readonly bp: CoasterBlueprint;
  readonly centerline: Centerline;
  readonly path: TrackPath;
  /** 未升級（效率 0）的運轉；評分與軌道統計以此為準 */
  readonly lap: LapProfile;
}

const cache = new Map<string, BuiltCoaster>();
const laps = new Map<string, LapProfile>();

/** 依弧長查詢速度（以前端車廂經過該處的速度近似） */
function speedOfS(path: TrackPath, lap: LapProfile): (s: number) => number {
  const n = path.n;
  const v = new Float64Array(n);
  let k = 0;
  for (let i = 0; i < lap.s.length; i++) {
    const idx = Math.min(n - 1, Math.floor(lap.s[i] / path.ds));
    while (k <= idx) v[k++] = lap.v[i];
  }
  for (; k < n; k++) v[k] = 0;
  return (s: number) => v[Math.min(n - 1, Math.max(0, Math.floor(s / path.ds)))];
}

export function buildCoaster(bp: CoasterBlueprint): BuiltCoaster {
  const hit = cache.get(bp.id);
  if (hit && hit.bp === bp) return hit;
  const start = blueprintStart(bp);
  const centerline = buildCenterline(bp.segments, start);
  // 物理只依切線坡度，與傾斜無關：先以預覽傾斜模擬，再用測得速度計算理想傾斜
  const path0 = buildTrackPath(centerline, bp.segments, start);
  const lap0 = simulateLap(path0, bp.train, bp.physics);
  const path = lap0.ok ? buildTrackPath(centerline, bp.segments, start, { speed: speedOfS(path0, lap0) }) : path0;
  const lap = lap0.ok ? simulateLap(path, bp.train, bp.physics) : lap0;
  const built = { bp, centerline, path, lap };
  cache.set(bp.id, built);
  return built;
}

/** 營運用的運轉表（M08-B 營運效率：縮短出發檢查、加快車站輪胎與鏈條） */
export function coasterLap(bp: CoasterBlueprint, efficiency: number): LapProfile {
  const key = `${bp.id}:${efficiency}`;
  const hit = laps.get(key);
  if (hit) return hit;
  const b = buildCoaster(bp);
  const lap = efficiency === 0 ? b.lap : simulateLap(b.path, bp.train, bp.physics, efficiency);
  laps.set(key, lap);
  return lap;
}

export { profileV };
