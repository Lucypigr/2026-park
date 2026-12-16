import { accessTiles } from '../build/footprint';
import type { ParkBuildings, Placement } from '../build/ParkBuildings';
import type { Waypoint } from '../guests/Guest';
import type { Pathfinder } from '../guests/Pathfinder';
import type { RideSystem } from '../rides/RideSystem';
import type { ServiceSystem } from '../services/ServiceSystem';
import type { CleaningSystem } from './CleaningSystem';
import { PRIORITY, STAFF_KINDS, STAFF_RULES, type StaffKind, type StaffRules, type StaffState, type TaskKind } from './staffConfig';

/** 清潔任務（由目前環境資料即時產生；占用只保存在記憶體，不存檔） */
export interface StaffTask {
  readonly kind: TaskKind;
  /** 垃圾編號／垃圾桶設施編號／廁所設施編號 */
  readonly targetId: number;
  /** 工作地點（道路格索引） */
  readonly tile: number;
  readonly priority: number;
  /** 唯一鍵：同一任務只能由一名員工占用 */
  readonly key: string;
  /** 工作時面向（0 北、1 東、2 南、3 西；-1＝不轉向） */
  readonly face: number;
  /** 同優先序的次要排序（維修技師：耐久度，越低越優先；清潔人員：0） */
  readonly rank: number;
}

/**
 * 員工資料（不含 Three.js 物件）。聘僱資料（編號、種類、休息室、薪資、工作數）隨存檔保存；
 * 場景資料（位置、路線、狀態、任務）只在營業中存在，閉園時清除。
 */
export interface Staff {
  readonly id: number;
  readonly kind: StaffKind;
  /** 所屬員工休息室（設施編號） */
  roomId: number;
  readonly wage: number;
  /** 移動速度（格／模擬秒） */
  readonly speed: number;
  /** 今日／累計完成工作數 */
  jobsToday: number;
  jobsTotal: number;
  // —— 場景（營業中） ——
  onDuty: boolean;
  x: number;
  z: number;
  prevX: number;
  prevZ: number;
  tile: number;
  nextTile: number;
  route: Waypoint[];
  routeIndex: number;
  state: StaffState;
  task: StaffTask | null;
  /** 工作進度（秒）與等待廁所清空的時間 */
  workTime: number;
  waitTime: number;
  /** 待命／返回中下一次尋找工作的倒數 */
  decideTimer: number;
  moving: boolean;
  /** 所在道路已拆除或休息室未連接道路：原地待命，道路變更後重試 */
  stranded: boolean;
  faceDir: number;
  /** 外觀種子與道路側偏移（視圖用） */
  readonly look: number;
  readonly lane: number;
  // 與遊客視圖共用的欄位（員工不搭乘、不使用服務設施）
  readonly inside: false;
  readonly rideId: null;
  readonly exitFrom: null;
  readonly svcId: null;
}

export type StaffResult = { ok: true; staff?: Staff } | { ok: false; reason: string };

/** 存檔資料（不含即時位置、路線與任務占用） */
export interface StaffSave {
  readonly id: number;
  readonly kind: StaffKind;
  readonly roomId: number;
  readonly jobsToday: number;
  readonly jobsTotal: number;
}

const WORK_STATE: Record<TaskKind, StaffState> = { litter: 'cleaning', bin: 'emptying-bin', restroom: 'cleaning-restroom', ride: 'servicing' };
const DIRS = [
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0],
] as const;

/**
 * 員工管理與清潔人員自主行為（不依賴 Three.js，與遊客同一固定步長）。
 *  - 聘僱／解僱／休息室分配只在準備中與結算時（`manageable`）；每座休息室最多 roomCapacity 人。
 *  - 營業中：員工從所屬休息室門口開始，依優先序尋找工作（嚴重髒污廁所 → 已滿垃圾桶 → 道路垃圾 → 接近滿載垃圾桶／一般髒污廁所），
 *    同優先序依道路距離（BFS，只走可行走道路，不可抵達者排除）；路線以 A* 規劃。
 *  - 同一任務只能由一名員工占用；完成後立即更新環境資料並釋放占用。目標消失、道路拆除時釋放並重新決策。
 *  - 沒有工作時返回休息室待命，每 decideInterval 秒重新尋找（不逐影格搜尋）。
 *  - 閉園：取消所有工作、釋放占用與廁所暫停，員工離開場景；聘僱資料保留。
 */
