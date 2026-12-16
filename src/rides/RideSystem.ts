import { accessTiles, rotatedSize } from '../build/footprint';
import type { ParkBuildings, Placement, Wallet } from '../build/ParkBuildings';
import type { Guest, Waypoint } from '../guests/Guest';
import type { TileCoord } from '../map/GridMap';
import { QUEUE_RULES, queueCapacity, type QueueTrace } from '../build/queuePaths';
import { clampPrice } from '../economy/economyConfig';
import { willingToPay } from '../economy/pricing';
import {
  DEFAULT_RIDE_RULES,
  DURABILITY_RULES,
  isDispatchSetting,
  isRideDef,
  RIDE_SPECS,
  type DispatchSetting,
  type DurabilityRules,
  type RidePhase,
  type RideRules,
  type RideSpec,
  type RideStatus,
  type ServiceWork,
} from './rideConfig';
import {
  boardTail,
  carouselCenter,
  carouselOmega,
  exitHead,
  FERRIS_STEP,
  ferrisRunAngle,
  layoutFor,
  loadingCabin,
  localToTile,
  pirateSwing,
  polyLength,
  polyPoint,
  polySlice,
  seatCount,
  seatPose,
  type Pt,
  type RideLayout,
  type RideModel,
  type SeatPose,
} from './rideGeometry';
import { isMechModel, mechSeatOrder } from './mechRides';
import { BLUEPRINTS, isCoasterModel, type CoasterBlueprint } from './coaster/blueprints';
import { buildCoaster, coasterLap } from './coaster/coaster';
import { coasterSeatOrder } from './coaster/coasterRides';
import { profileS, type CoasterStats, type LapProfile } from './coaster/physics';
import { trackRatings } from './coaster/trackRatings';
import { validateTrack } from './coaster/validate';
import { rideRatings, type RideRatings } from './rideRatings';
import { DEFAULT_SKIN, effectiveSpec, noUpgrades, SKIN_IDS, trackValue, type RideSkin, type RideUpgrades } from './rideUpgrades';

/** 遊客離開設施的原因 */
export type ReleaseReason = 'done' | 'timeout' | 'full' | 'no-money' | 'closed' | 'disconnected' | 'leave' | 'removed' | 'resume' | 'broken' | 'maintenance' | 'urgent';

/** 設施不接受遊客的原因 */
export type Unavailable = 'closed' | 'disconnected' | 'full' | 'no-money' | 'too-expensive' | 'broken' | 'maintenance';

/** RideSystem 需要的外部功能（由 GuestManager 實作） */
export interface RideHost {
  readonly time: number;
  isWalkable(x: number, z: number): boolean;
  index(x: number, z: number): number;
  /** 設施入口道路是否與園區入口連通 */
  isConnected(p: Placement): boolean;
  /** 遊客已走到設施邊緣、交回道路系統；outTile 為可踏上的道路格索引（-1＝無可用道路，受困等待） */
  released(g: Guest, ride: Ride, reason: ReleaseReason, outTile: number): void;
  /** 登乘付款成功（免費設施 amount 為 0） */
  paid(g: Guest, ride: Ride, amount: number): void;
  /** 開始運轉（已扣除本輪營運成本） */
  runStarted(ride: Ride, riders: number, cost: number): void;
  /** M07-B：完成一輪後耐久度降到門檻以下，進入故障 */
  brokeDown?(ride: Ride): void;
  /** M07-B：保養／維修完成（已扣除費用一次） */
  serviced?(ride: Ride, work: ServiceWork, cost: number, staffId: number): void;
  /** M10：雲霄飛車測試運轉結束（通過或未通過） */
  coasterTested?(ride: Ride, ok: boolean): void;
  /** M11：設施的專用排隊路線分析（沒有排隊道路＝null，使用簡易排隊） */
  queueTrace?(p: Placement): QueueTrace | null;
  /** M11：地格是否為與園區入口連通的公共道路 */
  tileConnected?(x: number, z: number): boolean;
  /** M11：目前園區同時在園上限（排隊容量上限之一） */
  parkCapacity?(): number;
}

/** M07-B：技師對設施的工作（抵達後才建立；只在記憶體中，不存檔） */
export interface RideService {
  readonly staffId: number;
  /** 預定的工作；開始工作時依當下是否故障決定（等待期間最後一輪可能使設施故障） */
  work: ServiceWork;
  /** hold：已暫停新登乘，等待乘客完成並下乘；work：保養／維修中 */
  stage: 'hold' | 'work';
  /** 工作經過秒數、等待秒數 */
  elapsed: number;
  waited: number;
}

type Side = 'entrance' | 'exit';

interface ExitInfo {
  side: Side;
  reason: ReleaseReason;
  delay: number;
  switched: boolean;
}

/** M10：雲霄飛車測試運轉結果（存檔保存；評分＝設計值依實測統計修正） */
export interface CoasterTest {
  readonly ok: boolean;
  readonly stats: CoasterStats | null;
  readonly ratings: RideRatings | null;
  /** 失敗原因（繁體中文；成功為空） */
  readonly issues: readonly string[];
}

/** M10：雲霄飛車執行期資料（藍圖固定；運轉表依營運效率升級；測試狀態移動後重設） */
export interface CoasterRun {
  readonly bp: CoasterBlueprint;
  /** 目前營運使用的運轉表（出發檢查＋一圈） */
  lap: LapProfile;
  /** 是否已通過測試（未通過不接待遊客） */
  tested: boolean;
  /** 最近一次測試結果（未測試為 null） */
  result: CoasterTest | null;
}

