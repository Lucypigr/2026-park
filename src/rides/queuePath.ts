import type { TileCoord } from '../map/GridMap';

/**
 * M11 專用排隊道路（純資料與純函式，不依賴 Three.js）。
 *
 * 每座遊樂設施可擁有一條排隊道：由設施入口外側的地格開始、依建造順序向外延伸的連續地格（直線、轉彎、蛇形皆可），
 * 只屬於一座設施（不分岔、不循環、不與其他設施共用）。排隊道的地格是 `queue-path` 建築（$75／格、拆除退 50%），
 * 不是公共道路：一般遊客與員工不能當作捷徑通行。排隊道末端必須與公共道路相鄰（排隊入口）。
 *
 * 遊客在排隊入口加入隊伍後，沿「排隊道（外側）＋設施內排隊線（內側）」這條連續路線依 FIFO 前進；
 * 位置以這條路線上的距離 u 表示（0＝排隊入口，最大＝設施內排隊線前端），不重疊、不插隊、不超過容量。
 * 沒有排隊道的設施維持原本的簡易排隊模式（只使用設施內排隊線，容量＝設施的 queueMax）。
 */
export const QUEUE_PATH_RULES = {
  /** 排隊道的建造項目 id */
  defId: 'queue-path',
  /** 每格造價（拆除退 50%，與其他建築相同） */
  cost: 75,
  /** 每格可容納人數 */
  perTile: 2,
  /** 每條排隊道最多格數 */
  maxTiles: 48,
  /** 每座設施排隊人數上限（排隊設定；另受園區遊客容量限制） */
  maxGuests: 96,
  /** 專用排隊道的耐心（秒）：較長的隊伍使用較長的等待上限；超過即放棄離開 */
  patience: 150,
  /** 排隊道上相鄰兩位遊客的間距（格） */
  spacing: 0.5,
} as const;

/** 排隊道的狀態（介面顯示） */
export type QueueMode = 'simple' | 'path';

/**
 * 專用排隊道的排隊容量：設施內排隊線（queueMax）＋排隊道格數 × 每格 2 人，
 * 再受每座設施上限與園區遊客容量限制。
 */
export function queuePathCapacity(internal: number, tiles: number, parkCapacity: number): number {
  return Math.max(0, Math.min(internal + tiles * QUEUE_PATH_RULES.perTile, QUEUE_PATH_RULES.maxGuests, parkCapacity));
}

const adj = (a: TileCoord, b: TileCoord) => Math.abs(a.x - b.x) + Math.abs(a.z - b.z) === 1;

/**
 * 排隊道的結構檢查（存檔驗證與建造共用）：格數上限、不重複（不循環）、前後相鄰（不分岔：清單本身即唯一順序）。
 * 回傳錯誤原因（null＝結構正確）。是否接上設施入口與公共道路屬於執行期狀態，由 RideSystem 判斷並顯示原因。
 */
export function queueLineIssue(line: readonly TileCoord[]): string | null {
  if (line.length > QUEUE_PATH_RULES.maxTiles) return `排隊道超過 ${QUEUE_PATH_RULES.maxTiles} 格`;
  const seen = new Set<string>();
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    const k = `${c.x},${c.z}`;
    if (seen.has(k)) return '排隊道重複經過同一格（不支援循環）';
    seen.add(k);
    if (i > 0 && !adj(line[i - 1]!, c)) return '排隊道不連續';
  }
  return null;
}

/** 方向向量（N E S W） */
export const QDIRS: readonly TileCoord[] = [
  { x: 0, z: -1 },
  { x: 1, z: 0 },
  { x: 0, z: 1 },
  { x: -1, z: 0 },
];

/** 由 a 指向相鄰格 b 的方向（0–3；不相鄰為 -1） */
export function dirTo(a: TileCoord, b: TileCoord): number {
  return QDIRS.findIndex((v) => a.x + v.x === b.x && a.z + v.z === b.z);
}