export class StaffSystem {
  readonly rules: StaffRules;
  private readonly buildings: ParkBuildings;
  private readonly pf: Pathfinder;
  private readonly cleaning: CleaningSystem;
  private readonly services: ServiceSystem;
  private readonly rideSys: RideSystem | null;
  private readonly staff = new Map<number, Staff>();
  /** 任務鍵 → 占用的員工編號 */
  private readonly reserved = new Map<string, number>();
  private nextId = 1;
  private duty = false;
  private manage = true;
  private dist = new Int32Array(0);
  private queue = new Int32Array(0);
  private readonly jobListeners = new Set<(s: Staff, t: StaffTask) => void>();
  private rev = 0;

  constructor(
    buildings: ParkBuildings,
    pathfinder: Pathfinder,
    cleaning: CleaningSystem,
    services: ServiceSystem,
    rules: StaffRules = STAFF_RULES,
    rides: RideSystem | null = null,
  ) {
    this.buildings = buildings;
    this.pf = pathfinder;
    this.cleaning = cleaning;
    this.services = services;
    this.rules = rules;
    this.rideSys = rides;
  }

  // —— 查詢 ——

  get count(): number {
    return this.staff.size;
  }

  get all(): IterableIterator<Staff> {
    return this.staff.values();
  }

  get(id: number): Staff | undefined {
    return this.staff.get(id);
  }

  get onDuty(): boolean {
    return this.duty;
  }

  /** 是否可聘僱／解僱／分配（準備中或結算） */
  get manageable(): boolean {
    return this.manage;
  }

  get nextStaffId(): number {
    return this.nextId;
  }

  /** 名單變更計數（UI 以此判斷是否重建清單） */
  get revision(): number {
    return this.rev;
  }

  /** 每日薪資總額（目前名單） */
  get dailyWages(): number {
    let s = 0;
    for (const m of this.staff.values()) s += m.wage;
    return s;
  }

  /** 依職業的人數與每日薪資（目前名單） */
  roster(): Record<StaffKind, { count: number; wages: number }> {
    const out = { janitor: { count: 0, wages: 0 }, mechanic: { count: 0, wages: 0 } };
    for (const m of this.staff.values()) {
      out[m.kind].count++;
      out[m.kind].wages += m.wage;
    }
    return out;
  }

  countOf(kind: StaffKind): number {
    let n = 0;
    for (const m of this.staff.values()) if (m.kind === kind) n++;
    return n;
  }

  /** 員工休息室（依編號） */
  rooms(): Placement[] {
    return [...this.buildings.all].filter((p) => p.def.role === 'staff-room').sort((a, b) => a.id - b.id);
  }

  members(roomId: number): number {
    let n = 0;
    for (const m of this.staff.values()) if (m.roomId === roomId) n++;
    return n;
  }

  /** 休息室門口道路格索引（不在地圖內為 -1） */
  doorTile(room: Placement): number {
    const a = accessTiles(room.def, room.x, room.z, room.rot).find((t) => t.kind === 'entrance');
    return a && this.pf.inBounds(a.tile.x, a.tile.z) ? this.pf.index(a.tile.x, a.tile.z) : -1;
  }

  /** 有空位的休息室（優先門口可行走、人數最少、編號最小） */
  vacantRoom(): Placement | null {
    let best: Placement | null = null;
    let bestKey = Infinity;
    for (const r of this.rooms()) {
      const n = this.members(r.id);
      if (n >= this.rules.roomCapacity) continue;
      const door = this.doorTile(r);
      const key = (door >= 0 && this.pf.isWalkableIndex(door) ? 0 : 100) + n;
      if (key < bestKey) {
        bestKey = key;
        best = r;
      }
    }
    return best;
  }

  /** 不能聘僱的原因（null＝可以） */
  hireBlocked(): string | null {
    if (!this.manage) return '只能在準備中或結算時聘僱員工';
    if (this.staff.size >= this.rules.maxStaff) return `員工已達上限 ${this.rules.maxStaff} 人（清潔人員與維修技師合計）`;
    if (this.rooms().length === 0) return '需要先建造員工休息室';
    if (!this.vacantRoom()) return `員工休息室已滿（每座最多 ${this.rules.roomCapacity} 人）`;
    return null;
  }

