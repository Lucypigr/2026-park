import { comfortBonus } from '../rides/rideUpgrades';
import { isVisitable } from '../build/catalog';
import { accessTiles, pathLine } from '../build/footprint';
import { getFacility } from '../build/catalog';
import { QUEUE_PATH_RULES, queueLineIssue } from '../rides/queuePath';
import type { ParkBuildings, Placement } from '../build/ParkBuildings';
import type { TileCoord } from '../map/GridMap';
import type { EntranceArea } from '../map/parkLayout';
import { DEFAULT_RIDE_RULES, type RideRules, type ServiceWork } from '../rides/rideConfig';
import { RideSystem, type ReleaseReason, type Ride } from '../rides/RideSystem';
import { RIDE_STATES, SERVICE_STATES, type Guest, type GuestState, type WaitReason, type Waypoint } from './Guest';
import { createRng, DEFAULT_GUEST_CONFIG, type GuestConfig, type Rng } from './guestConfig';
import { Pathfinder, type WalkGraph } from './Pathfinder';
import { clampPrice } from '../economy/economyConfig';
import { willingToPay } from '../economy/pricing';
import {
  considerBelow,
  DEFAULT_NEEDS_CONFIG,
  MOOD_REASON_LABELS,
  NEED_KEYS,
  NEED_LOW_THOUGHTS,
  NEED_MISSING_THOUGHTS,
  NEED_URGENT_THOUGHTS,
  urgentBelow,
  type MoodReason,
  type NeedKey,
  type NeedsConfig,
  type Thought,
} from './needsConfig';
import { ServiceSystem, type Service, type ServiceRelease } from '../services/ServiceSystem';
import { DEFAULT_SERVICE_RULES, SERVICE_SPECS, type ServiceKind, type ServiceRules } from '../services/serviceConfig';
import { CleaningSystem } from '../staff/CleaningSystem';
import {
  CHOICE_REASON_LABELS,
  drawTraits,
  FIT_RULES,
  fitAdjustment,
  intensityFit,
  NAUSEA_RULES,
  nauseaGain,
  nauseaLevel,
  PREFERENCE_RULES,
  priceValue,
  PROFILE_THOUGHTS,
  scoreRide,
  type GuestTraits,
  type NauseaLevel,
  type NauseaRules,
  type PreferenceRules,
} from './guestProfiles';
import { StaffSystem } from '../staff/StaffSystem';
import {
  diversifyFamily,
  drawAgeTraits,
  drawComposition,
  expectedGroupSize,
  GROUP_RULES,
  GROUP_TYPE_LABELS,
  scoreGroupCandidates,
  type AgeClass,
  type GroupComposition,
  type GroupLeaveReason,
  type GroupRules,
  type GroupType,
  type GuestGroup,
} from './groups';
import { CLEANING_RULES, STAFF_RULES, type CleaningRules, type StaffRules, type TaskKind } from '../staff/staffConfig';

/** 入園規則（M05 正式營運）。未設定時為獨立測試場景：不收門票、不檢查價格。 */
export interface AdmissionRules {
  /** 參考門票（價格接受程度的基準） */
  readonly ticketReference: number;
  /** 價格接受程度範圍（每位遊客入園時以固定種子亂數抽一次） */
  readonly toleranceMin: number;
  readonly toleranceMax: number;
}

/** 拒絕入園的原因 */
export type RejectReason = 'no-ride' | 'no-money' | 'ticket-price' | 'ride-price' | 'intensity';

/** 遊客事件 */
export type GuestEvent =
  | { type: 'spawn'; guest: Guest }
  | { type: 'arrive'; guest: Guest; placement: Placement }
  | { type: 'visit-end'; guest: Guest; placement: Placement }
  | { type: 'fare'; guest: Guest; placement: Placement; amount: number }
  | { type: 'ride-end'; guest: Guest; placement: Placement }
  | { type: 'leave-ride'; guest: Guest; placement: Placement; reason: ReleaseReason }
  | { type: 'despawn'; guest: Guest; reason: DespawnReason }
  | { type: 'admit'; guest: Guest; ticket: number }
  | { type: 'reject'; reason: RejectReason }
  | { type: 'ride-run'; placement: Placement; riders: number; capacity: number; cost: number }
  | { type: 'service'; guest: Guest; placement: Placement; kind: ServiceKind; price: number; cost: number }
  | { type: 'leave-service'; guest: Guest; placement: Placement; reason: ServiceRelease }
  /** 提早離園：滿意度過低（mood）或 M09-B 嚴重暈眩且無法休息（nausea） */
  | { type: 'early-leave'; guest: Guest; reason: EarlyLeaveReason }
  /** M09-B：因暈眩（明顯不適以上）決定前往長椅休息（每位遊客只發出一次） */
  | { type: 'nausea-rest'; guest: Guest }
  /** M07：垃圾產生（購買後）、投入垃圾桶、留在道路上 */
  | { type: 'litter'; guest: Guest; action: 'generate' | 'bin' | 'drop' }
  /** M07：員工完成一項清潔工作 */
  | { type: 'staff-job'; staffId: number; task: TaskKind }
  | { type: 'ride-breakdown'; placement: Placement }
  /** M10：雲霄飛車測試運轉結束 */
  | { type: 'coaster-tested'; placement: Placement; ok: boolean }
  | { type: 'ride-service'; placement: Placement; work: ServiceWork; cost: number; staffId: number }
  /** M08-A：生成嘗試未進行入園檢查即中止：園內已達人數上限、入口道路未連接任何可參觀設施 */
  | { type: 'turned-away'; reason: TurnAwayReason }
  /** M09-C：一組遊客入園（單人也發出；guests 為全部成員，每位成員另有 spawn／admit 事件） */
  | { type: 'group-spawn'; groupType: GroupType; guests: readonly Guest[]; groupId: number | null }
  /** M09-C：整組拒絕入園（每位成員另有一次 reject 事件，以人計） */
  | { type: 'group-reject'; groupType: GroupType; size: number; reason: RejectReason }
  /** M09-C：整組未進行入園檢查（人數上限、道路未連接；每位成員另有一次 turned-away 事件） */
  | { type: 'group-turned-away'; groupType: GroupType; size: number; reason: TurnAwayReason }
  /** M09-C：群組決定一起離園 */
  | { type: 'group-leave'; group: GuestGroup; reason: GroupLeaveReason };

/** M08-A：潛在遊客無法入園（不屬於門票／設施價格等入園檢查的拒絕） */
export type TurnAwayReason = 'capacity' | 'unreachable';

/** M09-B：提早離園原因 */
export type EarlyLeaveReason = 'mood' | 'nausea';

export type DespawnReason = 'left' | 'timeout' | 'blocked' | 'evacuated';

/** 入口閘道三條通道的中心 x（相對入口中心，與入口模型的驗票閘道欄杆對齊） */
const GATE_LANES = [-1.15, -0.15, 0.85];
/** 閘道外側生成／移除位置（入口外緣再往外的距離，地格） */
const GATE_OUTSIDE = 0.9;

/**
 * 遊客模擬（不依賴 Three.js）。
 *  - 以固定時間步長更新，移動速度與 FPS 無關；頁面隱藏時 Game 停止呼叫即暫停，返回時不追趕。
 *  - 道路或設施變更時只把遊客排入檢查佇列，每步依預算檢查／重新尋路，不在每個影格重算所有路徑。
 *  - 等待中的遊客只在道路網版本改變後才重試，並有明確的超時清理。
 */
export class GuestManager {
  private cfg: GuestConfig;
  /** 遊客模擬設定（M11：同時在園上限可由園區容量設定調整） */
  get config(): GuestConfig {
    return this.cfg;
  }
  readonly pathfinder: Pathfinder;
  private readonly buildings: ParkBuildings;
  private readonly graph: WalkGraph;
  private readonly entrance: EntranceArea;
  private readonly guests = new Map<number, Guest>();
  private readonly rng: Rng;
  private nextId = 1;
  private simTime = 0;
  private acc = 0;
  private spawnTimer = 0;
  private spawningOn = false;
  /** M08-A：遊客吸引力倍率；生成嘗試間隔 = spawnInterval ÷ 倍率（ParkOps 每日開園時設定） */
  private spawnRate = 1;
  private admission: AdmissionRules | null = null;
  private ticket = 0;
  private readonly recheck: number[] = [];
  private readonly queued = new Set<number>();
  private spawnableRev = -1;
  private spawnable = false;
  private readonly listeners = new Set<(e: GuestEvent) => void>();
  private readonly countListeners = new Set<(count: number) => void>();
  private lastCount = 0;
  readonly stats = { spawnAttempts: 0, capacityBlocked: 0, spawned: 0, left: 0, timedOut: 0, blocked: 0, evacuated: 0, rejected: 0, rechecks: 0, replans: 0, earlyLeft: 0, nauseaRest: 0, nauseaLeft: 0, groupsSpawned: 0, groupDecisions: 0, groupRegroups: 0, groupSplits: 0, groupLeaderChanges: 0, groupDetours: 0 };
  /** 遊樂設施營運（排隊、登乘、運轉、下乘、收費） */
  readonly rides: RideSystem;
  /** 商店與服務設施營運（排隊、服務、交易） */
  readonly services: ServiceSystem;
  /** 需求與滿意度設定 */
  readonly needs: NeedsConfig;
  /** M09-B：設施偏好與暈眩規則 */
  readonly preference: PreferenceRules;
  readonly nauseaRules: NauseaRules;
  /** 景觀：每格周圍的景觀樹數量（建造變更後重新計算，不逐影格檢查） */
  private scenery: Uint8Array = new Uint8Array(0);
  private sceneryDirty = true;
  /** M07：道路垃圾、垃圾桶與園區清潔度 */
  readonly cleaning: CleaningSystem;
  /** M07：員工（清潔人員）管理與自主工作 */
  readonly staff: StaffSystem;
  private walkableRev = -1;
  private walkableN = 0;
  private cleanCache = { at: -Infinity, score: 100 };
  /** M09-C：群組設定（null＝全部單人）、期望群組人數、執行期群組 */
  private groupRules: GroupRules | null = null;
  private groupSize = 1;
  private readonly groups = new Map<number, GuestGroup>();
  private nextGroupId = 1;

  constructor(
    buildings: ParkBuildings,
    graph: WalkGraph,
    entrance: EntranceArea,
    config: GuestConfig = DEFAULT_GUEST_CONFIG,
    seed = 20261209,
    rideRules: RideRules = DEFAULT_RIDE_RULES,
    needs: NeedsConfig = DEFAULT_NEEDS_CONFIG,
    serviceRules: ServiceRules = DEFAULT_SERVICE_RULES,
    cleaningRules: CleaningRules = CLEANING_RULES,
    staffRules: StaffRules = STAFF_RULES,
    preference: PreferenceRules = PREFERENCE_RULES,
    nauseaRules: NauseaRules = NAUSEA_RULES,
  ) {
    this.preference = preference;
    this.nauseaRules = nauseaRules;
    this.buildings = buildings;
    this.graph = graph;
    this.entrance = entrance;
    this.cfg = config;
    this.needs = needs;
    this.rng = createRng(seed);
    this.pathfinder = new Pathfinder(graph);
    // M11：有專用排隊道的設施由排隊入口連接公共道路
    graph.setEntranceResolver?.((p) => {
      const r = this.rides?.get(p.id);
      if (!r || !r.queueLine.length) return undefined;
      return r.queueEntry?.tile ?? null;
    });
    const pf = this.pathfinder;
    const clock = () => this.simTime;
    this.rides = new RideSystem(
      {
        get time() {
          return clock();
        },
        isWalkable: (x, z) => pf.isWalkable(x, z),
        index: (x, z) => pf.index(x, z),
        isConnected: (p) => this.facilityReachable(p),
        released: (g, r, reason, tile) => this.onRideRelease(g, r, reason, tile),
        paid: (g, r, amount) => this.emit({ type: 'fare', guest: g, placement: r.placement, amount }),
        runStarted: (r, riders, cost) => this.emit({ type: 'ride-run', placement: r.placement, riders, capacity: r.spec.capacity, cost }),
        brokeDown: (r) => this.emit({ type: 'ride-breakdown', placement: r.placement }),
        serviced: (r, work, cost, staffId) => this.emit({ type: 'ride-service', placement: r.placement, work, cost, staffId }),
        coasterTested: (r, ok) => this.emit({ type: 'coaster-tested', placement: r.placement, ok }),
        reachable: (x, z) => {
          const entry = this.pathfinder.componentOf(this.entrance.x0, this.entrance.z0);
          return entry !== 0 && this.pathfinder.componentOf(x, z) === entry;
        },
        parkCapacity: () => this.config.maxGuests,
      },
      buildings.wallet,
      rideRules,
    );
    this.services = new ServiceSystem(
      {
        isConnected: (p) => this.facilityReachable(p),
        isWalkableIndex: (i) => pf.isWalkableIndex(i),
        index: (x, z) => (pf.inBounds(x, z) ? pf.index(x, z) : -1),
        served: (g, sv, price, cost, clean) => this.onServed(g, sv, price, cost, clean),
        released: (g, sv, reason, tile) => this.onServiceRelease(g, sv, reason, tile),
        useDuration: (g, sv) => this.restDuration(g, sv),
      },
      buildings.wallet,
      serviceRules,
    );
    this.services.setAccepting(false);
    this.cleaning = new CleaningSystem(
      {
        index: (x, z) => (pf.inBounds(x, z) ? pf.index(x, z) : -1),
        coord: (i) => pf.coord(i),
        isWalkableIndex: (i) => pf.isWalkableIndex(i),
        isConnected: (p) => this.facilityReachable(p),
        walkableCount: () => this.walkableCount(),
      },
      cleaningRules,
    );
    this.staff = new StaffSystem(buildings, pf, this.cleaning, this.services, staffRules, this.rides);
    this.staff.onJob((s, t) => this.emit({ type: 'staff-job', staffId: s.id, task: t.kind }));
    // 設施內仍有遊客時禁止移動或拆除；有員工隸屬的休息室不得拆除
    buildings.setGuard((p) => this.lockReason(p.id));
    buildings.setRemoveGuard((p) => this.staff.removeLockReason(p) ?? this.queueRemoveReason(p));
    this.rides.sync(buildings);
    this.services.sync(buildings);
    this.cleaning.sync(buildings);
  }