/** 單一遊樂設施的營運資料（每座設施獨立） */
export interface Ride {
  readonly id: number;
  readonly placement: Placement;
  readonly model: RideModel;
  /** 原始營運數值（rideConfig） */
  readonly base: RideSpec;
  /** M08-B：實際營運數值＝原始數值套用升級（運轉時間、每輪耐久消耗）；只由 setUpgrades 重算 */
  spec: RideSpec;
  readonly layout: RideLayout;
  /** 玩家設定：開放／停止營運 */
  open: boolean;
  /** M11 玩家設定：出發條件（null＝標準，原有行為） */
  dispatch: DispatchSetting | null;
  /** 玩家設定：目前票價（新加入排隊的遊客適用；已排隊者沿用加入時的價格） */
  price: number;
  /** 入口道路是否連通園區入口 */
  connected: boolean;
  phase: RidePhase;
  /** 排隊佇列（先到先搭乘） */
  readonly queue: Guest[];
  /** 已付款、正走向座位的遊客 */
  readonly boarders: Guest[];
  /** 座位（null＝空位）；整批登乘的設施在付款時即保留座位 */
  readonly seats: (Guest | null)[];
  /** 在設施內走向邊緣的遊客（下乘或退出隊伍） */
  readonly exiting: Set<Guest>;
  /** 本輪下乘、尚未離開平台的遊客 */
  readonly unloading: Set<Guest>;
  /** 目前階段經過秒數 */
  timer: number;
  admitCooldown: number;
  admissionClosed: boolean;
  actionCooldown: number;
  /** 動畫值：旋轉木馬／摩天輪為累積角度，海盜船為擺角；prevAnim 供畫面插值 */
  anim: number;
  prevAnim: number;
  runBase: number;
  indexFrom: number;
  indexTo: number;
  indexT: number;
  /** 營運輪次（同一輪只收費一次） */
  cycle: number;
  /** 累計接待人數、搭乘收入、運轉次數與營運成本（建造以來） */
  served: number;
  revenue: number;
  runs: number;
  cost: number;
  // —— M07-B：耐久度、故障與保養 ——
  /** 耐久度（0–100%）；只在實際完成一輪後扣除 */
  durability: number;
  /** 故障：不接受排隊與登乘；只有維修完成才解除（開關營運不會解除） */
  broken: boolean;
  /** 玩家手動安排保養 */
  maintRequested: boolean;
  /** 技師正在處理（暫停新登乘）；null＝沒有 */
  service: RideService | null;
  /** 累計故障次數、保養次數、維修次數、保養與維修費用（建造以來） */
  breakdowns: number;
  maints: number;
  repairs: number;
  upkeep: number;
  // —— M08-B：升級與外觀（移動設施時保留；拆除時隨設施移除） ——
  /** 三條升級路線的階級（0–2） */
  upgrades: RideUpgrades;
  /** 目前使用的外觀與已擁有的外觀（經典原版預設擁有） */
  skin: RideSkin;
  skins: RideSkin[];
  /** 累計升級支出與外觀購買支出（投資，不計入營業成本） */
  upgradeSpent: number;
  skinSpent: number;
  /** 快取：占地中心、旋轉、排隊路線長度 */
  center: Pt;
  rot: number;
  geoKey: string;
  queueLength: number;
  /** M10：雲霄飛車資料（其他設施為 null） */
  coaster: CoasterRun | null;
  // —— M11：排隊線（地格座標）與專用排隊道路 ——
  /** 專用排隊路線分析（null＝簡易排隊模式：排隊線在設施占地內） */
  qtrace: QueueTrace | null;
  /** 排隊線：遊客進入處 → 隊首（地格座標）；專用排隊時為尾端格 → 隊首格 → 設施入口邊緣 → 設施內排隊線 */
  qpts: Pt[];
  qlen: number;
  qspacing: number;
  /** 排隊線上設施入口邊緣的位置（簡易模式為 0） */
  qedge: number;
  qkey: string;
}

const smooth = (t: number) => t * t * (3 - 2 * t);

/**
 * 遊樂設施營運（不依賴 Three.js，固定步長，由 GuestManager.step 呼叫）。
 *  營運循環：等待遊客 → 登乘（第一位登乘後最多等 5 秒、滿員提前）→ 運轉 → 下乘 → 等待下一批。
 *  排隊為 FIFO；票價在加入排隊時鎖定，付款在登乘確認時進行（確認座位與金錢 → 扣款 → 入帳並記錄），同一輪只收一次。
 *  實際開始運轉時扣除本輪營運成本（經由錢包 charge 記帳）。
 *  設施內的遊客移動（排隊前進、走向座位、下乘離開）也在此處理。
 */
export class RideSystem {
  readonly rules: RideRules;
  readonly durabilityRules: DurabilityRules;
  private readonly host: RideHost;
  private readonly wallet: Wallet;
  private readonly rides = new Map<number, Ride>();
  private readonly exitInfo = new Map<Guest, ExitInfo>();
  private readonly pose: SeatPose = { x: 0, y: 0, z: 0, yaw: 0, roll: 0, straddle: false };
  /** M10：測試運轉檢查軌道是否經過其他建築（最近一次 sync 的建造資料） */
  private buildings: ParkBuildings | null = null;

  constructor(host: RideHost, wallet: Wallet, rules: RideRules = DEFAULT_RIDE_RULES, durability: DurabilityRules = DURABILITY_RULES) {
    this.host = host;
    this.wallet = wallet;
    this.rules = rules;
    this.durabilityRules = durability;
  }

  // —— 查詢 ——

  get all(): IterableIterator<Ride> {
    return this.rides.values();
  }

  get(id: number): Ride | undefined {
    return this.rides.get(id);
  }

  isRide(p: Placement): boolean {
    return isRideDef(p.def.id);
  }

  /** 對外顯示的營運狀態（保養／維修中 → 故障 → 停止營運 → 營運循環階段） */
  status(r: Ride): RideStatus {
    if (r.service && (r.service.stage === 'work' || r.phase === 'idle')) return r.service.work === 'repair' || r.broken ? 'repairing' : 'maintaining';
    if (r.phase !== 'idle') return r.phase;
    if (r.broken) return 'broken';
    if (r.coaster && !r.coaster.tested) return 'untested';
    return r.open ? 'idle' : 'closed';
  }

  /** 是否接受新遊客排隊與登乘：玩家開放、道路連通、沒有故障、沒有技師正在處理 */
  accepting(r: Ride): boolean {
    return r.open && r.connected && !r.broken && !r.service && (!r.coaster || (r.coaster.tested && r.phase !== 'testing'));
  }

  /** 不接受遊客時，讓排隊者離開的原因 */
  private refuseReason(r: Ride): ReleaseReason {
    if (r.broken) return 'broken';
    if (r.service) return 'maintenance';
    return r.open ? 'disconnected' : 'closed';
  }

  riders(r: Ride): number {
    let n = 0;
    for (const g of r.seats) if (g && g.state === 'riding') n++;
    return n;
  }

  /** 本輪已確認登乘（已付款）的人數 */
  admitted(r: Ride): number {
    return r.boarders.length + this.riders(r);
  }

  /** 本輪剩餘秒數：運轉中為營運剩餘時間，登乘中為收集搭乘者的剩餘時間 */
  /**
   * M09-A：設施體驗評分（預製設施依類型取設定值；升級、外觀、移動都不改變）。
   * 未來自訂軌道設施在此提供實際測得的 measured。
   */
  ratings(r: Ride): RideRatings {
    // M10：雲霄飛車通過測試後使用依軌道統計修正的評分（未測試時為設計值）
    const measured = r.coaster?.tested ? (r.coaster.result?.ratings ?? null) : null;
    return rideRatings({ defId: r.placement.def.id, measured }) ?? { excitement: 0, intensity: 0, nausea: 0 };
  }

  /** 本輪運轉秒數（雲霄飛車為物理運轉表的實際秒數） */
  runDuration(r: Ride): number {
    return r.coaster ? r.coaster.lap.duration : r.spec.duration;
  }

  remaining(r: Ride): number | null {
    if (r.phase === 'running' || r.phase === 'testing') return Math.max(0, this.runDuration(r) - r.timer);
    if (r.phase === 'boarding' && !r.admissionClosed) return Math.max(0, this.boardLimit(r) - r.timer);
    return null;
  }

  /** M11：本輪最長等待秒數（標準＝boardWindow；自訂＝最長等待） */
  boardLimit(r: Ride): number {
    return r.dispatch ? r.dispatch.maxWait : this.rules.boardWindow;
  }