  /** 拆除員工休息室的限制：有員工隸屬時不得拆除 */
  removeLockReason(p: Placement): string | null {
    if (p.def.role !== 'staff-room') return null;
    const n = this.members(p.id);
    return n > 0 ? `${p.def.name}仍有 ${n} 名員工隸屬，請先解僱或分配到其他休息室` : null;
  }

  // —— 管理 ——

  /** 由 ParkOps 依營運階段設定（準備中、結算可管理） */
  setManageable(on: boolean): void {
    this.manage = on;
  }

  hire(kind: StaffKind = 'janitor', roomId?: number): StaffResult {
    const why = this.hireBlocked();
    if (why) return { ok: false, reason: why };
    let room: Placement | null | undefined;
    if (roomId !== undefined) {
      room = this.buildings.get(roomId);
      if (!room || room.def.role !== 'staff-room') return { ok: false, reason: '找不到員工休息室' };
      if (this.members(room.id) >= this.rules.roomCapacity) return { ok: false, reason: `${room.def.name}已滿（最多 ${this.rules.roomCapacity} 人）` };
    } else room = this.vacantRoom();
    if (!room) return { ok: false, reason: '員工休息室已滿' };
    const s = this.create(this.nextId++, kind, room.id, 0, 0);
    this.staff.set(s.id, s);
    this.rev++;
    return { ok: true, staff: s };
  }

  fire(id: number): StaffResult {
    if (!this.manage) return { ok: false, reason: '只能在準備中或結算時解僱員工' };
    const s = this.staff.get(id);
    if (!s) return { ok: false, reason: '找不到員工' };
    this.offDuty(s);
    this.staff.delete(id);
    this.rev++;
    return { ok: true };
  }

  assign(id: number, roomId: number): StaffResult {
    if (!this.manage) return { ok: false, reason: '只能在準備中或結算時分配休息室' };
    const s = this.staff.get(id);
    const room = this.buildings.get(roomId);
    if (!s) return { ok: false, reason: '找不到員工' };
    if (!room || room.def.role !== 'staff-room') return { ok: false, reason: '找不到員工休息室' };
    if (s.roomId === roomId) return { ok: true, staff: s };
    if (this.members(roomId) >= this.rules.roomCapacity) return { ok: false, reason: `${room.def.name} #${room.id} 已滿（最多 ${this.rules.roomCapacity} 人）` };
    s.roomId = roomId;
    this.rev++;
    return { ok: true, staff: s };
  }

  // —— 存檔 ——

  snapshot(): { nextId: number; members: StaffSave[] } {
    return {
      nextId: this.nextId,
      members: [...this.staff.values()].sort((a, b) => a.id - b.id).map((s) => ({ id: s.id, kind: s.kind, roomId: s.roomId, jobsToday: s.jobsToday, jobsTotal: s.jobsTotal })),
    };
  }

  /** 讀檔／新遊戲：取代名單（已驗證）；員工不在場景中 */
  restore(members: readonly StaffSave[], nextId: number): void {
    this.clear();
    for (const m of members) this.staff.set(m.id, this.create(m.id, m.kind, m.roomId, m.jobsToday, m.jobsTotal));
    this.nextId = nextId;
    this.rev++;
  }

  clear(): void {
    for (const s of this.staff.values()) this.offDuty(s);
    this.staff.clear();
    this.reserved.clear();
    this.duty = false;
    this.nextId = 1;
    this.rev++;
  }

  // —— 上下班 ——

  /** 開園：從所屬休息室門口開始工作（今日工作數歸零）；閉園：取消工作、釋放占用並離開場景 */
  setOnDuty(on: boolean): void {
    if (this.duty === on) return;
    this.duty = on;
    let k = 0;
    for (const s of this.staff.values()) {
      if (on) {
        s.jobsToday = 0;
        this.spawn(s, k++);
      } else this.offDuty(s);
    }
    if (!on) this.reserved.clear();
    this.rev++;
  }