  /**
   * M11 園區遊客容量：設定同時在園人數上限（不改變客源生成規則；只影響「因人數上限未入園」）。
   * 容量檢查與設定時點由 ParkOps 負責；調低時不移除已在園內的遊客。
   */
  setMaxGuests(n: number): void {
    if (!Number.isInteger(n) || n <= 0) return;
    this.cfg = { ...this.cfg, maxGuests: n };
  }

  /** 可行走道路格數（依道路網版本快取） */
  private walkableCount(): number {
    if (this.walkableRev !== this.graph.revision) {
      this.walkableRev = this.graph.revision;
      let n = 0;
      const total = this.pathfinder.width * this.graph.depth;
      for (let i = 0; i < total; i++) if (this.pathfinder.isWalkableIndex(i)) n++;
      this.walkableN = n;
    }
    return this.walkableN;
  }

  /** 園區清潔度（0–100，每模擬秒最多重新計算一次） */
  get cleanliness(): number {
    if (this.simTime - this.cleanCache.at >= 1 || this.simTime < this.cleanCache.at) {
      this.cleanCache = { at: this.simTime, score: this.cleaning.cleanliness(this.services.restrooms()).score };
    }
    return this.cleanCache.score;
  }

  /** 園區清潔度明細（立即計算；UI 用） */
  cleanlinessDetail(): ReturnType<CleaningSystem['cleanliness']> {
    return this.cleaning.cleanliness(this.services.restrooms());
  }

  /** 設施內有遊客（排隊、登乘、搭乘、下乘中或剛離開仍站在設施邊緣）時，不可移動或拆除的原因 */
  lockReason(id: number): string | null {
    const p = this.buildings.get(id);
    if (!p) return null;
    // M07-B：技師正在保養／維修（含等待乘客下乘）的設施不得移動或拆除
    const ride = this.rides.get(id);
    if (ride?.service) return `${p.def.name}正在${ride.service.work === 'repair' || ride.broken ? '維修' : '保養'}，完成前不能移動或拆除`;
    if (ride?.phase === 'testing') return `${p.def.name}正在測試運轉，完成前不能移動或拆除`;
    let n = this.rides.occupancy(id) + this.services.occupancy(id);
    for (const g of this.guests.values()) if (g.exitFrom === id && g.rideId === null && g.svcId === null) n++;
    if (n === 0) return null;
    const what = this.services.isService(p) ? '排隊／使用中' : '排隊／搭乘中';
    return `${p.def.name}內仍有 ${n} 位遊客（${what}），請先停止營運並等待遊客離開`;
  }

  // —— M11：專用排隊道 ——

  /** 擁有此地格排隊道的遊樂設施 */
  queueOwnerAt(x: number, z: number): Ride | null {
    for (const r of this.rides.all) if (r.queueLine.some((c) => c.x === x && c.z === z)) return r;
    return null;
  }

  /** 排隊道與擁有排隊道的設施的拆除限制：只能由末端拆除、上面有遊客時不能拆除；有排隊道的設施須先清除排隊道 */
  private queueRemoveReason(p: Placement): string | null {
    if (p.def.id === QUEUE_PATH_RULES.defId) {
      const r = this.queueOwnerAt(p.x, p.z);
      if (!r) return null;
      if (this.rides.queuePathGuests(r)) return `${r.placement.def.name}的排隊道上有遊客，無法拆除（可先停止營運，等待遊客離開）`;
      const last = r.queueLine[r.queueLine.length - 1]!;
      if (last.x !== p.x || last.z !== p.z) return '請從排隊道末端（排隊入口一側）開始拆除，或在設施面板選擇「清除排隊道」';
      return null;
    }
    const r = this.rides.get(p.id);
    if (r && r.queueLine.length) return `${p.def.name}有專用排隊道，請先在設施面板「清除排隊道」`;
    return null;
  }

  /**
   * 規劃延伸排隊道：由目前末端（沒有排隊道時為設施入口外側的地格）以 L 形連到指定地格。
   * 回傳新地格、費用與不能建造的原因（不扣款）。
   */
  planQueue(rideId: number, to: TileCoord): { ok: boolean; cells: TileCoord[]; blocked: TileCoord[]; cost: number; reason: string | null } {
    const r = this.rides.get(rideId);
    const fail = (reason: string, cells: TileCoord[] = [], blocked: TileCoord[] = []) => ({ ok: false, cells, blocked, cost: cells.length * QUEUE_PATH_RULES.cost, reason });
    if (!r) return fail('請先選擇遊樂設施');
    const p = r.placement;
    const ent = accessTiles(p.def, p.x, p.z, p.rot).find((t) => t.kind === 'entrance');
    if (!ent) return fail('此設施沒有入口');
    if (r.queue.length || this.rides.queuePathGuests(r)) return fail('隊伍中有遊客，暫時不能變更排隊道（可先停止營運，等待隊伍清空）');
    const line = r.queueLine;
    if (line.length && (line[0]!.x !== ent.tile.x || line[0]!.z !== ent.tile.z)) return fail('排隊道未連接設施入口（設施已移動），請先清除排隊道');
    const from = line.length ? line[line.length - 1]! : ent.tile;
    let cells = pathLine(from, to);
    if (line.length) cells = cells.slice(1);
    if (!cells.length) return fail('請拖曳到要延伸的位置');
    const def = getFacility(QUEUE_PATH_RULES.defId);
    const blocked: TileCoord[] = [];
    let reason: string | null = null;
    for (const c of cells) {
      const chk = this.buildings.check(def, c.x, c.z, 0, { checkFunds: false });
      if (!chk.ok) {
        blocked.push(c);
        reason ??= chk.reason;
      }
    }
    if (blocked.length) return fail(reason ?? '無法建造排隊道', cells, blocked);
    const issue = queueLineIssue([...line, ...cells]);
    if (issue) return fail(issue, cells);
    const cost = cells.length * QUEUE_PATH_RULES.cost;
    if (this.buildings.wallet.money < cost) return fail(`資金不足（需要 $${cost.toLocaleString('en-US')}）`, cells);
    return { ok: true, cells, blocked: [], cost, reason: null };
  }

  /** 延伸排隊道（玩家確認後）：全部可建造且資金足夠才建造，各格經錢包扣款 */
  extendQueue(rideId: number, to: TileCoord): { ok: boolean; built: number; cost: number; reason: string | null } {
    const plan = this.planQueue(rideId, to);
    if (!plan.ok) return { ok: false, built: 0, cost: 0, reason: plan.reason };
    const r = this.rides.get(rideId)!;
    const def = getFacility(QUEUE_PATH_RULES.defId);
    const line = [...r.queueLine];
    let built = 0;
    for (const c of plan.cells) {
      const res = this.buildings.place(def, c.x, c.z, 0);
      if (!res.ok) break;
      line.push({ x: c.x, z: c.z });
      built++;
      this.rides.setQueueLine(rideId, line);
    }
    this.worldChanged();
    return { ok: built > 0, built, cost: built * def.cost, reason: built ? null : '無法建造排隊道' };
  }

  /** 清除整條排隊道（由末端逐格拆除，各退 50%）；之後回到簡易排隊模式 */
  clearQueue(rideId: number): { ok: boolean; removed: number; refund: number; reason: string | null } {
    const r = this.rides.get(rideId);
    if (!r || !r.queueLine.length) return { ok: false, removed: 0, refund: 0, reason: '此設施沒有排隊道' };
    if (r.queue.length || this.rides.queuePathGuests(r)) return { ok: false, removed: 0, refund: 0, reason: '排隊道上有遊客，無法清除（可先停止營運，等待遊客離開）' };
    let removed = 0;
    let refund = 0;
    while (r.queueLine.length) {
      const c = r.queueLine[r.queueLine.length - 1]!;
      const occ = this.buildings.occupantAt(c.x, c.z);
      if (occ && occ.def.id === QUEUE_PATH_RULES.defId) {
        const res = this.buildings.remove(occ.id);
        if (!res.ok) return { ok: removed > 0, removed, refund, reason: res.reason ?? '無法拆除' };
        removed++;
        refund += res.refund;
      }
      if (r.queueLine.length && r.queueLine[r.queueLine.length - 1] === c) r.queueLine.pop();
    }
    this.rides.setQueueLine(rideId, []);
    this.worldChanged();
    return { ok: true, removed, refund, reason: null };
  }

  /** 開放／停止商店或服務設施；停止時取消排隊與尚未完成的服務（不收費） */
  setServiceOpen(id: number, open: boolean): boolean {
    if (!this.services.setOpen(id, open)) return false;
    this.worldChanged();
    return true;
  }

  /** 開放／停止設施營運；前往該設施的遊客會重新選擇目標 */
  setRideOpen(id: number, open: boolean): boolean {
    if (!this.rides.setOpen(id, open)) return false;
    this.worldChanged();
    return true;
  }

  /** M10：雲霄飛車測試運轉（空車、不收費）；排隊者離開後前往其他設施 */
  testCoaster(id: number): { ok: boolean; reason?: string; issues?: string[] } {
    const res = this.rides.startTest(id);
    if (res.ok) this.worldChanged();
    return res;
  }

  /** 設施入口道路是否與園區入口連通 */
  private facilityReachable(p: Placement): boolean {
    const t = this.targetOf(p);
    if (!t) return false;
    const entry = this.pathfinder.componentOf(this.entrance.x0, this.entrance.z0);
    return entry !== 0 && this.pathfinder.componentOf(t.tile.x, t.tile.z) === entry;
  }

  // —— 查詢 ——

  /** 是否持續生成新遊客（營業中；或獨立測試場景） */
  get spawning(): boolean {
    return this.spawningOn;
  }

  /** 目前門票（0＝免費或未啟用入園規則） */
  get ticketPrice(): number {
    return this.ticket;
  }

  get admissionRules(): AdmissionRules | null {
    return this.admission;
  }

  get count(): number {
    return this.guests.size;
  }

  get all(): IterableIterator<Guest> {
    return this.guests.values();
  }

  get(id: number): Guest | undefined {
    return this.guests.get(id);
  }

  /** 模擬經過的秒數 */
  get time(): number {
    return this.simTime;
  }

  /** 渲染插值係數（0–1） */
  get alpha(): number {
    return this.acc / this.config.fixedStep;
  }