  /** M11：設定出發條件（null＝標準）；不影響已付款的乘客 */
  setDispatch(id: number, d: DispatchSetting | null): boolean {
    const r = this.rides.get(id);
    if (!r || (d !== null && !isDispatchSetting(d))) return false;
    r.dispatch = d ? { minLoad: d.minLoad, maxWait: d.maxWait } : null;
    return true;
  }

  /** M11：登乘階段是否應停止收客（滿座、等待上限，或達到最低載客率且沒有可立即登乘的遊客） */
  private closeAdmission(r: Ride, accepting: boolean): boolean {
    const n = this.admitted(r);
    if (!accepting || n >= r.spec.capacity) return true;
    if (r.timer >= this.boardLimit(r)) return true;
    const d = r.dispatch;
    if (!d) return false;
    if (n < Math.ceil(d.minLoad * r.spec.capacity)) return false;
    const next = r.queue[0];
    return !next || next.routeIndex < next.route.length;
  }

  /** 設施內的遊客數（排隊、登乘、搭乘、下乘中）；大於 0 時禁止移動與拆除 */
  occupancy(id: number): number {
    const r = this.rides.get(id);
    if (!r) return 0;
    const set = new Set<Guest>([...r.queue, ...r.boarders, ...r.exiting]);
    for (const g of r.seats) if (g) set.add(g);
    return set.size;
  }

  /** 遊客是否可以選擇此設施；可以時回傳 null */
  unavailable(id: number, g: Guest): Unavailable | null {
    const r = this.rides.get(id);
    if (!r) return 'closed';
    if (r.broken) return 'broken';
    if (r.service) return 'maintenance';
    if (!r.open) return 'closed';
    if (r.coaster && (!r.coaster.tested || r.phase === 'testing')) return 'closed';
    if (!r.connected) return 'disconnected';
    // M11：專用排隊路線失效時停止接收新遊客（不會自動切回簡易排隊）
    if (r.qtrace && !r.qtrace.ok) return 'disconnected';
    if (r.queue.length >= this.queueCap(r)) return 'full';
    if (g.money < r.price) return 'no-money';
    if (!willingToPay(r.price, r.spec.price, g.tolerance)) return 'too-expensive';
    return null;
  }

  // —— 資料同步 ——

  /** 讀檔／新遊戲：移除所有設施紀錄（遊客已由 GuestManager 清除） */
  clear(): void {
    this.rides.clear();
    this.exitInfo.clear();
  }

  /** 建造資料變更：新增／移除設施紀錄、更新位置，並重新判斷道路連通 */
  sync(buildings: ParkBuildings): void {
    this.buildings = buildings;
    const seen = new Set<number>();
    for (const p of buildings.all) {
      if (!isRideDef(p.def.id)) continue;
      seen.add(p.id);
      let r = this.rides.get(p.id);
      if (!r) {
        r = this.create(p);
        this.rides.set(p.id, r);
      }
      this.updateGeometry(r);
    }
    for (const [id, r] of this.rides) {
      if (seen.has(id)) continue;
      // 有遊客時禁止拆除；若仍發生（防呆），讓遊客停在原地等待道路系統處理
      for (const g of [...r.queue, ...r.boarders, ...r.exiting, ...r.seats]) if (g) this.drop(r, g, 'removed', -1);
      this.rides.delete(id);
    }
    this.refreshConnectivity();
  }

  /** 道路網變更後：更新連通狀態；失去連通的設施讓尚未登乘的遊客退出隊伍 */
  refreshConnectivity(): void {
    for (const r of this.rides.values()) {
      this.updateQueue(r);
      r.connected = r.qtrace ? this.exitConnected(r) : this.host.isConnected(r.placement);
      if (!this.accepting(r)) this.kickQueue(r, this.refuseReason(r));
    }
  }

  // —— M11 排隊線 ——

  /** 專用排隊時：出口外側是否為連通的公共道路（乘客下乘後由此離開） */
  private exitConnected(r: Ride): boolean {
    const p = r.placement;
    const a = accessTiles(p.def, p.x, p.z, p.rot).find((t) => t.kind === 'exit');
    if (!a) return false;
    return this.host.tileConnected ? this.host.tileConnected(a.tile.x, a.tile.z) : this.host.isWalkable(a.tile.x, a.tile.z);
  }

  /** 重新計算排隊線（建造／道路變更後）；隊首端不變時，已排隊者的位置隨尾端延伸平移 */
  private updateQueue(r: Ride): void {
    const tr = this.host.queueTrace?.(r.placement) ?? null;
    r.qtrace = tr;
    const internal = r.layout.queue.map((p) => this.tile(r, p));
    let pts: Pt[];
    let edge = 0;
    let spacing = r.layout.spacing;
    if (!tr) pts = internal;
    else {
      const ext = [...tr.tiles].reverse().map((t) => ({ x: t.x + 0.5, z: t.z + 0.5 }));
      pts = [...ext, ...internal];
      edge = ext.length ? polyLength([...ext, internal[0]!]) : 0;
      spacing = Math.max(QUEUE_RULES.minSpacing, polyLength(pts) / Math.max(1, tr.tiles.length * QUEUE_RULES.perTile));
    }
    const key = pts.map((p) => `${p.x.toFixed(3)},${p.z.toFixed(3)}`).join(';');
    if (key === r.qkey) return;
    const oldLen = r.qlen;
    const newLen = polyLength(pts);
    // 隊首端（設施內）不變、只改變尾端時：維持已排隊遊客的實際位置
    if (r.qkey && r.queue.length) {
      const delta = newLen - oldLen;
      for (const g of r.queue) {
        if (g.routeIndex < g.route.length) {
          g.route = [{ x: pts[0]!.x, z: pts[0]!.z, tile: -1 }];
          g.routeIndex = 0;
        } else g.queueS = Math.min(newLen, Math.max(0, g.queueS + delta));
      }
    }
    r.qkey = key;
    r.qpts = pts;
    r.qlen = newLen;
    r.qedge = edge;
    r.qspacing = spacing;
  }

  /** 排隊容量（簡易：設施排隊上限；專用：路線格數 × 2，受專用排隊上限與園區容量限制） */
  queueCap(r: Ride): number {
    if (!r.qtrace) return r.spec.queueMax;
    return queueCapacity(r.qtrace.tiles.length, this.host.parkCapacity?.() ?? Infinity).capacity;
  }

  /** 專用排隊：遊客前往的道路格（排隊道路尾端相鄰的公共道路；路線無效為 null） */
  queueEntry(id: number): { tile: TileCoord; dir: number } | null {
    const r = this.rides.get(id);
    const tr = r?.qtrace;
    if (!tr || !tr.ok || !tr.road) return null;
    const tail = tr.tiles[tr.tiles.length - 1]!;
    // dir：由排隊道路朝外（指向道路）的方向；遊客面向 (dir + 2) % 4
    const dx = tr.road.x - tail.x;
    const dz = tr.road.z - tail.z;
    const dir = dz < 0 ? 0 : dx > 0 ? 1 : dz > 0 ? 2 : 3;
    return { tile: tr.road, dir };
  }