  private spawn(s: Staff, k: number): void {
    const room = this.buildings.get(s.roomId);
    s.onDuty = true;
    s.task = null;
    s.route = [];
    s.routeIndex = 0;
    s.nextTile = -1;
    s.workTime = 0;
    s.waitTime = 0;
    s.state = 'idle';
    s.moving = false;
    // 錯開第一次尋找工作的時間
    s.decideTimer = (k % 10) * 0.1;
    const door = room ? this.doorTile(room) : -1;
    if (door >= 0 && this.pf.isWalkableIndex(door)) {
      const c = this.center(door);
      s.x = s.prevX = c.x;
      s.z = s.prevZ = c.z;
      s.tile = door;
      s.stranded = false;
    } else {
      // 休息室未連接道路：停在休息室前等待道路
      const e = room ? this.roomEdge(room) : { x: 0.5, z: 0.5 };
      s.x = s.prevX = e.x;
      s.z = s.prevZ = e.z;
      s.tile = -1;
      s.stranded = true;
    }
  }

  private offDuty(s: Staff): void {
    this.cancel(s);
    s.onDuty = false;
    s.route = [];
    s.routeIndex = 0;
    s.nextTile = -1;
    s.state = 'idle';
    s.moving = false;
    s.stranded = false;
  }

  // —— 任務 ——

  /** 目前所有工作（未過濾占用與可達性）；指定職業時只列出該職業負責的工作 */
  tasks(kind?: StaffKind): StaffTask[] {
    if (kind === 'mechanic') return this.rideTasks();
    const out: StaffTask[] = [];
    const cr = this.cleaning.rules;
    for (const sv of this.services.restrooms()) {
      if (sv.clean >= cr.restroomTaskBelow) continue;
      const tile = this.roadIndex(sv.roadTile.x, sv.roadTile.z);
      if (tile < 0) continue;
      const face = (accessTiles(sv.placement.def, sv.placement.x, sv.placement.z, sv.placement.rot).find((t) => t.kind === 'entrance')?.dir ?? 0) + 2;
      out.push({ kind: 'restroom', targetId: sv.id, tile, priority: sv.clean < cr.restroomSevereBelow ? PRIORITY.severeRestroom : PRIORITY.soon, key: `restroom:${sv.id}`, face: face % 4, rank: 0 });
    }
    for (const b of this.cleaning.allBins) {
      if (b.roadTile < 0) continue;
      const full = this.cleaning.isFull(b);
      if (!full && b.fill < cr.binCapacity * cr.binNearFull) continue;
      const face = (accessTiles(b.placement.def, b.placement.x, b.placement.z, b.placement.rot).find((t) => t.kind === 'entrance')?.dir ?? 0) + 2;
      out.push({ kind: 'bin', targetId: b.id, tile: b.roadTile, priority: full ? PRIORITY.fullBin : PRIORITY.soon, key: `bin:${b.id}`, face: face % 4, rank: 0 });
    }
    for (const l of this.cleaning.litter) out.push({ kind: 'litter', targetId: l.id, tile: l.tile, priority: PRIORITY.litter, key: `litter:${l.id}`, face: -1, rank: 0 });
    if (kind === undefined) out.push(...this.rideTasks());
    return out;
  }

  /** M07-B 維修技師的工作：1 故障 → 2 玩家安排保養 → 3 耐久度 ≤ 65%；工作地點為設施入口外的道路格 */
  private rideTasks(): StaffTask[] {
    const out: StaffTask[] = [];
    if (!this.rideSys) return out;
    for (const r of this.rideSys.all) {
      const pr = this.rideSys.servicePriority(r);
      if (pr === null) continue;
      const tile = this.rideTile(r.placement);
      if (tile < 0) continue;
      const a = this.rideAccess(r.placement);
      out.push({ kind: 'ride', targetId: r.id, tile, priority: pr, key: `ride:${r.id}`, face: ((a?.dir ?? 0) + 2) % 4, rank: Math.round(r.durability) });
    }
    return out;
  }

  /** 遊樂設施入口外的道路格索引（不在地圖內為 -1） */
  private rideTile(p: Placement): number {
    const a = this.rideAccess(p);
    return a ? this.roadIndex(a.tile.x, a.tile.z) : -1;
  }

  /** 技師工作位置：設施入口外的道路；M11 入口外是專用排隊道路（不是公共道路）時改在出口外 */
  private rideAccess(p: Placement): ReturnType<typeof accessTiles>[number] | undefined {
    const all = accessTiles(p.def, p.x, p.z, p.rot);
    const ent = all.find((t) => t.kind === 'entrance');
    if (ent && this.buildings.occupantAt(ent.tile.x, ent.tile.z)?.def.queue) return all.find((t) => t.kind === 'exit') ?? ent;
    return ent;
  }