  subscribe(fn: (e: GuestEvent) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  onCountChange(fn: (count: number) => void): () => void {
    this.countListeners.add(fn);
    return () => this.countListeners.delete(fn);
  }

  /** 是否符合生成條件：入口道路連通至少一個可參觀設施 */
  canSpawn(): boolean {
    if (this.spawnableRev !== this.graph.revision) {
      this.spawnableRev = this.graph.revision;
      const entry = this.pathfinder.componentOf(this.entrance.x0, this.entrance.z0);
      this.spawnable = entry !== 0 && this.visitables().some((p) => {
        const t = this.targetOf(p);
        return !!t && this.pathfinder.componentOf(t.tile.x, t.tile.z) === entry;
      });
    }
    return this.spawnable;
  }

  // —— 控制 ——

  /** M08-A：設定遊客吸引力倍率（> 0）；只改變生成嘗試間隔，不改變入園檢查 */
  setSpawnRate(rate: number): void {
    this.spawnRate = Number.isFinite(rate) && rate > 0 ? rate : 1;
  }

  get attraction(): number {
    return this.spawnRate;
  }

  /** 目前的生成嘗試間隔（模擬秒） */
  get spawnInterval(): number {
    // M09-C：每次嘗試生成一組，間隔 × 期望群組人數，長期潛在遊客人數與單人生成相同（不因群組倍增）
    return (this.config.spawnInterval * this.groupSize) / this.spawnRate;
  }

  /** 啟用入園規則（門票與價格接受程度）；null＝獨立測試場景 */
  setAdmission(rules: AdmissionRules | null, ticketPrice = rules?.ticketReference ?? 0): void {
    this.admission = rules;
    this.ticket = rules ? clampPrice(ticketPrice) : 0;
  }

  /** 設定門票（只影響之後入園的遊客）；回傳實際套用的價格 */
  setTicketPrice(price: number): number {
    if (this.admission) this.ticket = clampPrice(price);
    return this.ticket;
  }

  /**
   * 是否生成遊客：開啟才生成；關閉後停止生成，園內遊客陸續離園
   * （尚未登乘者退出隊伍，已付款的搭乘者完成本輪後離開）。M05 由 ParkOps 在開園／閉園時呼叫。
   */
  setSpawning(on: boolean): void {
    if (this.spawningOn === on) return;
    this.spawningOn = on;
    this.spawnTimer = 0;
    // 商店與服務只在營業中接受顧客；閉園時取消未完成的交易與服務（不收費、不扣商品成本）
    this.services.setAccepting(on);
    if (!on) {
      for (const g of this.guests.values()) {
        if (g.state === 'walking' || g.state === 'choosing') this.leave(g);
        else if (g.state === 'waiting') g.waitPurpose = 'leave';
        // 尚未登乘者退出隊伍並離園；已登乘（已付款）者完成本輪後離園
        else if (g.state === 'queuing') this.rides.dequeue(g, 'leave');
      }
    }
  }

  /** 存檔用：亂數狀態、下一個遊客編號與模擬時間（只在沒有遊客的安全時點保存） */
  snapshot(): { rngState: number; nextGuestId: number; simTime: number } {
    return { rngState: this.rng.getState(), nextGuestId: this.nextId, simTime: this.simTime };
  }

  /**
   * 讀檔／新遊戲：清除所有遊客、隊伍與設施紀錄（不產生任何事件或交易），還原亂數與編號。
   * 之後由建築資料重建設施紀錄（worldChanged）。
   */
  reset(s: { rngState: number; nextGuestId: number; simTime: number }): void {
    this.guests.clear();
    this.groups.clear();
    this.nextGroupId = 1;
    this.recheck.length = 0;
    this.queued.clear();
    this.rides.clear();
    this.services.clear();
    this.cleaning.clear();
    this.staff.clear();
    this.cleanCache = { at: -Infinity, score: 100 };
    this.spawningOn = false;
    this.services.setAccepting(false);
    this.spawnTimer = 0;
    this.acc = 0;
    this.simTime = s.simTime;
    this.nextId = s.nextGuestId;
    this.rng.setState(s.rngState);
    this.spawnableRev = -1;
    this.sceneryDirty = true;
    for (const k of Object.keys(this.stats) as (keyof typeof this.stats)[]) this.stats[k] = 0;
    this.lastCount = 0;
    for (const l of this.countListeners) l(0);
  }

  /** 道路或設施變更後呼叫（RoadNetwork 已重新計算） */
  worldChanged(): void {
    // 設施紀錄與連通（失去連通的設施讓尚未登乘者退出隊伍、取消服務）
    this.rides.sync(this.buildings);
    this.graph.refreshFacilities?.();
    this.services.sync(this.buildings);
    // M07：垃圾桶與道路垃圾（道路拆除時該格垃圾一併移除）、員工任務重新檢查
    this.cleaning.sync(this.buildings);
    this.staff.worldChanged();
    this.cleanCache.at = -Infinity;
    this.sceneryDirty = true;
    for (const g of this.guests.values()) {
      // 正在走向的道路格被拆除：立即處理，絕不走進已拆除的道路
      if (g.nextTile >= 0 && !this.pathfinder.isWalkableIndex(g.nextTile) && (g.state === 'walking' || g.state === 'leaving' || g.state === 'group-wait')) {
        this.replan(g);
      }
      if (!this.queued.has(g.id)) {
        this.queued.add(g.id);
        this.recheck.push(g.id);
      }
    }
  }

  /** 每個影格呼叫：累積時間並以固定步長推進（受控的最大步數，避免卡頓或返回前景後瞬間追趕） */
  advance(dt: number): void {
    const step = this.config.fixedStep;
    this.acc += Math.max(0, Math.min(dt, step * this.config.maxStepsPerFrame));
    let n = 0;
    while (this.acc >= step && n < this.config.maxStepsPerFrame) {
      this.step(step);
      this.acc -= step;
      n++;
    }
    if (this.acc >= step) this.acc = step * 0.999;
  }

  /** 直接模擬指定秒數（測試用；與 advance 使用相同的固定步長） */
  simulate(seconds: number): void {
    const step = this.config.fixedStep;
    for (let t = 0; t < seconds - 1e-9; t += step) this.step(step);
  }

  step(dt: number): void {
    this.simTime += dt;
    // 道路變更後的檢查（依預算分散到多個步）
    let budget = this.config.recheckBudget;
    while (budget > 0 && this.recheck.length) {
      const id = this.recheck.shift()!;
      this.queued.delete(id);
      const g = this.guests.get(id);
      if (g) {
        this.stats.rechecks++;
        this.validate(g);
        budget--;
      }
    }
    if (this.spawningOn) {
      // 保留餘數，使長時間的平均嘗試頻率精確等於 吸引力倍率 ÷ 基準間隔
      this.spawnTimer += dt;
      const interval = this.spawnInterval;
      if (this.spawnTimer >= interval) {
        this.spawnTimer -= interval;
        this.trySpawn();
      }
    }
    for (const g of this.guests.values()) {
      g.prevX = g.x;
      g.prevZ = g.z;
    }
    // 設施營運與設施內移動（與遊客相同的模擬時間）
    this.rides.step(dt);
    this.services.step(dt);
    for (const g of this.guests.values()) {
      this.updateNeeds(g, dt);
      this.updateGuest(g, dt);
    }
    // M09-C：群組集合、決策與一起離園（條件成立時才決策）
    if (this.groups.size) this.stepGroups(dt);
    // 員工（清潔人員）：與遊客同一模擬時間
    this.staff.step(dt);
    if (this.guests.size !== this.lastCount) {
      this.lastCount = this.guests.size;
      for (const l of this.countListeners) l(this.lastCount);
    }
  }

  // —— 生成 ——

  private trySpawn(): boolean {
    if (this.groupRules) return this.trySpawnGroup(this.groupRules);
    this.stats.spawnAttempts++;
    if (this.guests.size >= this.config.maxGuests) {
      this.stats.capacityBlocked++;
      this.emit({ type: 'turned-away', reason: 'capacity' });
      return false;
    }
    if (!this.canSpawn()) {
      this.emit({ type: 'turned-away', reason: 'unreachable' });
      return false;
    }
    const rr = this.rides.rules;
    let money = 0;
    let tolerance = Infinity;
    let ticket = 0;
    let traits: GuestTraits;
    const adm = this.admission;
    if (adm) {
      // 入園檢查（依序）：有可抵達且開放的設施 → 錢夠且願意付門票 → 付門票後仍有負擔得起且願意搭乘的設施
      const open = [...this.rides.all].filter((r) => this.rides.accepting(r));
      if (open.length === 0) return this.reject('no-ride');
      money = rr.guestMoneyMin + Math.floor(this.rng() * (rr.guestMoneyMax - rr.guestMoneyMin + 1));
      tolerance = adm.toleranceMin + this.rng() * (adm.toleranceMax - adm.toleranceMin);
      // M09-B：每位潛在遊客在入園檢查前決定個性與暈眩耐受度（固定種子亂數）
      traits = drawTraits(this.rng(), this.rng());
      ticket = this.ticket;
      const why = this.admissionFail({ money, tolerance, traits }, open, ticket, adm);
      if (why) return this.reject(why);
    } else traits = drawTraits(this.rng(), this.rng());
    const lane = this.laneX(Math.floor(this.rng() * GATE_LANES.length));
    const g = this.createGuest({ money, tolerance, ticket, traits, laneX: lane, outZ: this.entrance.z1 + 1 + GATE_OUTSIDE, age: 'adult', groupType: 'solo', groupId: null, lane: -1 });
    this.admitGuest(g, ticket);
    this.emit({ type: 'group-spawn', groupType: 'solo', guests: [g], groupId: null });
    return true;
  }

  /** 單一潛在遊客的入園檢查（M05／M09-B 原有順序）；通過時回傳 null */
  private admissionFail(m: { money: number; tolerance: number; traits: GuestTraits }, open: readonly Ride[], ticket: number, adm: AdmissionRules): RejectReason | null {
    if (m.money < ticket) return 'no-money';
    if (!willingToPay(ticket, adm.ticketReference, m.tolerance)) return 'ticket-price';
    const left = m.money - ticket;
    const affordable = open.filter((r) => left >= r.price && willingToPay(r.price, r.spec.price, m.tolerance));
    if (affordable.length === 0) return 'ride-price';
    // M09-B：至少一座能負擔、可營運的設施在個人可接受刺激度上限內（不要求接近理想刺激度）
    if (!affordable.some((r) => this.rides.ratings(r).intensity <= m.traits.maxIntensity)) return 'intensity';
    return null;
  }

  /**
   * M09-C：生成一組潛在遊客（單人、情侶、朋友、家庭）。
   *  - 組成先以固定種子亂數決定，再檢查整組能否進入（人數上限、入口道路）；
   *  - 入園檢查依原有順序逐項檢查每一位成員（各自付自己的門票、各自至少一座負擔得起且刺激度可接受的設施），
   *    任何一位不符合就整組拒絕，不會只收部分成員的門票；
   *  - 客源統計（潛在／拒絕／人數上限／入園）一律以「人」計，另外以群組事件記錄組數。
   */
  private trySpawnGroup(rules: GroupRules, forced: GroupComposition | null = null): boolean {
    this.stats.spawnAttempts++;
    const comp = forced ?? drawComposition(this.rng, rules);
    const size = comp.ages.length;
    if (this.guests.size + size > this.config.maxGuests) {
      this.stats.capacityBlocked += size;
      for (let i = 0; i < size; i++) this.emit({ type: 'turned-away', reason: 'capacity' });
      this.emit({ type: 'group-turned-away', groupType: comp.type, size, reason: 'capacity' });
      return false;
    }
    if (!this.canSpawn()) {
      for (let i = 0; i < size; i++) this.emit({ type: 'turned-away', reason: 'unreachable' });
      this.emit({ type: 'group-turned-away', groupType: comp.type, size, reason: 'unreachable' });
      return false;
    }
    const rr = this.rides.rules;
    const adm = this.admission;
    const open = adm ? [...this.rides.all].filter((r) => this.rides.accepting(r)) : [];
    if (adm && open.length === 0) return this.rejectGroup(comp.type, size, 'no-ride');
    // 每位成員：金錢、價格接受程度、個性（依年齡層）
    const members: { money: number; tolerance: number; traits: GuestTraits }[] = [];
    const tolU: number[] = [];
    const traits: GuestTraits[] = [];
    for (const age of comp.ages) {
      const money = adm ? rr.guestMoneyMin + Math.floor(this.rng() * (rr.guestMoneyMax - rr.guestMoneyMin + 1)) : 0;
      const tolerance = adm ? adm.toleranceMin + this.rng() * (adm.toleranceMax - adm.toleranceMin) : Infinity;
      const u1 = this.rng();
      const u2 = this.rng();
      tolU.push(u2);
      traits.push(drawAgeTraits(age, u1, u2, rules));
      members.push({ money, tolerance, traits: traits[traits.length - 1] });
    }
    if (comp.type === 'family' && diversifyFamily(comp.ages, traits, tolU, rules)) for (let i = 0; i < members.length; i++) members[i].traits = traits[i];
    const ticket = adm ? this.ticket : 0;
    if (adm) {
      // 依原有檢查順序：只要任一成員不符合該項就整組拒絕（以第一個不符合的項目為原因）
      const fails = members.map((m) => this.admissionFail(m, open, ticket, adm));
      for (const reason of ['no-money', 'ticket-price', 'ride-price', 'intensity'] as const) {
        if (fails.includes(reason)) return this.rejectGroup(comp.type, size, reason);
      }
    }
    const lane0 = Math.floor(this.rng() * GATE_LANES.length);
    const baseZ = this.entrance.z1 + 1 + GATE_OUTSIDE;
    const grp: GuestGroup | null =
      size > 1
        ? {
            id: this.nextGroupId++,
            type: comp.type,
            members: [],
            leader: -1,
            state: 'together',
            target: null,
            activity: null,
            willing: [],
            travel: false,
            leaderWait: 0,
            since: -1,
            regroupAt: -1,
            holdUntil: -1,
            detourCheck: 0,
            departing: false,
            leaveReason: null,
            createdAt: this.simTime,
            decisions: 0,
          }
        : null;
    const created: Guest[] = [];
    for (let i = 0; i < size; i++) {
      const m = members[i];
      const g = this.createGuest({
        ...m,
        ticket,
        // 成員依序排成一列穿過閘道（相鄰通道、前後錯開）
        laneX: this.laneX((lane0 + i) % GATE_LANES.length),
        outZ: baseZ + i * 0.55,
        age: comp.ages[i],
        groupType: comp.type,
        groupId: grp ? grp.id : null,
        // 道路內側偏移平均分散，成員並排時不完全重疊
        lane: size > 1 ? (i + 0.5) / size : -1,
      });
      created.push(g);
    }
    if (grp) {
      for (const g of created) grp.members.push(g.id);
      grp.leader = created[0].id;
      this.groups.set(grp.id, grp);
      this.stats.groupsSpawned++;
    }
    for (const g of created) this.admitGuest(g, ticket);
    this.emit({ type: 'group-spawn', groupType: comp.type, guests: created, groupId: grp ? grp.id : null });
    return true;
  }

  /** M09-C：整組拒絕入園：每位成員各計一次拒絕（以人計），另記一次群組拒絕 */
  private rejectGroup(type: GroupType, size: number, reason: RejectReason): false {
    for (let i = 0; i < size; i++) this.reject(reason);
    this.emit({ type: 'group-reject', groupType: type, size, reason });
    return false;
  }

  /** 建立遊客資料（亂數使用順序與 M09-B 相同：速度、參觀數、外觀、內側偏移、評估計時、四項需求、〔無入園規則時〕金錢） */
  private createGuest(o: {
    money: number;
    tolerance: number;
    ticket: number;
    traits: GuestTraits;
    laneX: number;
    outZ: number;
    age: AgeClass;
    groupType: GroupType;
    groupId: number | null;
    /** 指定道路內側偏移（-1＝亂數） */
    lane: number;
  }): Guest {
    const c = this.config;
    const rr = this.rides.rules;
    const lane = o.laneX;
    const outZ = o.outZ;
    const g: Guest = {
      id: this.nextId++,
      x: lane,
      z: outZ,
      prevX: lane,
      prevZ: outZ,
      speed: c.speedMin + this.rng() * (c.speedMax - c.speedMin),
      state: 'entering',
      stateTime: 0,
      targetId: null,
      targetTile: null,
      faceDir: 0,
      route: [{ x: lane, z: this.entrance.z0 + 0.6, tile: -1 }],
      routeIndex: 0,
      tile: -1,
      nextTile: -1,
      visited: [],
      visitGoal: c.visitCountMin + Math.floor(this.rng() * (c.visitCountMax - c.visitCountMin + 1)),
      duration: 0,
      enteredAt: this.simTime,
      waitTime: 0,
      waitReason: null,
      waitPurpose: 'visit',
      waitRevision: -1,
      exiting: false,
      look: Math.floor(this.rng() * 0x7fffffff),
      lane: o.lane >= 0 ? (this.rng(), o.lane) : this.rng(),
      moving: true,
      money: 0,
      spent: 0,
      ridesTaken: 0,
      rideId: null,
      queueS: 0,
      queueTime: 0,
      seat: -1,
      ticket: null,
      exitFrom: null,
      avoid: new Map(),
      tolerance: o.tolerance,
      ticketPaid: 0,
      queuePrice: -1,
      needs: { hunger: 0, hydration: 0, bladder: 0, energy: 0 },
      satisfaction: this.needs.initialSatisfaction,
      thoughts: [],
      mood: {
        timer: this.rng() * this.needs.evalInterval,
        cooldown: {},
        lowSince: { hunger: -1, hydration: -1, bladder: -1, energy: -1 },
        lowNoted: { hunger: false, hydration: false, bladder: false, energy: false },
        scenery: 0,
        lost: {},
      },
      servicesUsed: 0,
      svcId: null,
      svcPhase: null,
      svcSlot: -1,
      svcPrice: -1,
      svcTime: 0,
      inside: false,
      earlyLeave: false,
      earlyReason: null,
      litter: 0,
      litterDrop: 0,
      traits: o.traits,
      nausea: 0,
      peakNausea: 0,
      choiceReason: null,
      nauseaRested: false,
      restMisses: 0,
      restFrom: -1,
      svcDuration: -1,
      age: o.age,
      groupType: o.groupType,
      groupId: o.groupId,
      groupWaitTime: 0,
    };
    // 四種基本需求：入園時的個體差異（固定種子亂數）
    const nc = this.needs;
    for (const k of NEED_KEYS) g.needs[k] = nc.initialMin + this.rng() * (nc.initialMax - nc.initialMin);
    if (this.admission) {
      // 入園交易在 admitGuest：每位遊客各自支付門票
      g.money = o.money - o.ticket;
      g.spent = o.ticket;
      g.ticketPaid = o.ticket;
    } else {
      g.money = rr.guestMoneyMin + Math.floor(this.rng() * (rr.guestMoneyMax - rr.guestMoneyMin + 1));
    }
    return g;
  }

  /** 遊客進入園區：入園交易（扣除遊客金錢 → 增加園區資金並記錄門票收入；免費門票不產生紀錄）與事件 */
  private admitGuest(g: Guest, ticket: number): void {
    if (this.admission) this.buildings.wallet.credit(ticket, { kind: 'ticket', guestId: g.id });
    this.guests.set(g.id, g);
    this.stats.spawned++;
    this.emit({ type: 'spawn', guest: g });
    if (this.admission) this.emit({ type: 'admit', guest: g, ticket });
  }

  private reject(reason: RejectReason): false {
    this.stats.rejected++;
    this.emit({ type: 'reject', reason });
    return false;
  }

  /** 閉園清場逾時：清除仍留在園內的遊客（例如道路斷開受困），避免無法結算 */
  evacuate(): number {
    const all = [...this.guests.values()];
    for (const g of all) this.despawn(g, 'evacuated');
    return all.length;
  }

  /**
   * 測試用：立即嘗試生成指定組成的一組遊客（仍經過人數上限、道路與入園檢查；不受生成計時影響）。
   * 群組規則未啟用時以預設群組規則處理。
   */
  spawnGroupNow(comp: GroupComposition): boolean {
    return this.trySpawnGroup(this.groupRules ?? GROUP_RULES, comp);
  }

  /** 測試用：立即嘗試生成一位遊客（仍須符合上限與道路條件） */
  spawnNow(): boolean {
    return this.trySpawn();
  }

  private laneX(i: number): number {
    const center = (this.entrance.x0 + this.entrance.x1 + 1) / 2;
    return center + GATE_LANES[i];
  }

  // —— 每步更新 ——

  private updateGuest(g: Guest, dt: number): void {
    g.stateTime += dt;
    // 設施內（排隊、登乘、搭乘、離開設施）由 RideSystem 處理；商店與服務設施內由 ServiceSystem 處理
    if (RIDE_STATES.has(g.state) || SERVICE_STATES.has(g.state)) return;
    switch (g.state) {
      case 'entering':
        if (this.move(g, dt)) {
          g.tile = this.pathfinder.index(Math.floor(g.x), this.entrance.z0);
          this.think(g);
        }
        break;
      case 'choosing':
        g.moving = false;
        if (g.stateTime >= g.duration) this.choose(g);
        break;
      case 'walking': {
        // M09-C：同行移動（領隊等待落後成員、成員保持間距、以最慢成員的速度前進）
        const f = g.groupId !== null ? this.travelFactor(g, dt) : 1;
        if (f <= 0) {
          g.moving = false;
          break;
        }
        if (this.move(g, dt * f) && g.state === 'walking') this.arrive(g);
        break;
      }
      case 'visiting':
        g.moving = false;
        if (g.stateTime >= g.duration) this.finishVisit(g);
        break;
      case 'leaving': {
        const f = g.groupId !== null ? this.travelFactor(g, dt) : 1;
        if (f <= 0) {
          g.moving = false;
          break;
        }
        if (this.move(g, dt * f) && g.state === 'leaving') {
          if (g.exiting) this.despawn(g, 'left');
          else this.startExit(g);
        }
        break;
      }
      case 'group-wait':
        // M09-C：走到等待位置（出口附近、集合點）後原地等待；決策由群組進行
        this.move(g, dt);
        break;
      case 'waiting':
        this.move(g, dt);
        g.waitTime += dt;
        if (g.waitTime >= this.config.waitTimeout) this.despawn(g, 'timeout');
        break;
    }
  }

  /** 沿路線移動；回傳 true 表示已到達終點。開始每一段前確認下一格仍為道路。 */
  private move(g: Guest, dt: number): boolean {
    let remaining = g.speed * dt;
    let moved = false;
    while (g.routeIndex < g.route.length) {
      const wp = g.route[g.routeIndex];
      if (wp.tile >= 0 && g.nextTile !== wp.tile) {
        if (!this.pathfinder.isWalkableIndex(wp.tile)) {
          g.moving = moved;
          this.replan(g);
          return false;
        }
        g.nextTile = wp.tile;
      }
      const dx = wp.x - g.x;
      const dz = wp.z - g.z;
      const d = Math.hypot(dx, dz);
      if (d <= remaining) {
        g.x = wp.x;
        g.z = wp.z;
        remaining -= d;
        moved = moved || d > 0;
        if (wp.tile >= 0) {
          g.tile = wp.tile;
          // 已從設施邊緣踏上道路
          g.exitFrom = null;
          // M07：攜帶垃圾且附近沒有垃圾桶：走過幾格道路後留在地上
          if (g.litter > 0 && g.litterDrop > 0 && --g.litterDrop === 0) this.dropLitter(g, wp.tile);
        }
        g.nextTile = -1;
        g.routeIndex++;
      } else {
        g.x += (dx / d) * remaining;
        g.z += (dz / d) * remaining;
        g.moving = true;
        return false;
      }
    }
    g.moving = moved;
    return true;
  }

  // —— 狀態轉換 ——

  private setState(g: Guest, s: GuestState): void {
    if (s !== 'waiting') {
      g.waitTime = 0;
      g.waitReason = null;
    }
    g.state = s;
    g.stateTime = 0;
  }

  private think(g: Guest): void {
    this.setState(g, 'choosing');
    const c = this.config;
    g.duration = c.thinkMin + this.rng() * (c.thinkMax - c.thinkMin);
    g.route = [];
    g.routeIndex = 0;
  }

  /**
   * 選擇下一個目的地（只在思考結束、離開設施等決策時機呼叫，不逐影格重新決策）：
   *  - 滿意度過低 → 提早離園。
   *  - 需求低於 considerBelow → 考量能恢復該需求的服務設施；低於 urgentBelow → 只在能恢復迫切需求的設施中選擇。
   *  - 遊樂設施分兩層（M09-B）：
   *    1. 可行性篩選：開放／連通／未故障、有排隊空間、金錢與價格接受程度、可抵達、刺激度 ≤ 個人上限、
   *       暈眩狀態（明顯不適避開暈眩度 > 30 的設施、嚴重不適不選新設施）、同一座設施不重複搭乘（M03）。
   *    2. 偏好評分（guestProfiles.scoreRide）：樂趣度、刺激度適配、暈眩適配、價格價值、排隊、距離＋未體驗類型加分，
   *       換算為選擇權重後與服務設施一起以固定種子加權抽選（相同權重依設施編號順序，結果可重現）。
   *  - 暈眩明顯不適起考慮長椅；嚴重不適時長椅列為迫切（與飢餓等迫切需求同一優先層）；嚴重不適又沒有可用長椅 → 提早離園。
   *  - 沒有任何可行選項 → 返回入口離園（不反覆選擇相同的無效目標）。
   */
  private choose(g: Guest): void {
    // M09-C：群組成員不自行決定目的地：在道路上等待，由群組決策（全員空閒且集合後）統一決定
    const grp = this.groupOf(g);
    if (grp) {
      if (grp.departing || !this.spawningOn) this.leave(g);
      else this.groupIdle(g);
      return;
    }
    if (!this.spawningOn) {
      this.leave(g);
      return;
    }
    const nc = this.needs;
    const nr = this.nauseaRules;
    if (g.satisfaction < nc.earlyLeaveBelow) {
      this.leaveEarly(g);
      return;
    }
    const s = this.survey(g);
    if (!s) {
      this.wait(g, 'stranded', 'visit');
      return;
    }
    this.feedback(g, s);
    const options = s.options;
    if (s.level === 'severe' && !options.some((o) => o.rest)) {
      // 嚴重不適：長椅暫時全滿就原地休息再找；沒有長椅、無法抵達或多次找不到 → 提早離園
      if (s.benchBusy && g.restMisses < nr.restTries) {
        g.restMisses++;
        this.think_(g, 'need-rest', PROFILE_THOUGHTS.needRest, 'bad', 60);
        this.setState(g, 'choosing');
        g.duration = nr.restWait;
        g.route = [];
        g.routeIndex = 0;
        g.choiceReason = '頭暈，原地休息';
        return;
      }
      this.leaveEarly(g, 'nausea');
      return;
    }
    const pool = pressingOf(s);
    const finalPool = pool.length ? pool : options;
    if (finalPool.length === 0) {
      this.leave(g);
      return;
    }
    const pick = this.pickWeighted(finalPool);
    if (!this.goTo(g, pick)) {
      this.leave(g);
      return;
    }
    if (pick.rest) this.noteRest(g);
  }

  /** 依權重以固定種子抽選（相同權重依清單順序，結果可重現） */
  private pickWeighted<T extends { w: number }>(pool: readonly T[]): T {
    let r = this.rng() * pool.reduce((sum, o) => sum + o.w, 0);
    let pick = pool[pool.length - 1];
    for (const o of pool) {
      r -= o.w;
      if (r < 0) {
        pick = o;
        break;
      }
    }
    return pick;
  }

  /** 設定目的地並規劃路線（成功時進入 walking） */
  private goTo(g: Guest, pick: ChoiceOption, reason: string | null = pick.reason || null): boolean {
    g.targetId = pick.p.id;
    g.targetTile = pick.tile;
    g.faceDir = (pick.dir + 2) % 4;
    if (!this.routeTo(g, this.pathfinder.index(pick.tile.x, pick.tile.z))) return false;
    g.choiceReason = reason;
    this.setState(g, 'walking');
    return true;
  }

  /** M09-B：因暈眩前往長椅（每位遊客只計入統計一次） */
  private noteRest(g: Guest): void {
    this.think_(g, 'need-rest', PROFILE_THOUGHTS.needRest, 'bad', 60);
    if (!g.nauseaRested) {
      g.nauseaRested = true;
      this.stats.nauseaRest++;
      this.emit({ type: 'nausea-rest', guest: g });
    }
  }

  /**
   * 決策時點的可行選項（不扣分、不使用亂數；只清除已過期的冷卻）。個人決策與 M09-C 群組決策共用。
   * 回傳 null＝所在道路已不存在（受困）。
   */
  private survey(g: Guest): ChoiceSurvey | null {
    const nc = this.needs;
    const nr = this.nauseaRules;
    const pr = this.preference;
    const a = this.anchor(g);
    if (a < 0) return null;
    const from = this.pathfinder.coord(a);
    const goalDone = g.visited.length >= g.visitGoal;
    const low = new Set<NeedKey>();
    const urgent = new Set<NeedKey>();
    for (const k of NEED_KEYS) {
      if (g.needs[k] < considerBelow(nc, k)) low.add(k);
      if (g.needs[k] < urgentBelow(nc, k)) urgent.add(k);
    }
    // M09-B：暈眩狀態
    const level = nauseaLevel(g.nausea, nr);
    const wantRest = level === 'strong' || level === 'severe';
    const options: ChoiceOption[] = [];
    /** 偏低需求的設施存在但無法使用的原因（價格過高或忙碌） */
    const blocked = new Map<NeedKey, 'price' | 'busy'>();
    let ridePrice: Placement | null = null;
    let tooIntense: Placement | null = null;
    /** 想休息但長椅暫時無法使用（滿座、清潔、剛離開的冷卻） */
    let benchBusy = false;
    for (const p of this.visitables()) {
      const sv = this.services.get(p.id);
      const restSpot = wantRest && sv?.spec.kind === 'bench';
      const until = g.avoid.get(p.id);
      if (until !== undefined) {
        if (until > this.simTime) {
          if (sv && low.has(sv.spec.need) && !blocked.has(sv.spec.need)) blocked.set(sv.spec.need, 'busy');
          if (restSpot) benchBusy = true;
          continue;
        }
        g.avoid.delete(p.id);
      }
      let w = 0;
      let need: NeedKey | null = null;
      let crowd = 0;
      let rideIn: { ride: Ride; typeRidden: number } | null = null;
      let rest = false;
      let reason = '';
      if (this.rides.isRide(p)) {
        // 同一座設施不重複搭乘（M03）
        if (goalDone || g.visited.includes(p.id)) continue;
        // 第一層：可行性篩選（開放、連通、排隊空間、金錢、價格接受程度）
        const why = this.rides.unavailable(p.id, g);
        if (why) {
          if (why === 'too-expensive' || why === 'no-money') ridePrice ??= p;
          continue;
        }
        const r = this.rides.get(p.id)!;
        const rt = this.rides.ratings(r);
        // 超過個人可接受刺激度上限：不適合（不是越刺激越好）
        if (rt.intensity > g.traits.maxIntensity) {
          tooIntense ??= p;
          continue;
        }
        // 暈眩狀態：嚴重不適不選新設施；明顯不適避開暈眩度高的設施
        if (level === 'severe') continue;
        if (level === 'strong' && rt.nausea > nr.strongMaxRideNausea) continue;
        rideIn = { ride: r, typeRidden: this.typeRidden(g, p.def.id) };
      } else if (sv) {
        need = sv.spec.need;
        if (!low.has(need) && !restSpot) continue;
        const why = this.services.unavailable(p.id, g);
        if (why) {
          if (why === 'too-expensive' || why === 'no-money') {
            if (!blocked.has(need)) blocked.set(need, 'price');
          } else if (why === 'full' || why === 'cleaning') {
            if (low.has(need)) blocked.set(need, 'busy');
            if (restSpot) benchBusy = true;
          }
          continue;
        }
        crowd = sv.spec.queueMax > 0 ? sv.queue.length / sv.spec.queueMax : 0;
        if (low.has(need)) {
          const th = considerBelow(nc, need);
          w = nc.serviceWeight * (1 + (2 * (th - g.needs[need])) / th);
          if (urgent.has(need)) w *= nc.urgentPriority;
          reason = `${MOOD_REASON_LABELS[need]}`;
        }
        if (restSpot) {
          // M09-B：暈眩休息（體力充足時也會找長椅）；權重隨暈眩值提高
          const rw = nr.restWeight * (1 + (2 * (g.nausea - nr.strongAt)) / Math.max(1, 100 - nr.strongAt));
          if (rw >= w) reason = '頭暈，想坐下休息';
          w = Math.max(w, rw);
          rest = true;
        }
      } else {
        // 其他可參觀的設施（M03 參觀行為）
        if (goalDone || g.visited.includes(p.id)) continue;
        w = 1;
        reason = '參觀';
      }
      const t = this.targetOf(p);
      if (!t || !this.pathfinder.canReach(from, t.tile)) continue;
      const dist = Math.abs(t.tile.x - from.x) + Math.abs(t.tile.z - from.z);
      if (rideIn) {
        // 第二層：偏好評分（距離與排隊已包含在分數內）
        const r = rideIn.ride;
        const sc = scoreRide(
          { traits: g.traits, nausea: g.nausea },
          {
            ratings: this.rides.ratings(r),
            price: r.price,
            basePrice: r.spec.price,
            waitSeconds: (r.queue.length / Math.max(1, r.spec.capacity)) * (r.spec.duration + this.rides.boardWindow(r)),
            distance: dist,
            typeRidden: rideIn.typeRidden,
          },
          pr,
          nr,
        );
        w = this.config.rideWeight * sc.weight;
        reason = CHOICE_REASON_LABELS[sc.reason];
      } else w = (w / (1 + dist / nc.distanceScale)) * (1 - 0.5 * Math.min(1, crowd));
      if (!(w > 0)) continue;
      options.push({ p, tile: t.tile, dir: t.dir, w, need, clean: sv && sv.spec.kind === 'restroom' ? sv.clean : 100, rest, reason });
    }
    // M07：嚴重髒污的廁所：有其他乾淨且可抵達的廁所時大幅降低選擇機率（沒有其他廁所時仍可使用）
    const severe = this.cleaning.rules.restroomSevereBelow;
    if (options.some((o) => o.need === 'bladder' && o.clean >= severe)) {
      for (const o of options) if (o.need === 'bladder' && o.clean < severe) o.w *= this.cleaning.rules.severeRestroomWeight;
    }
    return { options, low, urgent, level, blocked, ridePrice, tooIntense, benchBusy, goalDone };
  }

  /** 決策時點的扣分與想法：偏低需求沒有可用設施、設施太貴、太刺激（有冷卻，不會因重複決策瞬間扣光） */
  private feedback(g: Guest, s: ChoiceSurvey): void {
    const nc = this.needs;
    for (const k of s.low) {
      if (s.options.some((o) => o.need === k)) continue;
      const why = s.blocked.get(k);
      if (why === 'price') this.penalize(g, 'price', nc.pricePenalty, `price:${k}`, `${itemOf(k)}太貴了`);
      else if (why === undefined) this.penalize(g, 'missing', nc.missingPenalty, `missing:${k}`, NEED_MISSING_THOUGHTS[k]);
    }
    if (!s.goalDone && s.ridePrice && !s.options.some((o) => o.need === null)) {
      this.penalize(g, 'price', nc.pricePenalty, 'price:ride', `${s.ridePrice.def.name}太貴了`);
    }
    // M09-B：太刺激的設施只產生想法，不扣滿意度
    if (s.tooIntense) this.think_(g, `too-intense:${s.tooIntense.id}`, PROFILE_THOUGHTS.tooIntense, 'info', 120);
  }

  private arrive(g: Guest): void {
    const p = g.targetId !== null ? this.buildings.get(g.targetId) : undefined;
    const t = p ? this.targetOf(p) : null;
    if (!p || !t || this.pathfinder.index(t.tile.x, t.tile.z) !== g.tile) {
      this.choose(g);
      return;
    }
    if (p.def.role === 'trash-bin') {
      this.disposeAt(g, p);
      return;
    }
    // M09-C：群組的共同目的地：不參加的成員在附近等待
    if (g.groupId !== null && this.groupArrive(g, p)) return;
    if (this.rides.isRide(p)) {
      // M09-B：前往途中變成嚴重不適（或明顯不適而設施暈眩度 > 30）→ 不加入排隊，重新決策（休息／離園）
      const lv = nauseaLevel(g.nausea, this.nauseaRules);
      const ride = this.rides.get(p.id);
      if (lv === 'severe' || (lv === 'strong' && !!ride && this.rides.ratings(ride).nausea > this.nauseaRules.strongMaxRideNausea)) {
        this.think(g);
        return;
      }
      // 加入排隊；滿員、停止營運、未連通或金錢不足時重新選擇
      const why = this.rides.join(p.id, g);
      if (why) {
        if (why === 'full') g.avoid.set(p.id, this.simTime + this.rides.rules.avoidCooldown);
        this.think(g);
        return;
      }
      g.waitTime = 0;
      g.waitReason = null;
      this.emit({ type: 'arrive', guest: g, placement: p });
      return;
    }
    if (this.services.isService(p)) {
      // 商店／廁所／長椅：加入排隊或直接前往空位；停止營運、排隊已滿、金錢不足時重新選擇
      const why = this.services.join(p.id, g);
      if (why) {
        if (why === 'full' || why === 'cleaning') g.avoid.set(p.id, this.simTime + this.services.rules.avoidCooldown);
        this.think(g);
        return;
      }
      g.waitTime = 0;
      g.waitReason = null;
      this.emit({ type: 'arrive', guest: g, placement: p });
      return;
    }
    this.setState(g, 'visiting');
    const c = this.config;
    g.duration = c.visitMin + this.rng() * (c.visitMax - c.visitMin);
    this.emit({ type: 'arrive', guest: g, placement: p });
  }

  private finishVisit(g: Guest): void {
    const p = g.targetId !== null ? this.buildings.get(g.targetId) : undefined;
    if (p) {
      g.visited.push(p.id);
      this.emit({ type: 'visit-end', guest: g, placement: p });
    }
    g.targetId = null;
    g.targetTile = null;
    if (!this.spawningOn || g.visited.length >= g.visitGoal) this.leave(g);
    else this.think(g);
  }

  /** RideSystem 交回遊客：已走到設施邊緣（下乘完成或離開隊伍） */
  private onRideRelease(g: Guest, r: Ride, reason: ReleaseReason, outTile: number): void {
    if (reason === 'done') {
      g.visited.push(r.id);
      g.ridesTaken++;
      // 搭乘完成：消耗少量體力、增加滿意度
      g.needs.energy = clamp100(g.needs.energy - this.needs.rideEnergyCost);
      // M09-B：個人偏好與暈眩（已付款且完成的搭乘才計算，每次搭乘一次）
      const rt = this.rides.ratings(r);
      const fit = intensityFit(rt.intensity, g.traits.idealIntensity);
      const nr = this.nauseaRules;
      g.nausea = clamp100(g.nausea + nauseaGain(rt.nausea, g.traits.nauseaTolerance, nr));
      g.peakNausea = Math.max(g.peakNausea, g.nausea);
      // M06 基礎 +8、M08-B 乘坐舒適升級、M09-B 刺激度適配（+3／0／−3）合併為一次調整，各自只計算一次
      this.adjust(g, this.needs.rideSatisfaction + comfortBonus(r.upgrades) + fitAdjustment(fit), 'ride');
      this.rideThoughts(g, r, fit, rt.intensity, rt.excitement);
      this.emit({ type: 'ride-end', guest: g, placement: r.placement });
    } else if (reason !== 'resume') {
      if (reason !== 'leave' && reason !== 'removed') g.avoid.set(r.id, this.simTime + this.rides.rules.avoidCooldown);
      if (reason === 'timeout') this.penalize(g, 'queue', this.needs.queueGiveUpPenalty, 'queue-giveup', '排隊時間太久，不排了');
      else if (reason === 'broken') this.think_(g, `broken:${r.id}`, `${r.placement.def.name}故障了，改去別的地方`, 'bad');
      else if (reason === 'maintenance') this.think_(g, `maint:${r.id}`, `${r.placement.def.name}正在保養，等等再來`, 'info');
      this.emit({ type: 'leave-ride', guest: g, placement: r.placement, reason });
    }
    g.exitFrom = r.id;
    g.targetId = null;
    g.targetTile = null;
    g.choiceReason = null;
    g.route = [];
    g.routeIndex = 0;
    g.nextTile = -1;
    g.tile = outTile >= 0 ? outTile : -1;
    g.waitTime = 0;
    g.waitReason = null;
    const done = !this.spawningOn || reason === 'leave' || g.visited.length >= g.visitGoal;
    if (outTile < 0) {
      // 設施出入口的道路都不通：停在設施邊緣等待道路修復（M03 受困機制）
      this.wait(g, 'stranded', done ? 'leave' : 'visit');
      return;
    }
    if (done) this.leave(g);
    else this.think(g);
  }

  /** M09-B：本次入園已搭乘過幾座同類型的設施（visited 中同一種設施定義） */
  private typeRidden(g: Guest, defId: string): number {
    let n = 0;
    for (const id of g.visited) if (this.rides.get(id)?.placement.def.id === defId) n++;
    return n;
  }

  /** M09-B：搭乘完成的想法（依實際體驗；只是想法，不另外扣滿意度） */
  private rideThoughts(g: Guest, r: Ride, fit: number, intensity: number, excitement: number): void {
    const name = r.placement.def.name;
    if (fit >= FIT_RULES.goodAt) this.think_(g, `fit:${r.id}`, intensity >= 50 ? PROFILE_THOUGHTS.likeIntensity : PROFILE_THOUGHTS.fit, 'good', 0);
    else if (fit < FIT_RULES.poorBelow && intensity < g.traits.idealIntensity) this.think_(g, 'want-more', PROFILE_THOUGHTS.wantMore, 'info', 90);
    else this.think_(g, `ride:${r.id}`, `${name}很好玩！`, 'good', 0);
    // 價格價值（以加入排隊時鎖定的票價為準；免費不評論）
    const paid = g.queuePrice >= 0 ? g.queuePrice : r.price;
    if (paid > 0) {
      const v = priceValue((excitement + fit) / 2, paid, r.spec.price, this.preference);
      if (v >= 80) this.think_(g, 'worth', PROFILE_THOUGHTS.worth, 'good', 90);
      else if (v < 35) this.think_(g, 'not-worth', PROFILE_THOUGHTS.notWorth, 'bad', 90);
    }
    // 輕微不適：只顯示想法（明顯不適以上的扣分在每秒評估時處理，有冷卻）
    const lv = nauseaLevel(g.nausea, this.nauseaRules);
    if (lv === 'mild') this.think_(g, 'dizzy', PROFILE_THOUGHTS.dizzy, 'info', 60);
  }

  /** M09-B：長椅使用秒數。因暈眩（輕微不適以上）坐下時坐到暈眩值降到 restTarget，至少原本秒數、最多 restMax 秒 */
  private restDuration(g: Guest, sv: Service): number {
    const nr = this.nauseaRules;
    g.restFrom = -1;
    if (sv.spec.kind !== 'bench' || g.nausea < nr.mildAt) return -1;
    g.restFrom = g.nausea;
    const need = (g.nausea - nr.restTarget) / nr.benchRecover;
    return Math.min(nr.restMax, Math.max(sv.spec.duration, need));
  }

  /** 服務完成（已付款）：恢復需求、增加滿意度 */
  private onServed(g: Guest, sv: Service, price: number, cost: number, cleanBefore: number): void {
    const spec = sv.spec;
    // M09-B：因暈眩休息後明顯舒緩
    if (spec.kind === 'bench') {
      if (g.restFrom >= 0 && g.restFrom - g.nausea >= this.nauseaRules.relievedDrop) this.think_(g, 'relieved', PROFILE_THOUGHTS.relieved, 'good', 0);
      g.restFrom = -1;
      g.restMisses = 0;
    }
    g.needs[spec.need] = clamp100(g.needs[spec.need] + spec.restore);
    g.servicesUsed++;
    g.mood.lowSince[spec.need] = -1;
    this.adjust(g, this.needs.serviceSatisfaction, 'service');
    this.think_(g, `served:${spec.kind}:${spec.need}`, spec.thought, 'good', 0);
    const cr = this.cleaning.rules;
    // M07：髒污的廁所降低滿意度（有冷卻）
    if (spec.kind === 'restroom' && cleanBefore < cr.restroomTaskBelow) {
      const severe = cleanBefore < cr.restroomSevereBelow;
      this.penalize(g, 'dirty-restroom', severe ? cr.severeRestroomPenalty : cr.dirtyRestroomPenalty, 'dirty-restroom', '廁所太髒了');
    }
    // M07：成功購買漢堡或飲料後，可能產生一單位垃圾（每筆購買只判斷一次；固定種子亂數）
    if (spec.kind === 'food' && g.litter === 0 && this.rng() < cr.litterChance) {
      g.litter = 1;
      g.litterDrop = 0;
      this.emit({ type: 'litter', guest: g, action: 'generate' });
    }
    this.emit({ type: 'service', guest: g, placement: sv.placement, kind: spec.kind, price, cost });
  }

  /** M07：離開商店後處理垃圾：附近（道路步數內）有未滿的垃圾桶就走過去，否則走幾格後留在道路上 */
  private disposeLitter(g: Guest): boolean {
    if (g.litter <= 0 || g.litterDrop > 0) return false;
    const cr = this.cleaning.rules;
    const bin = this.spawningOn ? this.cleaning.findBin(g.tile) : null;
    if (bin) {
      const t = this.pathfinder.coord(bin.roadTile);
      g.targetId = bin.id;
      g.targetTile = t;
      const a = accessTiles(bin.placement.def, bin.placement.x, bin.placement.z, bin.placement.rot).find((x) => x.kind === 'entrance');
      g.faceDir = ((a?.dir ?? 0) + 2) % 4;
      if (this.routeTo(g, bin.roadTile)) {
        this.setState(g, 'walking');
        return true;
      }
    }
    g.litterDrop = cr.dropAfterMin + Math.floor(this.rng() * (cr.dropAfterMax - cr.dropAfterMin + 1));
    return false;
  }

  /** 抵達垃圾桶：未滿時投入，已滿時留在道路上，然後繼續決策 */
  private disposeAt(g: Guest, p: Placement): void {
    if (g.litter > 0) {
      if (this.cleaning.deposit(p.id)) {
        g.litter = 0;
        g.litterDrop = 0;
        this.emit({ type: 'litter', guest: g, action: 'bin' });
      } else {
        this.think_(g, 'bin-full-drop', '垃圾桶滿了', 'bad');
        this.dropLitter(g, g.tile);
      }
    }
    g.targetId = null;
    g.targetTile = null;
    if (!this.spawningOn) this.leave(g);
    else this.think(g);
  }

  /** 把垃圾留在道路格上（道路以外不放置；超過上限時直接消失） */
  private dropLitter(g: Guest, tile: number): void {
    if (g.litter <= 0) return;
    g.litter = 0;
    g.litterDrop = 0;
    if (this.cleaning.drop(tile)) this.emit({ type: 'litter', guest: g, action: 'drop' });
  }

  /** ServiceSystem 交回遊客（完成、逾時、取消）：回到入口道路格後繼續決策或離園 */
  private onServiceRelease(g: Guest, sv: Service, reason: ServiceRelease, outTile: number): void {
    if (reason === 'timeout') {
      g.avoid.set(sv.id, this.simTime + this.services.rules.avoidCooldown);
      this.penalize(g, 'queue', this.needs.queueGiveUpPenalty, 'queue-giveup', '排隊時間太久，不排了');
    } else if (reason === 'no-money') this.think_(g, 'no-money', '錢不夠了', 'bad');
    if (reason !== 'done') this.emit({ type: 'leave-service', guest: g, placement: sv.placement, reason });
    g.targetId = null;
    g.targetTile = null;
    g.choiceReason = null;
    g.route = [];
    g.routeIndex = 0;
    g.nextTile = -1;
    g.tile = outTile;
    g.waitTime = 0;
    g.waitReason = null;
    const done = !this.spawningOn || reason === 'park-closed';
    if (outTile < 0) {
      // 入口道路已不存在：停在原地等待道路修復（M03 受困機制）
      this.wait(g, 'stranded', done ? 'leave' : 'visit');
      return;
    }
    // M07：攜帶垃圾：先找附近的垃圾桶（閉園時直接帶著離開，途中可能留在地上）
    if (g.litter > 0 && reason === 'done' && !done && this.disposeLitter(g)) return;
    if (g.litter > 0 && g.litterDrop === 0) g.litterDrop = this.cleaning.rules.dropAfterMin;
    if (done) this.leave(g);
    else this.think(g);
  }

  /** 提早離園：滿意度過低，或 M09-B 嚴重暈眩且無法合理恢復 */
  private leaveEarly(g: Guest, reason: 'mood' | 'nausea' = 'mood'): void {
    if (!g.earlyLeave) {
      g.earlyLeave = true;
      g.earlyReason = reason;
      this.stats.earlyLeft++;
      if (reason === 'nausea') {
        this.stats.nauseaLeft++;
        this.think_(g, 'early-leave', PROFILE_THOUGHTS.tooDizzy, 'bad', 0);
      } else this.think_(g, 'early-leave', '不太開心，先回家了', 'bad', 0);
      this.emit({ type: 'early-leave', guest: g, reason });
    }
    this.leave(g);
  }

  // —— M09-C：群組遊客 ——

  /** 啟用群組生成與群組行為（null＝全部單人，M09-B 以前的行為；單元測試的獨立場景預設不啟用） */
  setGroupRules(rules: GroupRules | null): void {
    this.groupRules = rules;
    this.groupSize = rules ? expectedGroupSize(rules) : 1;
  }

  get groupRulesActive(): GroupRules | null {
    return this.groupRules;
  }

  /** 目前園內的群組（2 人以上；單人不建立群組） */
  get groupList(): IterableIterator<GuestGroup> {
    return this.groups.values();
  }

  group(id: number | null): GuestGroup | undefined {
    return id === null ? undefined : this.groups.get(id);
  }

  private groupOf(g: Guest): GuestGroup | undefined {
    return g.groupId === null ? undefined : this.groups.get(g.groupId);
  }

  /** 成員在道路上等待同伴（所在道路已不存在時改為受困等待） */
  private groupIdle(g: Guest, tile = -1): void {
    const a = this.anchor(g);
    if (a < 0) {
      const grp = this.groupOf(g);
      this.wait(g, 'stranded', grp?.departing || !this.spawningOn ? 'leave' : 'visit');
      return;
    }
    g.targetId = null;
    g.targetTile = null;
    g.choiceReason = '等待同伴';
    const routed = tile >= 0 && tile !== a && this.routeTo(g, tile);
    if (!routed) {
      g.route = [];
      g.routeIndex = 0;
      g.nextTile = -1;
      const c = this.center(a);
      // 不在道路格中央（例如剛離開設施）：走回所在道路格中央
      if (Math.abs(g.x - c.x) > 1e-6 || Math.abs(g.z - c.z) > 1e-6) g.route.push({ x: c.x, z: c.z, tile: a });
    }
    this.setState(g, 'group-wait');
    g.moving = false;
  }

  /** 遊樂設施出口外側的道路格（不可通行時 -1） */
  private exitTileOf(p: Placement): number {
    const a = accessTiles(p.def, p.x, p.z, p.rot).find((t) => t.kind === 'exit');
    if (!a || !this.pathfinder.inBounds(a.tile.x, a.tile.z) || !this.pathfinder.isWalkable(a.tile.x, a.tile.z)) return -1;
    return this.pathfinder.index(a.tile.x, a.tile.z);
  }

  /**
   * 群組成員抵達共同目的地：決策時願意參加且目前仍適合的成員各自加入（各自排隊、各自付款）；
   * 其他成員不參加：遊樂設施在出口附近等待，服務設施在入口道路等待（不占用排隊或座位）。
   * 回傳 true＝已處理（等待）；false＝照個人流程加入。
   */
  private groupArrive(g: Guest, p: Placement): boolean {
    const grp = this.groupOf(g);
    if (!grp || grp.target !== p.id) return false;
    let fit = grp.willing.includes(g.id) && !grp.departing && this.spawningOn;
    if (fit && this.rides.isRide(p)) {
      const r = this.rides.get(p.id);
      fit = !!r && !g.visited.includes(p.id) && this.rides.ratings(r).intensity <= g.traits.maxIntensity && this.rides.unavailable(p.id, g) === null;
    }
    if (fit) return false;
    if (this.rides.isRide(p)) {
      this.think_(g, `wait-ride:${p.id}`, g.age === 'child' ? '在出口等家人' : '在出口等同伴', 'info', 120);
      this.groupIdle(g, this.exitTileOf(p));
    } else this.groupIdle(g);
    return true;
  }

  /**
   * 同行移動：回傳移動倍率（0＝本步停下）。
   *  - 一起前往同一目的地（或一起離園）的成員以最慢成員的速度移動；
   *  - 領隊在有成員落後超過 maxGap 時停下等待（每趟最多 leaderWaitMax 秒，不會永久停住）；
   *  - 其他成員與領隊保持 k × spacing 的間距，不完全重疊。
   */
  private travelFactor(g: Guest, dt: number): number {
    const grp = this.groupOf(g);
    if (!grp || !grp.travel) return 1;
    const gr = this.groupRules ?? GROUP_RULES;
    const leader = this.guests.get(grp.leader);
    if (!leader) return 1;
    const together = (m: Guest) => m.state === g.state && m.targetId === g.targetId && m.routeIndex < m.route.length;
    let minSpeed = g.speed;
    let rank = 0;
    let far = false;
    for (const id of grp.members) {
      const m = this.guests.get(id);
      if (!m || !together(m)) continue;
      minSpeed = Math.min(minSpeed, m.speed);
      if (m === g) continue;
      if (g === leader && Math.hypot(m.x - g.x, m.z - g.z) > gr.maxGap) far = true;
      if (m !== leader && id < g.id) rank++;
    }
    if (g === leader) {
      if (far && grp.leaderWait < gr.leaderWaitMax) {
        grp.leaderWait += dt;
        return 0;
      }
    } else if (together(leader) && Math.hypot(leader.x - g.x, leader.z - g.z) < gr.spacing * (rank + 1)) return 0;
    return minSpeed / g.speed;
  }

  /** 每個模擬步：檢查各群組是否需要集合、決策或一起離園（只在條件成立時決策，不逐影格重新選擇） */
  private stepGroups(dt: number): void {
    for (const grp of [...this.groups.values()]) this.tickGroup(grp, dt);
  }

  private tickGroup(grp: GuestGroup, dt: number): void {
    const gr = this.groupRules ?? GROUP_RULES;
    const ms: Guest[] = [];
    for (const id of grp.members) {
      const m = this.guests.get(id);
      if (m) ms.push(m);
    }
    if (ms.length === 0) {
      this.groups.delete(grp.id);
      return;
    }
    let free = 0;
    let busyChild = false;
    let inActivity = 0;
    for (const m of ms) {
      if (m.state === 'group-wait') {
        free++;
        m.groupWaitTime += dt;
      } else {
        if (m.age === 'child') busyChild = true;
        if (RIDE_STATES.has(m.state) || SERVICE_STATES.has(m.state) || m.state === 'visiting') inActivity++;
      }
    }
    if (!this.spawningOn && !grp.departing) {
      grp.departing = true;
      grp.leaveReason = 'closing';
      grp.state = 'leaving';
      grp.travel = false;
      this.emit({ type: 'group-leave', group: grp, reason: 'closing' });
    }
    if (free === ms.length) grp.since = -1;
    else if (free > 0 && grp.since < 0) grp.since = this.simTime;
    if (grp.departing) {
      grp.state = 'leaving';
      if (free === 0) return;
      const waited = grp.since >= 0 ? this.simTime - grp.since : 0;
      if (free === ms.length) {
        if (!this.gathered(grp, ms, gr) && this.regroup(grp, ms, gr)) return;
        this.release(grp, ms);
        return;
      }
      // 閉園（或離園）時等待仍在設施內的成員有上限：之後已空閒的成員先離園；兒童不會被留下
      const cap = grp.leaveReason === 'closing' ? gr.closingGatherMax : gr.gatherMax;
      if (waited > cap && !busyChild) {
        const freeMs = ms.filter((m) => m.state === 'group-wait');
        if (freeMs.some((m) => m.age !== 'child')) this.release(grp, freeMs);
      }
      return;
    }
    if (free < ms.length) {
      grp.state = inActivity > 0 ? (free > 0 || inActivity < ms.length ? 'partial' : 'activity') : free > 0 ? 'waiting' : 'together';
      if (inActivity > 0 && inActivity === ms.length) grp.state = 'activity';
      // 其他成員還在設施內時，等待中的成員若有迫切需求（飢餓、口渴、如廁、嚴重暈眩），先自己去處理再回來（兒童不單獨行動）
      if (free > 0 && inActivity > 0 && this.simTime >= grp.detourCheck) {
        grp.detourCheck = this.simTime + 1;
        for (const m of ms) if (m.state === 'group-wait' && m.age !== 'child' && this.hasPressingNeed(m)) this.detour(m);
      }
      // 等待上限：仍受困（道路不通）的非兒童成員改為單獨行動，避免整組永久卡住
      if (grp.since >= 0 && this.simTime - grp.since > gr.gatherMax) {
        for (const m of ms) if (m.state === 'waiting' && m.age !== 'child') this.splitMember(grp, m);
        grp.since = this.simTime;
      }
      return;
    }
    // 全員空閒
    if (this.simTime < grp.holdUntil) {
      grp.state = 'waiting';
      return;
    }
    if (!this.gathered(grp, ms, gr) && this.regroup(grp, ms, gr)) return;
    this.decideGroup(grp, ms);
  }

  /** 是否有迫切需求（只比較數值，不搜尋設施） */
  private hasPressingNeed(g: Guest): boolean {
    if (g.nausea >= this.nauseaRules.severeAt) return true;
    for (const k of NEED_KEYS) if (g.needs[k] < urgentBelow(this.needs, k)) return true;
    return false;
  }

  /** 迫切需求的個人短暫行動：前往能恢復該需求的設施（完成後回到等待同伴） */
  private detour(g: Guest): void {
    const s = this.survey(g);
    if (!s) return;
    const pool = pressingOf(s);
    if (!pool.length) return;
    this.feedback(g, s);
    const pick = this.pickWeighted(pool);
    if (this.goTo(g, pick)) {
      this.stats.groupDetours++;
      if (pick.rest) this.noteRest(g);
    } else this.groupIdle(g);
  }

  /** 所有成員都在領隊附近 */
  private gathered(grp: GuestGroup, ms: readonly Guest[], gr: GroupRules): boolean {
    const leader = this.guests.get(grp.leader) ?? ms[0];
    return ms.every((m) => Math.hypot(m.x - leader.x, m.z - leader.z) <= gr.gatherRadius);
  }

  /** 集合：離領隊太遠的成員走回領隊所在道路格（共用尋路快取）；回傳 true＝仍在集合中 */
  private regroup(grp: GuestGroup, ms: readonly Guest[], gr: GroupRules): boolean {
    if (grp.regroupAt < 0) {
      grp.regroupAt = this.simTime;
      grp.state = grp.departing ? 'leaving' : 'regrouping';
      this.stats.groupRegroups++;
      const leader = this.guests.get(grp.leader) ?? ms[0];
      const goal = this.anchor(leader);
      for (const m of ms) {
        if (m === leader || goal < 0) continue;
        if (Math.hypot(m.x - leader.x, m.z - leader.z) > gr.gatherRadius) this.groupIdle(m, goal);
      }
      return true;
    }
    if (this.simTime - grp.regroupAt >= gr.regroupMax) return false;
    return ms.some((m) => m.routeIndex < m.route.length);
  }

  /** 全員一起離園（每位成員各自規劃到入口的路線，同行移動保持間距） */
  private release(grp: GuestGroup, ms: readonly Guest[]): void {
    grp.travel = true;
    grp.leaderWait = 0;
    grp.regroupAt = -1;
    for (const m of ms) if (m.state === 'group-wait') this.leave(m, true);
  }

  /** 群組決定一起離園（原因：玩夠了、成員不開心、成員嚴重暈眩） */
  private departGroup(grp: GuestGroup, ms: readonly Guest[], reason: GroupLeaveReason): void {
    grp.departing = true;
    grp.leaveReason = reason;
    grp.state = 'leaving';
    grp.target = null;
    grp.activity = null;
    this.emit({ type: 'group-leave', group: grp, reason });
    this.release(grp, ms);
  }

  /** 成員因不開心／嚴重暈眩提早離園的統計與想法（實際離園由群組一起進行） */
  private markEarlyLeave(g: Guest, reason: EarlyLeaveReason): void {
    if (g.earlyLeave) return;
    g.earlyLeave = true;
    g.earlyReason = reason;
    this.stats.earlyLeft++;
    if (reason === 'nausea') {
      this.stats.nauseaLeft++;
      this.think_(g, 'early-leave', PROFILE_THOUGHTS.tooDizzy, 'bad', 0);
    } else this.think_(g, 'early-leave', '不太開心，先回家了', 'bad', 0);
    this.emit({ type: 'early-leave', guest: g, reason });
  }

  /**
   * 群組決策（全員空閒且已集合時一次）：
   *  1. 成員滿意度過低／嚴重暈眩且無法休息 → 一起提早離園（只有該成員計入提早離園）。
   *  2. 任一成員有迫切需求（飢餓、口渴、如廁、嚴重暈眩休息）→ 全組前往該成員需要的設施（需求優先順序與個人相同）。
   *  3. 多數成員已完成參觀目標 → 一起離園。
   *  4. 其餘：以每位成員的個人選擇權重（偏好、評分、價格、排隊、距離、未體驗）彙整，
   *     依願意參加的比例與群組類型（家庭、情侶重視共同體驗；朋友可部分參加）計分後以固定種子抽選。
   */
  private decideGroup(grp: GuestGroup, ms: Guest[]): void {
    const gr = this.groupRules ?? GROUP_RULES;
    const nc = this.needs;
    const nr = this.nauseaRules;
    grp.regroupAt = -1;
    grp.decisions++;
    this.stats.groupDecisions++;
    for (const m of ms) {
      if (m.satisfaction < nc.earlyLeaveBelow) {
        this.markEarlyLeave(m, 'mood');
        this.departGroup(grp, ms, 'mood');
        return;
      }
    }
    const surveys = new Map<Guest, ChoiceSurvey>();
    for (const m of ms) {
      const s = this.survey(m);
      if (!s) {
        this.wait(m, 'stranded', 'visit');
        return;
      }
      surveys.set(m, s);
      this.feedback(m, s);
    }
    // 嚴重暈眩：長椅暫時全滿就全組原地等一下；沒有長椅或多次找不到 → 一起提早離園
    for (const m of ms) {
      const s = surveys.get(m)!;
      if (s.level !== 'severe' || s.options.some((o) => o.rest)) continue;
      if (s.benchBusy && m.restMisses < nr.restTries) {
        m.restMisses++;
        this.think_(m, 'need-rest', PROFILE_THOUGHTS.needRest, 'bad', 60);
        m.choiceReason = '頭暈，原地休息';
        grp.holdUntil = this.simTime + nr.restWait;
        grp.state = 'waiting';
        return;
      }
      this.markEarlyLeave(m, 'nausea');
      this.departGroup(grp, ms, 'nausea');
      return;
    }
    let needy: Guest | null = null;
    let needyPool: ChoiceOption[] = [];
    let needyScore = Infinity;
    for (const m of ms) {
      const s = surveys.get(m)!;
      const pool = pressingOf(s);
      if (!pool.length) continue;
      // 最迫切的成員：嚴重暈眩優先，其次為最低的迫切需求
      let score = s.level === 'severe' ? -1 : Infinity;
      for (const k of s.urgent) score = Math.min(score, m.needs[k] / Math.max(1, urgentBelow(nc, k)));
      if (score < needyScore) {
        needyScore = score;
        needy = m;
        needyPool = pool;
      }
    }
    let pickId: number;
    let lead: Guest | null = null;
    let leadPick: ChoiceOption | null = null;
    if (needy) {
      leadPick = this.pickWeighted(needyPool);
      pickId = leadPick.p.id;
      lead = needy;
    } else {
      const done = ms.filter((m) => surveys.get(m)!.goalDone).length;
      if (done * 2 >= ms.length) {
        this.departGroup(grp, ms, 'goal');
        return;
      }
      const cands = new Map<number, { members: { member: number; weight: number }[]; service: boolean }>();
      for (const m of ms) {
        const s = surveys.get(m)!;
        let top = 0;
        for (const o of s.options) top = Math.max(top, o.w);
        if (!(top > 0)) continue;
        for (const o of s.options) {
          let c = cands.get(o.p.id);
          if (!c) {
            c = { members: [], service: o.need !== null };
            cands.set(o.p.id, c);
          }
          c.members.push({ member: m.id, weight: o.w / top });
        }
      }
      const scored = scoreGroupCandidates(grp.type, ms.length, [...cands.entries()].map(([id, c]) => ({ id, ...c })), gr);
      if (!scored.length) {
        this.departGroup(grp, ms, 'goal');
        return;
      }
      pickId = this.pickWeighted(scored.map((c) => ({ ...c, w: c.score }))).id;
    }
    // 願意參加的成員：該設施在自己的可行選項內（迫切需求的成員一定參加）
    const willing: number[] = [];
    const own = new Map<Guest, ChoiceOption>();
    for (const m of ms) {
      const o = m === lead ? leadPick! : surveys.get(m)!.options.find((x) => x.p.id === pickId);
      if (o) {
        willing.push(m.id);
        own.set(m, o);
      }
    }
    const p = this.buildings.get(pickId)!;
    const t = this.targetOf(p);
    if (!t) {
      this.departGroup(grp, ms, 'goal');
      return;
    }
    grp.target = pickId;
    grp.activity = p.def.name;
    grp.willing = willing;
    grp.travel = true;
    grp.leaderWait = 0;
    grp.since = -1;
    grp.state = 'together';
    const fallback: ChoiceOption = { p, tile: t.tile, dir: t.dir, w: 0, need: null, clean: 100, rest: false, reason: '' };
    const label = GROUP_TYPE_LABELS[grp.type];
    // 領隊先規劃，成員從相同起點時直接取得快取路線
    const order = [...ms].sort((a, b) => (a.id === grp.leader ? -1 : b.id === grp.leader ? 1 : a.id - b.id));
    for (const m of order) {
      const o = own.get(m);
      const reason = o ? o.reason || null : `陪${label}同伴`;
      if (!this.goTo(m, o ?? fallback, reason)) {
        // 無法抵達（道路網分離）：非兒童成員改為單獨行動；兒童與全組一起離園
        if (m.age === 'child' || m.id === grp.leader) {
          this.departGroup(grp, ms, 'goal');
          return;
        }
        this.splitMember(grp, m);
        this.think(m);
        continue;
      }
      if (o?.rest) this.noteRest(m);
    }
  }

  /** 成員脫離群組（受困或無法抵達）：之後依個人邏輯行動 */
  private splitMember(grp: GuestGroup, m: Guest): void {
    this.stats.groupSplits++;
    this.removeMember(grp, m);
  }

  /** 從群組移除成員（離園、被清除、脫離）：領隊離開時改由其他成員帶隊；只剩一人時解散 */
  private removeMember(grp: GuestGroup, g: Guest): void {
    const i = grp.members.indexOf(g.id);
    if (i >= 0) grp.members.splice(i, 1);
    const w = grp.willing.indexOf(g.id);
    if (w >= 0) grp.willing.splice(w, 1);
    g.groupId = null;
    const rest = grp.members.map((id) => this.guests.get(id)).filter((m): m is Guest => !!m);
    if (rest.length === 0) {
      this.groups.delete(grp.id);
      return;
    }
    if (grp.leader === g.id || !rest.some((m) => m.id === grp.leader)) {
      // 新領隊：成人優先，其次青少年，最後兒童
      const next = rest.find((m) => m.age === 'adult') ?? rest.find((m) => m.age === 'teen') ?? rest[0];
      grp.leader = next.id;
      if (!grp.departing) this.stats.groupLeaderChanges++;
    }
    // 只剩兒童：不會獨自留在園內，一起離園
    if (!grp.departing && !rest.some((m) => m.age !== 'child')) {
      grp.departing = true;
      grp.leaveReason = 'goal';
      grp.state = 'leaving';
      this.emit({ type: 'group-leave', group: grp, reason: 'goal' });
    }
    if (rest.length === 1) {
      // 解散：剩下的一位依個人邏輯（等待中的成員立即繼續；離園中的照常離園）
      const m = rest[0];
      this.groups.delete(grp.id);
      m.groupId = null;
      if (m.state === 'group-wait') {
        if (grp.departing || !this.spawningOn) this.leave(m);
        else this.think(m);
      }
    }
  }

  // —— 需求與滿意度 ——

  /** 每個模擬步：依模擬時間消耗需求（暫停、背景分頁時不呼叫）；每 evalInterval 秒評估一次想法與滿意度 */
  private updateNeeds(g: Guest, dt: number): void {
    const d = this.needs.decay;
    const n = g.needs;
    n.hunger = Math.max(0, n.hunger - d.hunger * dt);
    n.hydration = Math.max(0, n.hydration - d.hydration * dt);
    n.bladder = Math.max(0, n.bladder - d.bladder * dt);
    // 體力只在步行期間消耗；坐在長椅上不消耗
    if (g.moving && (g.state === 'walking' || g.state === 'leaving' || g.state === 'entering')) n.energy = Math.max(0, n.energy - d.energy * dt);
    // 排隊站立也會累（遊樂設施、商店、廁所的隊伍）
    else if (g.state === 'queuing' || g.state === 'service-queue') n.energy = Math.max(0, n.energy - this.needs.queueEnergyDecay * dt);
    // M09-B：暈眩恢復（模擬時間）：搭乘中不恢復；實際坐在長椅上以較快速度恢復（取代一般恢復，不相加）
    if (g.nausea > 0 && g.state !== 'boarding' && g.state !== 'riding' && g.state !== 'exiting-ride') {
      const nr = this.nauseaRules;
      const onBench = g.state === 'service' && g.svcPhase === 'using' && g.svcId !== null && this.services.get(g.svcId)?.spec.kind === 'bench';
      g.nausea = Math.max(0, g.nausea - (onBench ? nr.benchRecover : nr.recover) * dt);
    }
    g.mood.timer -= dt;
    if (g.mood.timer <= 0) {
      g.mood.timer += this.needs.evalInterval;
      this.evaluate(g, this.needs.evalInterval);
    }
  }

  private evaluate(g: Guest, dt: number): void {
    const nc = this.needs;
    const m = g.mood;
    for (const k of NEED_KEYS) {
      const v = g.needs[k];
      if (v < considerBelow(nc, k)) {
        if (!m.lowNoted[k]) {
          m.lowNoted[k] = true;
          this.think_(g, `low:${k}`, NEED_LOW_THOUGHTS[k], 'info');
        }
      } else m.lowNoted[k] = false;
      if (v < urgentBelow(nc, k)) {
        if (m.lowSince[k] < 0) m.lowSince[k] = this.simTime;
        else if (this.simTime - m.lowSince[k] >= nc.lowGrace) {
          // 需求長期不足：持續小幅降低滿意度
          this.adjust(g, -nc.lowPenaltyPerSecond * dt, k);
          this.think_(g, `urgent:${k}`, NEED_URGENT_THOUGHTS[k], 'bad', nc.penaltyCooldown);
        }
      } else m.lowSince[k] = -1;
    }
    // M09-B：明顯／嚴重不適降低滿意度（同一原因共用冷卻，兩段不疊加）
    const nr = this.nauseaRules;
    if (g.nausea >= nr.strongAt) {
      const sev = g.nausea >= nr.severeAt;
      this.penalize(g, 'nausea', sev ? nr.severePenalty : nr.strongPenalty, 'nausea', sev ? PROFILE_THOUGHTS.verySick : PROFILE_THOUGHTS.sick);
    }
    if (g.state === 'waiting') {
      this.adjust(g, -nc.strandedPerSecond * dt, 'stranded');
      this.think_(g, 'stranded', '道路不通，走不了', 'bad', nc.penaltyCooldown);
    } else if (g.state === 'queuing' && g.queueTime >= nc.queueLongAfter) {
      this.penalize(g, 'queue', nc.queuePenalty, 'queue-long', '排隊時間太久');
    }
    // M07：環境清潔（道路上的遊客）：附近垃圾多、垃圾桶已滿時扣分（有冷卻）；乾淨的園區有好心情
    if (g.state === 'walking' || g.state === 'leaving' || g.state === 'choosing' || g.state === 'visiting') {
      const cr = this.cleaning.rules;
      const tx = Math.floor(g.x);
      const tz = Math.floor(g.z);
      const near = this.cleaning.litterAround(tx, tz, cr.litterRadius);
      if (near >= cr.litterNoticeAt) this.penalize(g, 'litter', cr.litterPenalty, 'litter', '地上好多垃圾');
      else if (near === 0 && g.state === 'walking' && (m.cooldown['t:clean'] ?? -Infinity) <= this.simTime && this.cleanliness >= cr.cleanAbove) {
        this.think_(g, 'clean', '這裡很乾淨', 'good', cr.cleanCooldown);
        this.adjust(g, cr.cleanBonus, 'clean');
      }
      if (this.cleaning.fullBinNear(tx, tz, cr.fullBinRadius)) this.penalize(g, 'bin-full', cr.fullBinPenalty, 'bin-full', '垃圾桶滿了');
    }
    // 景觀：周圍景觀樹提供少量滿意度（棵數與每位遊客累計皆有上限）
    if (m.scenery < nc.sceneryCap && g.satisfaction < 100) {
      const trees = this.sceneryAt(g.x, g.z);
      if (trees > 0) {
        const gain = Math.min(nc.sceneryCap - m.scenery, Math.min(trees, nc.sceneryMaxTrees) * nc.sceneryPerTree * dt);
        m.scenery += gain;
        this.adjust(g, gain, 'scenery');
        this.think_(g, 'scenery', '園區景觀很漂亮', 'good', 300);
      }
    }
  }

  /** 調整滿意度（限制 0–100），記錄負面原因的扣除量 */
  private adjust(g: Guest, delta: number, reason: MoodReason): void {
    const before = g.satisfaction;
    g.satisfaction = clamp100(before + delta);
    const d = g.satisfaction - before;
    if (d < 0) g.mood.lost[reason] = (g.mood.lost[reason] ?? 0) - d;
  }

  /** 一次性的負面事件：同一 key 在冷卻期間不重複扣除 */
  private penalize(g: Guest, reason: MoodReason, amount: number, key: string, text: string): void {
    const k = `p:${key}`;
    if ((g.mood.cooldown[k] ?? -Infinity) > this.simTime) return;
    g.mood.cooldown[k] = this.simTime + this.needs.penaltyCooldown;
    this.adjust(g, -amount, reason);
    this.think_(g, key, text, 'bad', 0);
  }

  /** 新增想法（同一想法在冷卻期間不重複新增） */
  private think_(g: Guest, key: string, text: string, tone: Thought['tone'], cooldown = this.needs.thoughtCooldown): void {
    const k = `t:${key}`;
    if ((g.mood.cooldown[k] ?? -Infinity) > this.simTime) return;
    g.mood.cooldown[k] = this.simTime + cooldown;
    g.thoughts.push({ key, text, tone, time: this.simTime });
    while (g.thoughts.length > this.needs.thoughtLimit) g.thoughts.shift();
  }

  /** 位置周圍的景觀樹數量（以格線預先計算；建造變更後重建） */
  sceneryAt(x: number, z: number): number {
    if (this.sceneryDirty) this.rebuildScenery();
    const tx = Math.floor(x);
    const tz = Math.floor(z);
    if (!this.pathfinder.inBounds(tx, tz)) return 0;
    return this.scenery[this.pathfinder.index(tx, tz)];
  }

  private rebuildScenery(): void {
    this.sceneryDirty = false;
    const pf = this.pathfinder;
    const grid = new Uint8Array(pf.width * this.graph.depth);
    const rad = this.needs.sceneryRadius;
    for (const p of this.buildings.all) {
      if (p.def.category !== 'scenery') continue;
      for (let z = p.z - rad; z <= p.z + rad; z++) {
        for (let x = p.x - rad; x <= p.x + rad; x++) {
          if (!pf.inBounds(x, z)) continue;
          const i = pf.index(x, z);
          if (grid[i] < 255) grid[i]++;
        }
      }
    }
    this.scenery = grid;
  }

  /** 返回入口：沿道路到入口內側，再穿過閘道離園 */
  private leave(g: Guest, force = false): void {
    // M09-C：群組成員不單獨離園：先等待同伴，全員集合後一起離園（已開始一起離園的成員照常前進）
    if (!force) {
      const grp = this.groupOf(g);
      if (grp && !(grp.departing && grp.travel)) {
        this.groupIdle(g);
        return;
      }
    }
    g.targetId = null;
    g.targetTile = null;
    g.choiceReason = g.earlyLeave ? '提早離園' : '返回入口';
    const a = this.anchor(g);
    if (a < 0) {
      this.wait(g, 'stranded', 'leave');
      return;
    }
    const from = this.pathfinder.coord(a);
    let best = -1;
    let bestD = Infinity;
    for (let x = this.entrance.x0; x <= this.entrance.x1; x++) {
      const t = { x, z: this.entrance.z0 };
      if (!this.pathfinder.canReach(from, t)) continue;
      const d = Math.abs(t.x - from.x) + Math.abs(t.z - from.z);
      if (d < bestD) {
        bestD = d;
        best = this.pathfinder.index(t.x, t.z);
      }
    }
    if (best < 0 || !this.routeTo(g, best)) {
      this.wait(g, 'no-route', 'leave');
      return;
    }
    g.exiting = false;
    this.setState(g, 'leaving');
  }

  private startExit(g: Guest): void {
    const tx = this.pathfinder.coord(g.tile).x;
    // 最接近目前入口格的閘道通道
    let lane = this.laneX(0);
    for (let i = 0; i < GATE_LANES.length; i++) if (Math.abs(this.laneX(i) - (tx + 0.5)) < Math.abs(lane - (tx + 0.5))) lane = this.laneX(i);
    g.route = [
      { x: lane, z: this.entrance.z0 + 0.6, tile: -1 },
      { x: lane, z: this.entrance.z1 + 1 + GATE_OUTSIDE, tile: -1 },
    ];
    g.routeIndex = 0;
    g.nextTile = -1;
    g.exiting = true;
  }

  private wait(g: Guest, reason: WaitReason, purpose: 'visit' | 'leave'): void {
    if (g.state !== 'waiting') {
      this.setState(g, 'waiting');
      g.waitTime = 0;
    }
    g.waitReason = reason;
    g.waitPurpose = purpose;
    g.waitRevision = this.graph.revision;
    g.targetId = null;
    g.targetTile = null;
    // 找不到路：回到所在道路格中央等待；道路已拆除：原地停下
    const a = this.anchor(g);
    g.route = [];
    g.routeIndex = 0;
    if (a >= 0) {
      const c = this.center(a);
      g.route.push({ x: c.x, z: c.z, tile: a });
    }
    g.nextTile = -1;
  }

  private despawn(g: Guest, reason: DespawnReason): void {
    if (!this.guests.delete(g.id)) return;
    this.queued.delete(g.id);
    // 同步清除排隊、座位、服務位置等設施紀錄
    this.rides.forget(g);
    this.services.forget(g);
    g.exitFrom = null;
    // M09-C：群組成員離開（領隊改由其他成員擔任；群組參照不會阻擋離園）
    const grp = this.groupOf(g);
    if (grp) this.removeMember(grp, g);
    if (reason === 'left') this.stats.left++;
    else if (reason === 'timeout') this.stats.timedOut++;
    else if (reason === 'evacuated') this.stats.evacuated++;
    else this.stats.blocked++;
    this.emit({ type: 'despawn', guest: g, reason });
  }

  // —— 道路／設施變更 ——

  /** 移動中路線失效：重新尋路，失敗則改選其他設施、離園或等待 */
  private replan(g: Guest): void {
    this.stats.replans++;
    if (g.state === 'walking') {
      if (this.targetStillValid(g) && this.routeTo(g, this.pathfinder.index(g.targetTile!.x, g.targetTile!.z))) return;
      this.choose(g);
    } else if (g.state === 'leaving' && !g.exiting) {
      this.leave(g, true);
    } else if (g.state === 'group-wait') {
      // 等待位置的道路被拆除：停在原地（所在道路也不存在時受困等待）
      this.groupIdle(g);
    } else if (g.state === 'waiting') {
      this.wait(g, this.anchor(g) < 0 ? 'stranded' : 'no-route', g.waitPurpose);
    }
  }

  private validate(g: Guest): void {
    switch (g.state) {
      case 'walking':
        if (!this.targetStillValid(g)) this.choose(g);
        else if (!this.routeValid(g)) this.replan(g);
        break;
      case 'leaving':
        if (!g.exiting && !this.routeValid(g)) this.replan(g);
        break;
      case 'group-wait':
        if (this.anchor(g) < 0 || !this.routeValid(g)) this.groupIdle(g);
        break;
      case 'visiting':
        if (!this.targetStillValid(g)) this.think(g);
        else if (this.anchor(g) < 0) this.wait(g, 'stranded', 'visit');
        break;
      case 'waiting':
        if (g.waitRevision === this.graph.revision) break;
        if (this.anchor(g) < 0 && g.exitFrom !== null) {
          // 站在設施邊緣：出入口道路恢復後由該處踏上道路
          const t = this.services.get(g.exitFrom) ? this.services.resume(g) : this.rides.resume(g);
          if (t === -2) break;
          if (t < 0) {
            // 所在位置（例如入口前的排隊道路格）被其他建築占用：無法恢復，清除
            const here = this.tileAt(g);
            const occ = here ? this.buildings.occupantAt(here.x, here.z) : undefined;
            if (occ && !occ.def.isPath && occ.id !== g.exitFrom) this.despawn(g, 'blocked');
            else g.waitRevision = this.graph.revision;
            break;
          }
          g.tile = t;
        }
        if (this.anchor(g) < 0) {
          // 所在位置已被建築占用：無法恢復，清除
          const t = this.tileAt(g);
          const occ = t ? this.buildings.occupantAt(t.x, t.z) : undefined;
          if (occ && !occ.def.isPath) this.despawn(g, 'blocked');
          else g.waitRevision = this.graph.revision;
          break;
        }
        if (g.waitPurpose === 'leave' || !this.spawningOn) this.leave(g);
        else this.choose(g);
        break;
      default:
        break;
    }
  }

  private targetStillValid(g: Guest): boolean {
    if (g.targetId === null || !g.targetTile) return false;
    const p = this.buildings.get(g.targetId);
    const t = p ? this.targetOf(p) : null;
    if (p && this.rides.isRide(p)) {
      const r = this.rides.get(p.id);
      if (!r || !this.rides.accepting(r)) return false;
    }
    if (p && this.services.isService(p)) {
      const sv = this.services.get(p.id);
      if (!sv || !this.services.accepting(sv)) return false;
    }
    return !!t && t.tile.x === g.targetTile.x && t.tile.z === g.targetTile.z;
  }

  /** 剩餘路線的道路格是否都仍可行走 */
  private routeValid(g: Guest): boolean {
    for (let i = g.routeIndex; i < g.route.length; i++) {
      const t = g.route[i].tile;
      if (t >= 0 && !this.pathfinder.isWalkableIndex(t)) return false;
    }
    return true;
  }

  // —— 路徑 ——

  /** 規劃起點：正在前往且仍存在的格，否則為最後所在的格；兩者都被拆除時為 -1（受困） */
  private anchor(g: Guest): number {
    if (g.nextTile >= 0 && this.pathfinder.isWalkableIndex(g.nextTile)) return g.nextTile;
    if (g.tile >= 0 && this.pathfinder.isWalkableIndex(g.tile)) return g.tile;
    return -1;
  }

  private routeTo(g: Guest, goal: number): boolean {
    const a = this.anchor(g);
    if (a < 0) return false;
    const path = this.pathfinder.find(this.pathfinder.coord(a), this.pathfinder.coord(goal));
    if (!path) return false;
    const route: Waypoint[] = [];
    const c = this.center(a);
    if (Math.abs(g.x - c.x) > 1e-6 || Math.abs(g.z - c.z) > 1e-6) route.push({ x: c.x, z: c.z, tile: a });
    for (let k = 1; k < path.length; k++) {
      const i = this.pathfinder.index(path[k].x, path[k].z);
      const p = this.center(i);
      route.push({ x: p.x, z: p.z, tile: i });
    }
    g.route = route;
    g.routeIndex = 0;
    g.nextTile = -1;
    return true;
  }

  private center(i: number): { x: number; z: number } {
    const t = this.pathfinder.coord(i);
    return { x: t.x + 0.5, z: t.z + 0.5 };
  }

  private tileAt(g: Guest): TileCoord | null {
    const x = Math.floor(g.x);
    const z = Math.floor(g.z);
    return this.pathfinder.inBounds(x, z) ? { x, z } : null;
  }

  // —— 設施 ——

  /** 可參觀的設施（有入口、需要道路連接者：遊樂設施、餐飲、廁所、長椅） */
  private visitables(): Placement[] {
    const out: Placement[] = [];
    for (const p of this.buildings.all) if (isVisitable(p.def)) out.push(p);
    return out;
  }

  /** 設施入口所連接的道路格與入口朝外方向 */
  targetOf(p: Placement): { tile: TileCoord; dir: number } | null {
    // M11：有專用排隊道的遊樂設施以排隊入口（排隊道末端相鄰的公共道路）為目的地
    const r = this.rides.get(p.id);
    if (r && r.queueLine.length) return r.queueEntry;
    const a = accessTiles(p.def, p.x, p.z, p.rot).find((t) => t.kind === 'entrance');
    return a ? { tile: a.tile, dir: a.dir } : null;
  }

  private emit(e: GuestEvent): void {
    for (const l of this.listeners) l(e);
  }
}

const clamp100 = (v: number) => Math.min(100, Math.max(0, v));

/** 決策候選（遊樂設施、服務設施或參觀） */
interface ChoiceOption {
  p: Placement;
  tile: TileCoord;
  dir: number;
  w: number;
  need: NeedKey | null;
  clean: number;
  rest: boolean;
  reason: string;
}

/** 決策時點的調查結果（個人與群組決策共用） */
interface ChoiceSurvey {
  options: ChoiceOption[];
  low: Set<NeedKey>;
  urgent: Set<NeedKey>;
  level: NauseaLevel;
  blocked: Map<NeedKey, 'price' | 'busy'>;
  ridePrice: Placement | null;
  tooIntense: Placement | null;
  benchBusy: boolean;
  goalDone: boolean;
}

/** 迫切選項：能恢復迫切需求的服務設施，或嚴重不適時的長椅 */
function pressingOf(s: ChoiceSurvey): ChoiceOption[] {
  return s.options.filter((o) => (o.need !== null && s.urgent.has(o.need)) || (o.rest && s.level === 'severe'));
}



/** 能恢復該需求的商品名稱（價格過高的想法） */
function itemOf(need: NeedKey): string {
  for (const spec of Object.values(SERVICE_SPECS)) if (spec.need === need) return spec.item;
  return '設施';
}