  /**
   * M11：拆除此排隊格會影響的遊客數（站在此格或其尾端一側、正在前往隊尾，或離開路線經過此格者）。
   * 不在有效路線上的排隊格（未接上的部分）沒有遊客使用，回傳 0。
   */
  queueTileBusy(id: number, x: number, z: number): number {
    const r = this.rides.get(id);
    const tr = r?.qtrace;
    if (!r || !tr) return 0;
    const i = tr.tiles.findIndex((t) => t.x === x && t.z === z);
    if (i < 0) return 0;
    const k = tr.tiles.length - 1 - i;
    const sTile = polyLength(r.qpts.slice(0, k + 1));
    const tailSide = new Set(tr.tiles.slice(i).map((t) => `${t.x},${t.z}`));
    const on = (px: number, pz: number) => tailSide.has(`${Math.floor(px)},${Math.floor(pz)}`);
    let n = 0;
    for (const g of r.queue) {
      if (g.routeIndex < g.route.length || g.queueS <= sTile + 0.5 || on(g.x, g.z)) n++;
    }
    for (const g of r.exiting) {
      if (on(g.x, g.z) || g.route.slice(g.routeIndex).some((w) => on(w.x, w.z))) n++;
    }
    return n;
  }

  /** 專用排隊道路尾端與公共道路交界、略偏道路一側的位置（沒有尾端道路為 null） */
  private queueMouth(r: Ride): Pt | null {
    const tr = r.qtrace;
    if (!tr?.road || !tr.tiles.length) return null;
    const tail = tr.tiles[tr.tiles.length - 1]!;
    return { x: tail.x + 0.5 + (tr.road.x - tail.x) * 0.51, z: tail.z + 0.5 + (tr.road.z - tail.z) * 0.51 };
  }

  /** 是否使用專用排隊道路 */
  hasQueuePath(id: number): boolean {
    return !!this.rides.get(id)?.qtrace;
  }

  private create(p: Placement): Ride {
    const model = p.def.id as RideModel;
    const layout = layoutFor(model)!;
    const coaster: CoasterRun | null = isCoasterModel(model) ? { bp: BLUEPRINTS[model], lap: coasterLap(BLUEPRINTS[model], 0), tested: false, result: null } : null;
    return {
      id: p.id,
      placement: p,
      model,
      base: RIDE_SPECS[p.def.id],
      spec: coaster ? { ...RIDE_SPECS[p.def.id], duration: Math.round(coaster.lap.duration * 10) / 10 } : RIDE_SPECS[p.def.id],
      layout,
      open: true,
      price: RIDE_SPECS[p.def.id].price,
      connected: false,
      phase: 'idle',
      queue: [],
      boarders: [],
      seats: new Array(seatCount(model)).fill(null),
      exiting: new Set(),
      unloading: new Set(),
      timer: 0,
      admitCooldown: 0,
      admissionClosed: false,
      actionCooldown: 0,
      anim: 0,
      prevAnim: 0,
      runBase: 0,
      indexFrom: 0,
      indexTo: 0,
      indexT: -1,
      cycle: 0,
      served: 0,
      revenue: 0,
      runs: 0,
      cost: 0,
      durability: this.durabilityRules.max,
      broken: false,
      maintRequested: false,
      service: null,
      breakdowns: 0,
      maints: 0,
      repairs: 0,
      upkeep: 0,
      upgrades: noUpgrades(),
      skin: DEFAULT_SKIN,
      skins: [DEFAULT_SKIN],
      upgradeSpent: 0,
      skinSpent: 0,
      center: { x: 0, z: 0 },
      rot: 0,
      geoKey: '',
      queueLength: polyLength(layout.queue),
      coaster,
      dispatch: null,
      qtrace: null,
      qpts: [],
      qlen: 0,
      qspacing: layout.spacing,
      qedge: 0,
      qkey: '',
    };
  }

  private updateGeometry(r: Ride): void {
    const p = r.placement;
    const key = `${p.x},${p.z},${p.rot}`;
    if (key === r.geoKey) return;
    // M10：雲霄飛車移動後需要重新測試（新位置的道路連接與占地重新檢查）
    if (r.geoKey && r.coaster) {
      r.coaster.tested = false;
      r.coaster.result = null;
    }
    r.geoKey = key;
    const s = rotatedSize(p.def, p.rot);
    r.center = { x: p.x + s.w / 2, z: p.z + s.d / 2 };
    r.rot = p.rot;
  }

  // —— 控制 ——

  /** 開放／停止營運。停止後不再接受新遊客，已登乘者完成本輪後下乘 */
  setOpen(id: number, open: boolean): boolean {
    const r = this.rides.get(id);
    if (!r) return false;
    r.open = open;
    if (!open) this.kickQueue(r, 'closed');
    return true;
  }

  /** 設定票價（$0–100 整數）；只影響之後加入排隊的遊客 */
  setPrice(id: number, price: number): number | null {
    const r = this.rides.get(id);
    if (!r) return null;
    r.price = clampPrice(price);
    return r.price;
  }

  /** 遊客抵達設施入口：加入排隊（FIFO）。不符合條件時回傳原因 */
  join(id: number, g: Guest): Unavailable | null {
    const why = this.unavailable(id, g);
    if (why) return why;
    const r = this.rides.get(id)!;
    if (g.rideId !== null || r.queue.includes(g)) return 'full';
    r.queue.push(g);
    // 鎖定加入時的票價
    g.queuePrice = r.price;
    g.rideId = r.id;
    g.state = 'queuing';
    g.stateTime = 0;
    g.queueS = 0;
    g.queueTime = 0;
    g.seat = -1;
    g.tile = -1;
    g.nextTile = -1;
    g.exitFrom = null;
    // 先從入口道路格走到排隊線起點（設施入口邊緣或專用排隊道路尾端），再沿排隊線前進
    g.route = [{ x: r.qpts[0]!.x, z: r.qpts[0]!.z, tile: -1 }];
    g.routeIndex = 0;
    return null;
  }

  /** 讓排隊中的遊客離開隊伍（例如關閉遊客測試模式） */
  dequeue(g: Guest, reason: ReleaseReason): void {
    const r = g.rideId !== null ? this.rides.get(g.rideId) : undefined;
    if (r && g.state === 'queuing') this.kick(r, g, reason);
  }

  /** 移除遊客的所有設施紀錄（遊客被清除時） */
  forget(g: Guest): void {
    const id = g.rideId ?? g.exitFrom;
    const r = id !== null ? this.rides.get(id) : undefined;
    if (r) {
      remove(r.queue, g);
      remove(r.boarders, g);
      for (let i = 0; i < r.seats.length; i++) if (r.seats[i] === g) r.seats[i] = null;
      r.exiting.delete(g);
      r.unloading.delete(g);
    }
    this.exitInfo.delete(g);
    g.rideId = null;
  }