  /** 待處理（尚未完成）的工作數；指定職業時只計該職業的工作 */
  pendingFor(kind?: StaffKind): number {
    return this.tasks(kind).length;
  }

  /** 待處理（尚未完成）的清潔任務數 */
  get pendingTasks(): number {
    return this.tasks('janitor').length;
  }

  /** 任務占用者（測試與 UI 用） */
  reservedBy(key: string): number | null {
    return this.reserved.get(key) ?? null;
  }

  /** 任務是否仍有效（目標存在、仍需處理、工作地點仍為道路） */
  private valid(t: StaffTask, s: Staff): boolean {
    if (!this.pf.isWalkableIndex(t.tile)) return false;
    if (t.kind === 'litter') return !!this.cleaning.getLitter(t.targetId);
    if (t.kind === 'bin') {
      const b = this.cleaning.bin(t.targetId);
      return !!b && b.fill > 0 && b.roadTile === t.tile;
    }
    if (t.kind === 'ride') {
      const r = this.rideSys?.get(t.targetId);
      if (!r || this.rideTile(r.placement) !== t.tile) return false;
      // 已在處理中（自己持有暫停）時仍有效
      return this.rideSys!.servicePriority(r) !== null || (s.task === t && r.service?.staffId === s.id);
    }
    const sv = this.services.get(t.targetId);
    if (!sv || sv.spec.kind !== 'restroom') return false;
    // 已在清潔中（自己持有暫停）時仍有效
    return (sv.clean < this.cleaning.rules.restroomTaskBelow || (s.task === t && s.state === 'cleaning-restroom')) && this.roadIndex(sv.roadTile.x, sv.roadTile.z) === t.tile;
  }

  private cancel(s: Staff): void {
    const t = s.task;
    if (!t) return;
    if (t.kind === 'restroom' && s.state === 'cleaning-restroom') this.services.setCleanHold(t.targetId, false);
    // 未完成的保養／維修：不扣費，設施依原營運條件恢復接待
    if (t.kind === 'ride') this.rideSys?.endService(t.targetId, s.id);
    if (this.reserved.get(t.key) === s.id) this.reserved.delete(t.key);
    s.task = null;
    s.workTime = 0;
    s.waitTime = 0;
  }

  /** 尋找工作：優先序 → 道路距離；沒有工作時返回休息室 */
  private decide(s: Staff): void {
    s.decideTimer = this.rules.decideInterval;
    const a = this.anchor(s);
    if (a < 0) {
      s.stranded = true;
      s.state = 'idle';
      s.route = [];
      s.routeIndex = 0;
      return;
    }
    s.stranded = false;
    const dist = this.bfs(a);
    let best: StaffTask | null = null;
    let bestD = 0;
    for (const t of this.tasks(s.kind)) {
      const owner = this.reserved.get(t.key);
      if (owner !== undefined && owner !== s.id) continue;
      const d = dist[t.tile];
      if (d < 0) continue;
      // 優先序 → 次要排序（技師：耐久度較低者）→ 道路距離 → 任務鍵
      if (
        !best ||
        t.priority < best.priority ||
        (t.priority === best.priority && (t.rank < best.rank || (t.rank === best.rank && (d < bestD || (d === bestD && t.key < best.key)))))
      ) {
        best = t;
        bestD = d;
      }
    }
    if (best) {
      if (s.task && s.task.key !== best.key) this.cancel(s);
      this.reserved.set(best.key, s.id);
      s.task = best;
      if (a === best.tile && this.atCenter(s, a)) {
        this.startWork(s);
        return;
      }
      if (!this.routeTo(s, best.tile)) {
        this.cancel(s);
        this.goHome(s);
        return;
      }
      s.state = 'walking';
      return;
    }
    this.cancel(s);
    this.goHome(s);
  }

  private goHome(s: Staff): void {
    const room = this.buildings.get(s.roomId);
    const door = room ? this.doorTile(room) : -1;
    const a = this.anchor(s);
    if (door < 0 || a < 0 || !this.pf.isWalkableIndex(door) || (a === door && this.atCenter(s, a))) {
      s.state = 'idle';
      s.route = [];
      s.routeIndex = 0;
      if (room) s.faceDir = ((accessTiles(room.def, room.x, room.z, room.rot).find((t) => t.kind === 'entrance')?.dir ?? 0) + 2) % 4;
      return;
    }
    if (s.state === 'returning' && s.routeIndex < s.route.length) return;
    if (this.routeTo(s, door)) s.state = 'returning';
    else {
      s.state = 'idle';
      s.route = [];
      s.routeIndex = 0;
    }
  }

