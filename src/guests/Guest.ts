import type { TileCoord } from '../map/GridMap';

/**
 * 遊客行為狀態（有限狀態機）：
 *  entering → choosing → walking → visiting → choosing … → leaving → （離園移除）
 *  任何移動中的狀態在路徑失效且無替代方案時 → waiting，道路修復後恢復，超時則清除。
 * M04 會在 visiting 之前插入排隊／搭乘等狀態。
 */
export type GuestState = 'entering' | 'choosing' | 'walking' | 'visiting' | 'leaving' | 'waiting';

export const GUEST_STATE_LABELS: Record<GuestState, string> = {
  entering: '進入園區',
  choosing: '選擇目的地',
  walking: '前往設施',
  visiting: '參觀中',
  leaving: '返回入口離園',
  waiting: '等待道路',
};

/** 移動路線上的點（地格座標系的浮點位置；地格中心 = x + 0.5）。tile 為該點所在的道路格索引（入口外的閘道點為 -1） */
export interface Waypoint {
  readonly x: number;
  readonly z: number;
  readonly tile: number;
}

/** 等待原因：找不到路徑，或所在道路已被拆除 */
export type WaitReason = 'no-route' | 'stranded';

/**
 * 遊客資料（不含任何 Three.js 物件）。位置以地格座標系的浮點數表示，
 * 世界座標換算由視圖負責：world = map.min + 位置 × tileSize。
 */
export interface Guest {
  readonly id: number;
  /** 目前位置（地格座標系，連續值） */
  x: number;
  z: number;
  /** 上一個模擬步的位置（渲染插值用） */
  prevX: number;
  prevZ: number;
  /** 移動速度（格／秒） */
  readonly speed: number;
  state: GuestState;
  /** 在目前狀態經過的秒數 */
  stateTime: number;
  /** 目標設施（Placement id） */
  targetId: number | null;
  /** 目標設施入口所連接的道路格 */
  targetTile: TileCoord | null;
  /** 參觀時面向設施的方向（N0 E1 S2 W3） */
  faceDir: number;
  /** 尋路結果（含地格的路線點）與目前前往的索引 */
  route: Waypoint[];
  routeIndex: number;
  /** 最後抵達的道路格；nextTile 為正在前往的格（-1 表示停在原地或不在道路格上） */
  tile: number;
  nextTile: number;
  /** 已參觀的設施（Placement id，依順序） */
  readonly visited: number[];
  /** 預計參觀幾個設施後離園 */
  visitGoal: number;
  /** 本次停留／思考秒數 */
  duration: number;
  /** 入園時間（模擬秒數） */
  readonly enteredAt: number;
  /** 等待狀態的累積秒數、原因與等待結束後要做的事 */
  waitTime: number;
  waitReason: WaitReason | null;
  waitPurpose: 'visit' | 'leave';
  /** 進入等待時的道路網版本；版本未改變前不重新尋路（避免無限重複尋路） */
  waitRevision: number;
  /** 離園：進入閘道後的最後一段 */
  exiting: boolean;
  /** 外觀種子（衣服、膚色、髮色），由視圖決定實際配色 */
  readonly look: number;
  /** 走在道路內側的偏移量（0–1，視圖換算為實際距離） */
  readonly lane: number;
  /** 目前是否在移動（動畫用） */
  moving: boolean;
}

export const tileIndex = (width: number, x: number, z: number) => z * width + x;
