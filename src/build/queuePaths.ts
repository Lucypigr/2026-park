import type { TileCoord } from '../map/GridMap';
import type { FacilityDef } from './catalog';
import { accessTiles, DIR_VECTORS } from './footprint';

/**
 * M11 專用排隊道路（純資料與純函式，不依賴 Three.js）。
 *
 * 每一格排隊道路都隸屬一座遊樂設施（Placement.link）。路線規則：
 *  - 隊首（第一格）必須位於設施入口外側的相鄰格（原本連接道路的格子）；
 *  - 其餘格子逐格接在目前尾端，形成無分岔、無循環的連續路線（直線、轉彎、蛇形皆可）；
 *  - 尾端必須與公共道路相鄰（遊客由此進入隊伍、中途離開也由此回到道路）；
 *  - 不能與其他設施共用：每一格只隸屬一座設施。
 * 一般遊客與員工的道路網只包含公共道路，排隊道路不是可行走格，因此不會被當成捷徑。
 *
 * 容量＝有效路線格數 × 每格 2 人，再受「設施專用排隊上限」與目前園區模擬容量限制（集中在 QUEUE_RULES）。
 */
export const QUEUE_RULES = {
  /** 每格可容納的遊客數 */
  perTile: 2,
  /** 專用排隊路線的設施排隊上限（每座設施；集中管理） */
  maxQueue: 40,
  /** 隊伍間距下限（格） */
  minSpacing: 0.5,
} as const;

export type QueueRules = typeof QUEUE_RULES;

/** 設施的排隊路線分析結果 */
export interface QueueTrace {
  readonly rideId: number;
  /** 隊首 → 尾端的排隊格（只含連續有效的部分） */
  readonly tiles: TileCoord[];
  /** 隸屬此設施的排隊格總數（含未接上的格子） */
  readonly owned: number;
  /** 尾端相鄰的公共道路格（遊客進出隊伍處）；沒有為 null */
  readonly road: TileCoord | null;
  /** 路線是否可以接收新遊客 */
  readonly ok: boolean;
  /** 不能使用的原因（ok 時為 null） */
  readonly reason: string | null;
}

const key = (x: number, z: number) => `${x},${z}`;

/** 設施入口外側的相鄰格（隊首必須在此） */
export function queueHeadTile(def: FacilityDef, x: number, z: number, rot: 0 | 1 | 2 | 3): TileCoord | null {
  const a = accessTiles(def, x, z, rot).find((t) => t.kind === 'entrance');
  return a ? { ...a.tile } : null;
}

/**
 * 分析一座設施的排隊路線。
 * @param head 設施入口外側的相鄰格
 * @param owned 隸屬此設施的排隊格
 * @param isRoad 公共道路格（可行走）判斷
 */
export function traceQueue(rideId: number, head: TileCoord | null, owned: readonly TileCoord[], isRoad: (x: number, z: number) => boolean): QueueTrace {
  const set = new Set(owned.map((t) => key(t.x, t.z)));
  const fail = (tiles: TileCoord[], reason: string, road: TileCoord | null = null): QueueTrace => ({ rideId, tiles, owned: owned.length, road, ok: false, reason });
  if (!head || !set.has(key(head.x, head.z))) return fail([], '排隊道路沒有連接到設施入口（第一格需位於入口外側）');
  const tiles: TileCoord[] = [head];
  const seen = new Set<string>([key(head.x, head.z)]);
  let cur = head;
  for (;;) {
    const next: TileCoord[] = [];
    let loop = false;
    for (const v of DIR_VECTORS) {
      const nx = cur.x + v.x;
      const nz = cur.z + v.z;
      const k = key(nx, nz);
      if (!set.has(k)) continue;
      const prev = tiles.length >= 2 ? tiles[tiles.length - 2] : null;
      if (prev && prev.x === nx && prev.z === nz) continue;
      if (seen.has(k)) loop = true;
      else next.push({ x: nx, z: nz });
    }
    if (loop) return fail(tiles, '排隊道路不能形成循環');
    if (next.length > 1) return fail(tiles, '排隊道路不能分岔（只能是一條連續路線）');
    if (next.length === 0) break;
    cur = next[0]!;
    tiles.push(cur);
    seen.add(key(cur.x, cur.z));
  }
  if (tiles.length < owned.length) return fail(tiles, `排隊道路不連續（有 ${owned.length - tiles.length} 格沒有接上）`);
  // 尾端相鄰的公共道路（不含前一格排隊道路）
  const tail = tiles[tiles.length - 1]!;
  let road: TileCoord | null = null;
  for (const v of DIR_VECTORS) {
    const nx = tail.x + v.x;
    const nz = tail.z + v.z;
    if (isRoad(nx, nz)) {
      road = { x: nx, z: nz };
      break;
    }
  }
  if (!road) return fail(tiles, '排隊道路尾端沒有連接公共道路');
  return { rideId, tiles, owned: owned.length, road, ok: true, reason: null };
}

/** 排隊容量：路線格數 × 每格人數，受設施專用排隊上限與園區容量限制 */
export function queueCapacity(tiles: number, parkCapacity: number, rules: QueueRules = QUEUE_RULES): { capacity: number; byLength: number; rideMax: number; parkMax: number; limit: 'length' | 'ride' | 'park' } {
  const byLength = tiles * rules.perTile;
  const capacity = Math.max(0, Math.min(byLength, rules.maxQueue, parkCapacity));
  const limit = capacity === byLength ? 'length' : capacity === rules.maxQueue ? 'ride' : 'park';
  return { capacity, byLength, rideMax: rules.maxQueue, parkMax: parkCapacity, limit };
}