  private startWork(s: Staff): void {
    const t = s.task!;
    s.state = WORK_STATE[t.kind];
    s.workTime = 0;
    s.waitTime = 0;
    s.route = [];
    s.routeIndex = 0;
    s.moving = false;
    if (t.face >= 0) s.faceDir = t.face;
    // 廁所：暫停接受新遊客，使用中與已排隊的遊客先完成
    if (t.kind === 'restroom') this.services.setCleanHold(t.targetId, true);
    // 遊樂設施：暫停新登乘、未付款排隊者離開，已付款乘客完成本輪後才開始保養／維修
    if (t.kind === 'ride' && !this.rideSys?.beginService(t.targetId, s.id)) {
      if (this.reserved.get(t.key) === s.id) this.reserved.delete(t.key);
      s.task = null;
      s.state = 'idle';
      s.decideTimer = this.rules.decideInterval;
    }
  }

  private finish(s: Staff): void {
    const t = s.task!;
    if (t.kind === 'litter') this.cleaning.remove(t.targetId);
    else if (t.kind === 'bin') this.cleaning.empty(t.targetId);
    else if (t.kind === 'restroom') this.services.cleaned(t.targetId);
    // 遊樂設施：完成與扣費已由 RideSystem.tickService 處理
    s.jobsToday++;
    s.jobsTotal++;
    this.reserved.delete(t.key);
    s.task = null;
    s.workTime = 0;
    s.waitTime = 0;
    for (const l of this.jobListeners) l(s, t);
    this.decide(s);
  }

  onJob(fn: (s: Staff, t: StaffTask) => void): () => void {
    this.jobListeners.add(fn);
    return () => this.jobListeners.delete(fn);
  }

  // —— 模擬 ——

  step(dt: number): void {
    if (!this.duty) return;
    for (const s of this.staff.values()) {
      if (!s.onDuty) continue;
      s.prevX = s.x;
      s.prevZ = s.z;
      this.update(s, dt);
    }
  }

  private update(s: Staff, dt: number): void {
    switch (s.state) {
      case 'idle':
        s.moving = false;
        s.decideTimer -= dt;
        if (s.decideTimer <= 0) {
          if (s.stranded && s.tile < 0) this.tryLeaveRoom(s);
          else this.decide(s);
        }
        break;
      case 'returning':
        if (this.move(s, dt) && s.state === 'returning') {
          s.state = 'idle';
          this.goHome(s);
        }
        s.decideTimer -= dt;
        if (s.decideTimer <= 0 && s.state === 'returning') this.decide(s);
        break;
      case 'walking': {
        const t = s.task;
        if (!t || !this.valid(t, s)) {
          this.cancel(s);
          this.decide(s);
          break;
        }
        // 維修技師前往較低優先的工作時，每 decideInterval 秒檢查是否出現未被占用的故障設施（不逐影格切換）
        if (t.kind === 'ride' && t.priority > 1) {
          s.decideTimer -= dt;
          if (s.decideTimer <= 0) {
            s.decideTimer = this.rules.decideInterval;
            if (this.brokenUnreserved()) {
              this.decide(s);
              if (s.state !== 'walking') break;
            }
          }
        }
        if (this.move(s, dt) && s.state === 'walking') {
          if (s.tile === t.tile) this.startWork(s);
          else this.decide(s);
        }
        break;
      }
      case 'servicing': {
        s.moving = false;
        const t = s.task;
        if (!t || t.kind !== 'ride' || !this.valid(t, s) || s.tile !== t.tile || !this.rideSys) {
          this.cancel(s);
          this.decide(s);
          break;
        }
        const res = this.rideSys.tickService(t.targetId, s.id, dt);
        if (res === 'done') this.finish(s);
        else if (res === 'timeout' || res === 'lost') {
          // 等待乘客過久或工作已不存在：釋放占用，稍後重新尋找
          this.cancel(s);
          s.state = 'idle';
          s.decideTimer = this.rules.decideInterval;
        }
        break;
      }
      case 'cleaning':
      case 'emptying-bin':
      case 'cleaning-restroom': {
        s.moving = false;
        const t = s.task;
        if (!t || !this.valid(t, s) || s.tile !== t.tile) {
          this.cancel(s);
          this.decide(s);
          break;
        }
        if (t.kind === 'restroom') {
          const sv = this.services.get(t.targetId)!;
          if (this.services.users(sv) + sv.queue.length > 0) {
            s.waitTime += dt;
            if (s.waitTime >= this.rules.restroomWaitTimeout) {
              // 防呆：等待過久時放棄並恢復接受遊客
              this.cancel(s);
              this.decide(s);
            }
            break;
          }
        }
        s.workTime += dt;
        const need = t.kind === 'litter' ? this.rules.litterTime : t.kind === 'bin' ? this.rules.binTime : this.rules.restroomTime;
        if (s.workTime >= need - 1e-9) this.finish(s);
        break;
      }
    }
  }

