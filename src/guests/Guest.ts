import type { TileCoord } from '../map/GridMap';
import type { GuestMood, NeedKey, Thought } from './needsConfig';
import type { GuestTraits } from './guestProfiles';
import type { AgeClass, GroupType } from './groups';

/**
 * 遊客行為狀態（有限狀態機）：
 *  entering → choosing → walking →（遊樂設施）queuing → boarding → riding → exiting-ride → choosing …
 *                               →（其他設施）visiting → choosing … → leaving → （離園移除）
 *  任何移動中的狀態在路徑失效且無替代方案時 → waiting，道路修復後恢復，超時則清除。
 *  queuing／boarding／riding／exiting-ride 由 rides/RideSystem 控制（設施內移動），
 *  service-queue／service（商店、廁所、長椅的排隊與使用）由 services/ServiceSystem 控制，其餘由 GuestManager 控制。
 */
export type GuestState =
  | 'entering'
  | 'choosing'
  | 'walking'
  | 'visiting'
  | 'queuing'
  | 'boarding'
  | 'riding'
  | 'exiting-ride'
  | 'service-queue'
  | 'service'
  | 'leaving'
  | 'waiting'
  /** M09-C：群組成員在道路上等待同伴（其他成員搭乘／購買中、等待領隊決定、重新集合） */
  | 'group-wait';

export const GUEST_STATE_LABELS: Record<GuestState, string> = {
  entering: '進入園區',
  choosing: '選擇目的地',
  walking: '前往設施',
  visiting: '參觀中',
  queuing: '排隊中',
  boarding: '登乘中',
  riding: '搭乘中',
  'exiting-ride': '離開設施',
  'service-queue': '排隊等候',
  service: '使用服務設施',
  leaving: '返回入口離園',
  waiting: '等待道路',
  'group-wait': '等待同伴',
};

/** 設施內的狀態（由 RideSystem 控制） */
export const RIDE_STATES: ReadonlySet<GuestState> = new Set(['queuing', 'boarding', 'riding', 'exiting-ride']);

/** 服務設施內的狀態（由 ServiceSystem 控制） */
export const SERVICE_STATES: ReadonlySet<GuestState> = new Set(['service-queue', 'service']);

/** 服務設施內的階段：排隊 → 走向服務位置 → 使用中 */
export type ServicePhase = 'queue' | 'to-slot' | 'using';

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
  // —— M04：設施營運 ——
  /** 剩餘金錢（入園時隨機 $100–200；只在登乘確認時扣除） */
  money: number;
  /** 已花費的金額（交易一致性檢查用） */
  spent: number;
  /** 已完成搭乘的遊樂設施次數 */
  ridesTaken: number;
  /** 目前所在的遊樂設施（排隊、登乘、搭乘、離開設施中）；null＝在道路上 */
  rideId: number | null;
  /** 排隊線上的位置（沿排隊路線的距離）與已排隊秒數 */
  queueS: number;
  queueTime: number;
  /** 座位（-1＝尚未分配） */
  seat: number;
  /** 已完成付款的設施營運輪次（同一輪只收費一次） */
  ticket: string | null;
  // —— M05：經濟 ——
  /** 價格接受程度：願意支付的最高價格＝參考價格 × tolerance（入園時固定；Infinity＝不檢查價格） */
  tolerance: number;
  /** 入園時支付的門票（之後調整門票不影響） */
  ticketPaid: number;
  /** 加入排隊時鎖定的設施票價（-1＝未排隊）；之後調整價格只影響新加入的遊客 */
  queuePrice: number;
  /** 剛離開的設施：站在設施邊緣、尚未踏上道路時記錄（受困時由此恢復） */
  exitFrom: number | null;
  /** 暫時不選擇的設施（離開隊伍後的冷卻；設施 id → 模擬時間） */
  readonly avoid: Map<number, number>;
  // —— M06：需求、滿意度與服務設施（純資料，可序列化） ——
  /** 基本需求 0–100（越高越好）：飽食度、水分、如廁舒適度、體力 */
  readonly needs: Record<NeedKey, number>;
  /** 滿意度 0–100 */
  satisfaction: number;
  /** 近期想法（舊 → 新，最多 thoughtLimit 筆） */
  readonly thoughts: Thought[];
  /** 心情評估狀態（冷卻、需求偏低計時、景觀累計、各原因扣除量） */
  readonly mood: GuestMood;
  /** 已使用服務設施的次數（購買、如廁、休息） */
  servicesUsed: number;
  /** 目前所在的服務設施（排隊或使用中）；null＝不在服務設施 */
  svcId: number | null;
  svcPhase: ServicePhase | null;
  /** 分配到的服務位置（-1＝尚未分配） */
  svcSlot: number;
  /** 加入排隊時鎖定的售價（-1＝未排隊） */
  svcPrice: number;
  /** 在目前服務階段的秒數（排隊時間或使用時間） */
  svcTime: number;
  /** 在建築內使用中（公共廁所）：畫面不顯示 */
  inside: boolean;
  /** 因滿意度過低提早離園 */
  earlyLeave: boolean;
  /** M09-C：提早離園原因（統計；null＝沒有提早離園） */
  earlyReason: 'mood' | 'nausea' | null;
  // —— M07：垃圾 ——
  /** 攜帶的垃圾（0 或 1 單位；成功購買漢堡或飲料後可能產生） */
  litter: number;
  /** 找不到垃圾桶時，再走幾格道路後留在地上（0＝尚未決定） */
  litterDrop: number;
  // —— M09-B：個性、偏好與暈眩（當日執行期資料，不存檔） ——
  /** 個性與個人特徵：入園前決定，本次入園期間不變 */
  readonly traits: GuestTraits;
  /** 暈眩值 0–100（越高越不舒服） */
  nausea: number;
  /** 本次入園的最高暈眩值（統計） */
  peakNausea: number;
  /** 目前目的地的主要選擇理由（遊客面板顯示；null＝沒有目的地） */
  choiceReason: string | null;
  /** 已因暈眩前往休息（每位遊客只計入統計一次） */
  nauseaRested: boolean;
  /** 嚴重不適但長椅暫時全滿的連續次數 */
  restMisses: number;
  /** 坐上長椅時的暈眩值（休息後的想法用；-1＝不是因暈眩休息） */
  restFrom: number;
  /** 本次服務使用秒數（長椅暈眩休息時延長；-1＝使用設施預設秒數） */
  svcDuration: number;
  // —— M09-C：年齡層與群組（當日執行期資料，不存檔） ——
  /** 年齡層（兒童／青少年／成人）：只影響個性抽樣與可接受刺激度 */
  readonly age: AgeClass;
  /** 入園時的群組類型（單人也記錄，統計用；之後不變） */
  readonly groupType: GroupType;
  /** 所屬群組（null＝單人或已脫離群組，依個人邏輯行動） */
  groupId: number | null;
  /** 在道路上等待同伴的累計秒數（統計） */
  groupWaitTime: number;
}

export const tileIndex = (width: number, x: number, z: number) => z * width + x;