  /**
   * 站在設施邊緣受困的遊客（道路變更後）：同側道路恢復時回傳該道路格；
   * 只有另一側（入口／出口）可通行時，沿占地內側走道走過去並回傳 -2；都不通時回傳 -1。
   */
  resume(g: Guest): number {
    const r = g.exitFrom !== null ? this.rides.get(g.exitFrom) : undefined;
    if (!r) return -1;
    const ent = r.qpts[0] ?? this.tile(r, r.layout.queue[0]);
    const exitEdge = this.tile(r, r.layout.exit[r.layout.exit.length - 1]);
    const de = Math.hypot(g.x - ent.x, g.z - ent.z);
    const dx = Math.hypot(g.x - exitEdge.x, g.z - exitEdge.z);
    const side: Side = de <= dx ? 'entrance' : 'exit';
    const near = this.sideTile(r, side);
    if (near >= 0) return near;
    const other: Side = side === 'entrance' ? 'exit' : 'entrance';
    if (this.sideTile(r, other) < 0) return -1;
    g.rideId = r.id;
    g.state = 'exiting-ride';
    g.stateTime = 0;
    g.route = this.walkway(r, side, other);
    g.routeIndex = 0;
    r.exiting.add(g);
    this.exitInfo.set(g, { side: other, reason: 'resume', delay: 0, switched: true });
    return -2;
  }

  // —— M10：雲霄飛車測試運轉 ——

  /**
   * 開始測試運轉（空車跑一圈，不收費、不接待遊客、不扣營運成本）。
   * 先檢查軌道（封閉、車站、取樣、範圍、淨空、與其他建築重疊）與車站道路連接；失敗時保存原因並回傳。
   */
  startTest(id: number): { ok: boolean; reason?: string; issues?: string[] } {
    const r = this.rides.get(id);
    const c = r?.coaster;
    if (!r || !c) return { ok: false, reason: '不是雲霄飛車' };
    if (r.phase === 'testing') return { ok: false, reason: '測試運轉進行中' };
    if (r.phase !== 'idle' || this.occupancy(id) > 0) return { ok: false, reason: '設施內仍有遊客，請先停止營運並等待乘客離開' };
    if (r.broken) return { ok: false, reason: '設施故障中，需要維修技師修復' };
    if (r.service) return { ok: false, reason: '維修技師作業中' };
    const p = r.placement;
    const b = this.buildings;
    const occupied = b
      ? (x: number, z: number) => {
          const t = localToTile(r.center, r.rot, { x, z });
          return b.occupantAt(Math.floor(t.x), Math.floor(t.z))?.id === p.id;
        }
      : undefined;
    const v = validateTrack(buildCoaster(c.bp), occupied);
    const issues = v.issues.map((i) => i.message);
    if (!r.connected) issues.push('車站入口尚未連接道路（測試需要能進出車站）');
    if (issues.length) {
      c.tested = false;
      c.result = { ok: false, stats: null, ratings: null, issues };
      this.host.coasterTested?.(r, false);
      return { ok: false, reason: issues[0], issues };
    }
    this.kickQueue(r, 'closed');
    r.phase = 'testing';
    r.timer = 0;
    r.anim = r.prevAnim = 0;
    return { ok: true };
  }

  /** 測試完成：保存軌道統計與修正後評分，通過後才接待遊客 */
  private finishTest(r: Ride): void {
    const c = r.coaster!;
    const b = buildCoaster(c.bp);
    const lap = b.lap;
    if (!lap.ok || !lap.stats) {
      c.tested = false;
      c.result = { ok: false, stats: null, ratings: null, issues: [lap.reason || '列車無法完成一圈'] };
    } else {
      const design = RIDE_SPECS[r.placement.def.id].ratings;
      c.tested = true;
      c.result = { ok: true, stats: lap.stats, ratings: trackRatings(design, lap.stats), issues: [] };
    }
    r.phase = 'idle';
    r.timer = 0;
    r.anim = r.prevAnim = 0;
    this.host.coasterTested?.(r, c.tested);
  }

  /** 讀檔：還原測試狀態（評分由藍圖重新計算，不信任存檔中的統計） */
  restoreCoaster(id: number, s: { tested: boolean }): void {
    const r = this.rides.get(id);
    const c = r?.coaster;
    if (!r || !c) return;
    c.tested = false;
    c.result = null;
    if (!s.tested) return;
    const lap = buildCoaster(c.bp).lap;
    if (!lap.ok || !lap.stats) return;
    c.tested = true;
    c.result = { ok: true, stats: lap.stats, ratings: trackRatings(RIDE_SPECS[r.placement.def.id].ratings, lap.stats), issues: [] };
  }

  // —— M07-B：耐久度、故障與保養 ——

  /** 完成一輪：扣除耐久度（不低於 0），降到故障門檻以下時進入故障 */
  private wear(r: Ride): void {
    const d = this.durabilityRules;
    r.durability = Math.max(0, Math.min(d.max, Math.round((r.durability - r.spec.wear) * 1000) / 1000));
    if (!r.broken && r.durability <= d.brokenAt) {
      r.broken = true;
      r.breakdowns++;
      // 未付款的排隊遊客在下一步離開隊伍（已付款者完成本輪）
      this.host.brokeDown?.(r);
    }
  }

  /** 技師工作優先序：1 故障、2 玩家安排保養、3 耐久度 ≤ 建議保養門檻；不需要時 null */
  servicePriority(r: Ride): 1 | 2 | 3 | null {
    if (r.broken) return 1;
    if (r.maintRequested) return 2;
    if (r.durability <= this.durabilityRules.recommendAt) return 3;
    return null;
  }

  /** 預估費用（故障為維修費，否則為保養費） */
  serviceCost(r: Ride): number {
    return r.broken ? r.spec.repairCost : r.spec.maintCost;
  }

  /** 工作進度（0–1；沒有工作時 null） */
  serviceProgress(r: Ride): number | null {
    const s = r.service;
    if (!s || s.stage !== 'work') return null;
    const need = s.work === 'repair' ? this.durabilityRules.repairTime : this.durabilityRules.maintTime;
    return Math.min(1, s.elapsed / need);
  }

  /** 玩家安排／取消保養；故障設施與耐久度已滿的設施不需要安排 */
  requestMaintenance(id: number, on: boolean): { ok: boolean; reason?: string } {
    const r = this.rides.get(id);
    if (!r) return { ok: false, reason: '找不到設施' };
    if (on && r.broken) return { ok: false, reason: '設施已故障，維修技師會優先前往維修' };
    if (on && r.durability >= this.durabilityRules.max) return { ok: false, reason: '耐久度已滿，不需要保養' };
    r.maintRequested = on;
    return { ok: true };
  }

  /** 技師抵達：暫停新登乘，未付款的排隊者離開；已付款的乘客完成本輪後才開始工作 */
  beginService(id: number, staffId: number): boolean {
    const r = this.rides.get(id);
    if (!r || this.servicePriority(r) === null) return false;
    if (r.service) return r.service.staffId === staffId;
    r.service = { staffId, work: r.broken ? 'repair' : 'maint', stage: 'hold', elapsed: 0, waited: 0 };
    this.kickQueue(r, 'maintenance');
    return true;
  }

  /** 設施內是否已沒有任何遊客且停止運轉（可以開始工作） */
  private clearForWork(r: Ride): boolean {
    if (r.phase !== 'idle' || r.queue.length || r.boarders.length || r.exiting.size || r.unloading.size) return false;
    for (const g of r.seats) if (g) return false;
    return true;
  }