  /** 是否有未被占用的故障設施 */
  private brokenUnreserved(): boolean {
    if (!this.rideSys) return false;
    for (const r of this.rideSys.all) if (r.broken && !this.reserved.has(`ride:${r.id}`)) return true;
    return false;
  }

  /** 員工目前處理的設施工作狀態（UI 用）：前往、等待乘客下乘或工作中 */
  serviceState(s: Staff): { rideId: number; stage: 'walking' | 'hold' | 'work'; progress: number | null } | null {
    const t = s.task;
    if (!t || t.kind !== 'ride' || !this.rideSys) return null;
    const r = this.rideSys.get(t.targetId);
    if (!r) return null;
    if (s.state !== 'servicing' || !r.service) return { rideId: r.id, stage: 'walking', progress: null };
    return { rideId: r.id, stage: r.service.stage, progress: this.rideSys.serviceProgress(r) };
  }

  /** 道路或設施變更後：無效的任務釋放並重新決策；路線經過已拆除道路時重新規劃 */
  worldChanged(): void {
    if (!this.duty) return;
    for (const s of this.staff.values()) {
      if (!s.onDuty) continue;
      if (s.stranded) {
        s.decideTimer = 0;
        continue;
      }
      if (s.task && !this.valid(s.task, s)) {
        this.cancel(s);
        this.decide(s);
        continue;
      }
      if ((s.state === 'walking' || s.state === 'returning') && !this.routeValid(s)) {
        if (s.state === 'walking' && s.task && this.routeTo(s, s.task.tile)) continue;
        this.decide(s);
      } else if (this.anchor(s) < 0) this.decide(s);
    }
  }

  /** 休息室未連接道路的員工：門口道路恢復後走出休息室 */
  private tryLeaveRoom(s: Staff): void {
    s.decideTimer = this.rules.decideInterval;
    const room = this.buildings.get(s.roomId);
    const door = room ? this.doorTile(room) : -1;
    if (door < 0 || !this.pf.isWalkableIndex(door)) return;
    const c = this.center(door);
    s.route = [{ x: c.x, z: c.z, tile: door }];
    s.routeIndex = 0;
    s.stranded = false;
    s.state = 'returning';
  }

  // —— 移動與路徑 ——

  private move(s: Staff, dt: number): boolean {
    let remaining = s.speed * dt;
    let moved = false;
    while (s.routeIndex < s.route.length) {
      const wp = s.route[s.routeIndex];
      if (wp.tile >= 0 && s.nextTile !== wp.tile) {
        // 不走進已拆除的道路：重新決策
        if (!this.pf.isWalkableIndex(wp.tile)) {
          s.moving = moved;
          this.decide(s);
          return false;
        }
        s.nextTile = wp.tile;
      }
      const dx = wp.x - s.x;
      const dz = wp.z - s.z;
      const d = Math.hypot(dx, dz);
      if (d <= remaining) {
        s.x = wp.x;
        s.z = wp.z;
        remaining -= d;
        moved = moved || d > 0;
        if (wp.tile >= 0) s.tile = wp.tile;
        s.nextTile = -1;
        s.routeIndex++;
      } else {
        s.x += (dx / d) * remaining;
        s.z += (dz / d) * remaining;
        s.moving = true;
        return false;
      }
    }
    s.moving = moved;
    return true;
  }

  private anchor(s: Staff): number {
    if (s.nextTile >= 0 && this.pf.isWalkableIndex(s.nextTile)) return s.nextTile;
    if (s.tile >= 0 && this.pf.isWalkableIndex(s.tile)) return s.tile;
    return -1;
  }