  /**
   * 技師每步呼叫：等待乘客 → 工作（保養 8 秒／維修 15 秒，依開始工作時是否故障）→ 完成時扣費一次、耐久度恢復 100、解除故障。
   * 回傳 waiting／working／done／timeout（等待過久：放棄並恢復營運）／lost（工作已不存在）。
   */
  tickService(id: number, staffId: number, dt: number): 'waiting' | 'working' | 'done' | 'timeout' | 'lost' {
    const r = this.rides.get(id);
    const s = r?.service;
    if (!r || !s || s.staffId !== staffId) return 'lost';
    const d = this.durabilityRules;
    if (s.stage === 'hold') {
      if (!this.clearForWork(r)) {
        s.waited += dt;
        if (s.waited >= d.holdTimeout) {
          r.service = null;
          return 'timeout';
        }
        return 'waiting';
      }
      s.stage = 'work';
      s.work = r.broken ? 'repair' : 'maint';
      s.elapsed = 0;
    }
    s.elapsed += dt;
    const need = s.work === 'repair' ? d.repairTime : d.maintTime;
    if (s.elapsed < need - 1e-9) return 'working';
    // 完成：同一工作只扣一次費用
    const cost = s.work === 'repair' ? r.spec.repairCost : r.spec.maintCost;
    const work = s.work;
    r.service = null;
    this.wallet.charge(cost, { kind: work === 'repair' ? 'ride-repair' : 'ride-maint', facilityId: r.id });
    r.durability = d.max;
    r.broken = false;
    r.maintRequested = false;
    if (work === 'repair') r.repairs++;
    else r.maints++;
    r.upkeep += cost;
    this.host.serviced?.(r, work, cost, s.staffId);
    return 'done';
  }

  /** 取消技師工作（員工離開、閉園、道路中斷）：不扣費，恢復依原營運條件接待 */
  endService(id: number, staffId: number): void {
    const r = this.rides.get(id);
    if (r?.service && r.service.staffId === staffId) r.service = null;
  }

  /** 讀檔：還原耐久度資料（已驗證） */
  restoreCondition(id: number, c: { durability: number; broken: boolean; maintRequested: boolean; breakdowns: number; maints: number; repairs: number; upkeep: number }): void {
    const r = this.rides.get(id);
    if (!r) return;
    r.durability = c.durability;
    r.broken = c.broken;
    r.maintRequested = c.maintRequested;
    r.breakdowns = c.breakdowns;
    r.maints = c.maints;
    r.repairs = c.repairs;
    r.upkeep = c.upkeep;
    r.service = null;
  }

  // —— M08-B：升級與外觀（檢查與扣款由 ParkOps 處理；此處只套用資料） ——

  /** 設定升級階級並重算實際營運數值（第二階為總效果，不與第一階相加） */
  setUpgrades(id: number, u: Readonly<RideUpgrades>): boolean {
    const r = this.rides.get(id);
    if (!r) return false;
    r.upgrades = { speed: u.speed, structure: u.structure, comfort: u.comfort };
    r.spec = effectiveSpec(r.base, r.upgrades);
    if (r.coaster) {
      // M10：營運效率縮短出發檢查、加快車站輪胎與鏈條；運轉時間以新的物理運轉表為準
      r.coaster.lap = coasterLap(r.coaster.bp, trackValue('speed', r.upgrades.speed));
      r.spec = { ...r.spec, duration: Math.round(r.coaster.lap.duration * 10) / 10 };
    }
    return true;
  }

  /** 設定已擁有的外觀與目前外觀（目前外觀必須已擁有；經典原版一定擁有） */
  setSkins(id: number, skin: RideSkin, owned: readonly RideSkin[]): boolean {
    const r = this.rides.get(id);
    if (!r) return false;
    const set = new Set<RideSkin>([DEFAULT_SKIN, ...owned]);
    if (!set.has(skin)) return false;
    r.skins = SKIN_IDS.filter((k) => set.has(k));
    r.skin = skin;
    return true;
  }

  /** 讀檔：還原升級、外觀與投資統計（已驗證） */
  restoreUpgrades(id: number, c: { upgrades: RideUpgrades; skin: RideSkin; skins: readonly RideSkin[]; upgradeSpent: number; skinSpent: number }): void {
    const r = this.rides.get(id);
    if (!r) return;
    this.setUpgrades(id, c.upgrades);
    this.setSkins(id, c.skin, c.skins);
    r.upgradeSpent = c.upgradeSpent;
    r.skinSpent = c.skinSpent;
  }

  // —— 模擬 ——

  step(dt: number): void {
    for (const r of this.rides.values()) {
      r.prevAnim = r.anim;
      this.updateRide(r, dt);
    }
    for (const r of this.rides.values()) this.moveGuests(r, dt);
  }

  private updateRide(r: Ride, dt: number): void {
    const accepting = this.accepting(r);
    if (!accepting && r.queue.length) this.kickQueue(r, this.refuseReason(r));
    switch (r.phase) {
      case 'idle':
        // 沒有遊客時不運轉；第一位成功登乘（付款）後開始收集搭乘者
        if (accepting && r.queue.length) {
          r.cycle++;
          if (this.admit(r)) {
            r.phase = 'boarding';
            r.timer = 0;
            r.admitCooldown = this.rules.admitInterval;
            r.admissionClosed = false;
          }
        }
        break;
      case 'boarding': {
        r.timer += dt;
        r.admitCooldown -= dt;
        if (!r.admissionClosed) {
          if (this.closeAdmission(r, accepting)) r.admissionClosed = true;
          else if (r.admitCooldown <= 0 && r.queue.length && this.admit(r)) r.admitCooldown = this.rules.admitInterval;
        }
        if (r.layout.load === 'index') this.indexBoard(r, dt);
        if (r.admissionClosed && r.boarders.length === 0 && r.indexT < 0) {
          const riders = this.riders(r);
          if (riders > 0) {
            r.phase = 'running';
            r.timer = 0;
            // M10 機械式設施：動畫值為本輪進度 u（0 與 1 為相同的停止姿勢）
            if (isMechModel(r.model) || r.coaster) r.anim = r.prevAnim = 0;
            r.runBase = r.anim;
            // 實際開始運轉：扣除本輪營運成本一次（與人數無關）
            this.wallet.charge(r.spec.runCost, { kind: 'ride-cost', facilityId: r.id });
            r.runs++;
            r.cost += r.spec.runCost;
            this.host.runStarted(r, riders, r.spec.runCost);
          } else r.phase = 'idle';
        }
        break;
      }
      case 'testing': {
        // M10：空車測試運轉（不收費、不扣營運成本、不磨損）
        const lap = buildCoaster(r.coaster!.bp).lap;
        r.timer += dt;
        r.anim = profileS(lap, Math.min(r.timer, lap.duration));
        if (r.timer >= lap.duration) this.finishTest(r);
        break;
      }
      case 'running': {
        r.timer += dt;
        const d = this.runDuration(r);
        const t = Math.min(r.timer, d);
        if (r.coaster) r.anim = profileS(r.coaster.lap, t);
        else if (isMechModel(r.model)) r.anim = t / d;
        else if (r.model === 'carousel') r.anim += carouselOmega(t, d) * dt;
        else if (r.model === 'ferris-wheel') r.anim = r.runBase + ferrisRunAngle(t / d);
        else r.anim = pirateSwing(t, d);
        if (r.timer >= d) {
          // M07-B：實際完成一輪 → 扣除耐久度一次；降到門檻以下即故障（本輪乘客照常下乘）
          this.wear(r);
          if (r.model === 'ferris-wheel') r.anim = r.runBase + Math.PI * 2;
          else if (r.model === 'pirate-ship') r.anim = 0;
          else if (r.coaster) r.anim = profileS(r.coaster.lap, d);
          else if (isMechModel(r.model)) r.anim = 1;
          r.phase = 'unloading';
          r.timer = 0;
          r.actionCooldown = 0;
          if (r.layout.load === 'group') {
            let k = 0;
            for (let i = 0; i < r.seats.length; i++) if (r.seats[i]) this.releaseSeat(r, i, k++ * this.rules.unloadStagger);
          }
        }
        break;
      }
      case 'unloading':
        r.timer += dt;
        if (r.layout.load === 'index') this.indexUnload(r, dt);
        if (this.riders(r) === 0 && r.unloading.size === 0 && r.indexT < 0 && r.timer >= this.rules.unloadMin) r.phase = 'idle';
        break;
    }
  }

  /**
   * 登乘確認（交易）：確認座位仍有效 → 確認金錢足夠 → 扣除遊客金錢 → 增加園區資金 → 記錄設施收入與接待人數。
   * 任一條件不符都不收費；同一位遊客同一輪只收一次。
   */
  private admit(r: Ride): boolean {
    const g = r.queue[0];
    if (!g || g.state !== 'queuing' || g.rideId !== r.id) return false;
    if (this.admitted(r) >= r.spec.capacity) return false;
    let seat = -1;
    if (r.layout.load === 'group') {
      seat = this.freeSeat(r);
      if (seat < 0) return false;
    }
    // 排隊時鎖定的價格
    const price = g.queuePrice >= 0 ? g.queuePrice : r.price;
    const ticket = `${r.id}:${r.cycle}`;
    if (g.ticket === ticket) return false;
    if (!Number.isFinite(g.money) || g.money < price) {
      this.kick(r, g, 'no-money');
      return false;
    }
    g.money -= price;
    g.spent += price;
    this.wallet.credit(price, { kind: 'ride-fare', guestId: g.id, facilityId: r.id });
    r.revenue += price;
    r.served++;
    g.ticket = ticket;
    g.queuePrice = -1;
    r.queue.shift();
    r.boarders.push(g);
    if (seat >= 0) {
      r.seats[seat] = g;
      g.seat = seat;
    }
    // 走完剩下的排隊線 → 登乘點 →（旋轉木馬）座位
    const tpts: Pt[] = [];
    const approaching = g.routeIndex < g.route.length;
    if (approaching) tpts.push(r.qpts[0]!);
    tpts.push(...polySlice(r.qpts, approaching ? 0 : g.queueS, r.qlen));
    const local: Pt[] = [...r.layout.board];
    if (seat >= 0) local.push(...boardTail(r.model, seat, r.anim));
    g.route = [...tpts.map((p) => ({ x: p.x, z: p.z, tile: -1 })), ...local.map((p) => this.wp(r, p))];
    g.routeIndex = 0;
    g.state = 'boarding';
    g.stateTime = 0;
    this.host.paid(g, r, price);
    return true;
  }