  private routeTo(s: Staff, goal: number): boolean {
    const a = this.anchor(s);
    if (a < 0) return false;
    const path = this.pf.find(this.pf.coord(a), this.pf.coord(goal));
    if (!path) return false;
    const route: Waypoint[] = [];
    const c = this.center(a);
    if (Math.abs(s.x - c.x) > 1e-6 || Math.abs(s.z - c.z) > 1e-6) route.push({ x: c.x, z: c.z, tile: a });
    for (let k = 1; k < path.length; k++) {
      const i = this.pf.index(path[k].x, path[k].z);
      const p = this.center(i);
      route.push({ x: p.x, z: p.z, tile: i });
    }
    s.route = route;
    s.routeIndex = 0;
    s.nextTile = -1;
    return true;
  }

  private routeValid(s: Staff): boolean {
    for (let i = s.routeIndex; i < s.route.length; i++) {
      const t = s.route[i].tile;
      if (t >= 0 && !this.pf.isWalkableIndex(t)) return false;
    }
    return true;
  }

  /** 由道路格 a 出發的道路步數（只經由可行走道路；不可抵達為 -1） */
  private bfs(a: number): Int32Array {
    const n = this.pf.width * this.buildings.map.depth;
    if (this.dist.length !== n) {
      this.dist = new Int32Array(n);
      this.queue = new Int32Array(n);
    }
    const dist = this.dist;
    dist.fill(-1);
    const w = this.pf.width;
    const d = this.buildings.map.depth;
    let head = 0;
    let tail = 0;
    dist[a] = 0;
    this.queue[tail++] = a;
    while (head < tail) {
      const i = this.queue[head++];
      const x = i % w;
      const z = (i - x) / w;
      for (const [dx, dz] of DIRS) {
        const nx = x + dx;
        const nz = z + dz;
        if (nx < 0 || nz < 0 || nx >= w || nz >= d) continue;
        const j = nz * w + nx;
        if (dist[j] >= 0 || !this.pf.isWalkableIndex(j)) continue;
        dist[j] = dist[i] + 1;
        this.queue[tail++] = j;
      }
    }
    return dist;
  }

  private roadIndex(x: number, z: number): number {
    return this.pf.inBounds(x, z) ? this.pf.index(x, z) : -1;
  }

  private center(i: number): { x: number; z: number } {
    const t = this.pf.coord(i);
    return { x: t.x + 0.5, z: t.z + 0.5 };
  }

  private atCenter(s: Staff, i: number): boolean {
    const c = this.center(i);
    return Math.abs(s.x - c.x) < 1e-6 && Math.abs(s.z - c.z) < 1e-6;
  }

  /** 休息室門口內側邊緣（未連接道路時員工站立處） */
  private roomEdge(room: Placement): { x: number; z: number } {
    const a = accessTiles(room.def, room.x, room.z, room.rot).find((t) => t.kind === 'entrance');
    if (!a) return { x: room.x + 0.5, z: room.z + 0.5 };
    const [dx, dz] = DIRS[a.dir];
    return { x: a.cell.x + 0.5 + dx * 0.45, z: a.cell.z + 0.5 + dz * 0.45 };
  }

  private create(id: number, kind: StaffKind, roomId: number, jobsToday: number, jobsTotal: number): Staff {
    const spec = STAFF_KINDS[kind];
    // 外觀與道路側偏移由編號決定（不消耗遊戲亂數）
    const h = Math.imul(id ^ 0x9e3779b9, 0x85ebca6b) >>> 0;
    return {
      id,
      kind,
      roomId,
      wage: spec.wage,
      speed: spec.speed,
      jobsToday,
      jobsTotal,
      onDuty: false,
      x: 0,
      z: 0,
      prevX: 0,
      prevZ: 0,
      tile: -1,
      nextTile: -1,
      route: [],
      routeIndex: 0,
      state: 'idle',
      task: null,
      workTime: 0,
      waitTime: 0,
      decideTimer: 0,
      moving: false,
      stranded: false,
      faceDir: 2,
      look: h & 0x7fffffff,
      lane: ((h >>> 8) % 1000) / 1000,
      inside: false,
      rideId: null,
      exitFrom: null,
      svcId: null,
    };
  }
}