  private freeSeat(r: Ride): number {
    if (r.coaster) {
      for (const i of coasterSeatOrder(r.coaster.bp.model)) if (!r.seats[i]) return i;
      return -1;
    }
    if (isMechModel(r.model)) {
      for (const i of mechSeatOrder(r.model)) if (!r.seats[i]) return i;
      return -1;
    }
    if (r.model !== 'carousel') return r.seats.indexOf(null);
    // 旋轉木馬：選最靠近登乘點的空木馬
    const c = carouselCenter();
    const b = r.layout.board[r.layout.board.length - 1];
    const ab = Math.atan2(b.z - c.z, b.x - c.x);
    let best = -1;
    let bestD = Infinity;
    for (let i = 0; i < r.seats.length; i++) {
      if (r.seats[i]) continue;
      const p = seatPose('carousel', i, r.anim, this.pose);
      let d = Math.atan2(p.z - c.z, p.x - c.x) - ab;
      d = Math.abs(Math.atan2(Math.sin(d), Math.cos(d)));
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    return best;
  }

  /** 摩天輪登乘：到達登乘平台的遊客依序坐進最下方的車廂；車廂有人時先轉一格 */
  private indexBoard(r: Ride, dt: number): void {
    if (this.tickIndex(r, dt)) return;
    const g = r.boarders.find((b) => b.routeIndex >= b.route.length);
    if (!g) return;
    const c = loadingCabin(r.anim);
    if (r.seats[c]) {
      this.startIndex(r, 1);
      return;
    }
    r.seats[c] = g;
    g.seat = c;
    remove(r.boarders, g);
    this.seatGuest(g);
  }

  /** 摩天輪下乘：最下方車廂的乘客下車後倒轉一格，直到所有乘客下車 */
  private indexUnload(r: Ride, dt: number): void {
    if (this.tickIndex(r, dt)) return;
    r.actionCooldown -= dt;
    if (r.actionCooldown > 0) return;
    const c = loadingCabin(r.anim);
    if (r.seats[c]) {
      this.releaseSeat(r, c, 0);
      r.actionCooldown = this.rules.indexStep;
    } else if (this.riders(r) > 0) this.startIndex(r, -1);
  }

  private startIndex(r: Ride, dir: number): void {
    r.indexFrom = r.anim;
    r.indexTo = r.anim + dir * FERRIS_STEP;
    r.indexT = 0;
  }

  /** 推進摩天輪轉格動畫；轉動中回傳 true */
  private tickIndex(r: Ride, dt: number): boolean {
    if (r.indexT < 0) return false;
    r.indexT += dt;
    const t = Math.min(1, r.indexT / this.rules.indexStep);
    r.anim = r.indexFrom + (r.indexTo - r.indexFrom) * smooth(t);
    if (t >= 1) {
      r.anim = r.indexTo;
      r.indexT = -1;
    }
    return true;
  }

  private seatGuest(g: Guest): void {
    g.state = 'riding';
    g.stateTime = 0;
    g.moving = false;
    g.route = [];
    g.routeIndex = 0;
  }

  /** 乘客離開座位，沿出口動線走出設施 */
  private releaseSeat(r: Ride, i: number, delay: number): void {
    const g = r.seats[i];
    if (!g) return;
    r.seats[i] = null;
    const pts = [...exitHead(r.model, i, r.anim), ...r.layout.exit];
    const route = pts.map((p) => this.wp(r, p));
    g.x = g.prevX = route[0].x;
    g.z = g.prevZ = route[0].z;
    g.route = route;
    g.routeIndex = 1;
    g.seat = -1;
    g.state = 'exiting-ride';
    g.stateTime = 0;
    r.unloading.add(g);
    r.exiting.add(g);
    this.exitInfo.set(g, { side: 'exit', reason: 'done', delay, switched: false });
  }

  private kickQueue(r: Ride, reason: ReleaseReason): void {
    for (const g of [...r.queue]) this.kick(r, g, reason);
  }

  /** 離開隊伍：沿排隊線退回設施入口，再交回道路系統（排隊期間不收費） */
  private kick(r: Ride, g: Guest, reason: ReleaseReason): void {
    remove(r.queue, g);
    g.queuePrice = -1;
    const pts = g.routeIndex < g.route.length ? [r.qpts[0]!] : polySlice(r.qpts, g.queueS, 0);
    // M11：專用排隊時走出排隊道路尾端，停在公共道路的邊緣（不停留在排隊道路上）
    const mouth = this.queueMouth(r);
    if (mouth) pts.push(mouth);
    g.route = pts.map((p) => ({ x: p.x, z: p.z, tile: -1 }));
    g.routeIndex = 0;
    g.state = 'exiting-ride';
    g.stateTime = 0;
    r.exiting.add(g);
    this.exitInfo.set(g, { side: 'entrance', reason, delay: 0, switched: false });
  }

  private moveGuests(r: Ride, dt: number): void {
    const timeouts: Guest[] = [];
    // 排隊：先走到入口邊緣，再沿排隊線前進到自己的位置
    for (let k = 0; k < r.queue.length; k++) {
      const g = r.queue[k];
      g.queueTime += dt;
      if (g.queueTime >= this.rules.queueTimeout) timeouts.push(g);
      if (g.routeIndex < g.route.length) {
        this.walk(g, dt, 1);
        continue;
      }
      const target = Math.max(0, r.qlen - k * r.qspacing);
      if (g.queueS < target - 1e-6) {
        g.queueS = Math.min(target, g.queueS + g.speed * 0.7 * dt);
        g.moving = true;
      } else g.moving = false;
      const p = polyPoint(r.qpts, g.queueS);
      g.x = p.x;
      g.z = p.z;
    }
    for (const g of timeouts) this.kick(r, g, 'timeout');
    // 走向座位（整批登乘：到達即坐下；摩天輪：在平台等待車廂）
    for (const g of [...r.boarders]) {
      if (!this.walk(g, dt, 0.85)) continue;
      if (r.layout.load === 'group') {
        remove(r.boarders, g);
        this.seatGuest(g);
      } else g.moving = false;
    }
    // 下乘／退出隊伍：走到設施邊緣
    for (const g of [...r.exiting]) {
      const info = this.exitInfo.get(g);
      if (info && info.delay > 0) {
        info.delay -= dt;
        g.moving = false;
        continue;
      }
      if (this.walk(g, dt, 0.85)) this.finishExit(r, g);
    }
  }

  /** 到達設施邊緣：交回道路系統（該側道路不通時改走另一側；都不通則受困等待） */
  private finishExit(r: Ride, g: Guest): void {
    const info = this.exitInfo.get(g) ?? { side: 'exit' as Side, reason: 'done' as ReleaseReason, delay: 0, switched: false };
    const tile = this.sideTile(r, info.side);
    if (tile < 0 && !info.switched) {
      const other: Side = info.side === 'entrance' ? 'exit' : 'entrance';
      if (this.sideTile(r, other) >= 0) {
        g.route = this.walkway(r, info.side, other);
        g.routeIndex = 0;
        info.side = other;
        info.switched = true;
        this.exitInfo.set(g, info);
        return;
      }
    }
    this.drop(r, g, info.reason, tile);
  }

  private drop(r: Ride, g: Guest, reason: ReleaseReason, tile: number): void {
    remove(r.queue, g);
    remove(r.boarders, g);
    for (let i = 0; i < r.seats.length; i++) if (r.seats[i] === g) r.seats[i] = null;
    r.exiting.delete(g);
    r.unloading.delete(g);
    this.exitInfo.delete(g);
    g.rideId = null;
    g.seat = -1;
    g.moving = false;
    this.host.released(g, r, reason, tile);
  }

  /** 設施入口／出口外側的道路格索引（不可通行時 -1） */
  private sideTile(r: Ride, side: Side): number {
    const p = r.placement;
    // M11：專用排隊時入口側為排隊道路尾端相鄰的公共道路
    if (side === 'entrance' && r.qtrace) {
      const road = r.qtrace.road;
      if (!road || !this.host.isWalkable(road.x, road.z)) return -1;
      return this.host.index(road.x, road.z);
    }
    const a = accessTiles(p.def, p.x, p.z, p.rot).find((t) => t.kind === side);
    if (!a || !this.host.isWalkable(a.tile.x, a.tile.z)) return -1;
    return this.host.index(a.tile.x, a.tile.z);
  }

  /** 占地前緣內側走道：從一側邊緣走到另一側邊緣 */
  private walkway(r: Ride, from: Side, to: Side): Waypoint[] {
    const L = r.layout;
    const edge = (s: Side) => (s === 'entrance' ? L.queue[0] : L.exit[L.exit.length - 1]);
    const a = edge(from);
    const b = edge(to);
    const inside = [{ x: a.x, z: L.frontZ }, { x: b.x, z: L.frontZ }, b].map((p) => this.wp(r, p));
    // M11：專用排隊時入口側在排隊道路尾端：沿排隊線走到設施入口邊緣（或反向）
    if (r.qtrace && r.qedge > 0) {
      const toEdge = polySlice(r.qpts, 0, r.qedge).map((p) => ({ x: p.x, z: p.z, tile: -1 }));
      if (from === 'entrance') return [...toEdge, ...inside];
      const mouth = this.queueMouth(r);
      const back = [...polySlice(r.qpts, r.qedge, 0), ...(mouth ? [mouth] : [])].map((p) => ({ x: p.x, z: p.z, tile: -1 }));
      return [...inside.slice(0, 2), this.wp(r, edge('entrance')), ...back];
    }
    return inside;
  }

  private walk(g: Guest, dt: number, speedFactor: number): boolean {
    let rest = g.speed * speedFactor * dt;
    let moved = false;
    while (g.routeIndex < g.route.length) {
      const wp = g.route[g.routeIndex];
      const dx = wp.x - g.x;
      const dz = wp.z - g.z;
      const d = Math.hypot(dx, dz);
      if (d <= rest) {
        g.x = wp.x;
        g.z = wp.z;
        rest -= d;
        moved = moved || d > 0;
        g.routeIndex++;
      } else {
        g.x += (dx / d) * rest;
        g.z += (dz / d) * rest;
        g.moving = true;
        return false;
      }
    }
    g.moving = moved;
    return true;
  }

  private tile(r: Ride, p: Pt): Pt {
    return localToTile(r.center, r.rot, p);
  }

  private wp(r: Ride, p: Pt): Waypoint {
    const t = this.tile(r, p);
    return { x: t.x, z: t.z, tile: -1 };
  }
}

function remove<T>(arr: T[], item: T): void {
  const i = arr.indexOf(item);
  if (i >= 0) arr.splice(i, 1);
}
