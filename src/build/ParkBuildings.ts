import type { GridMap, TileCoord } from '../map/GridMap';
import type { EntranceArea } from '../map/parkLayout';
import { DEMOLISH_REFUND_RATE, type FacilityDef } from './catalog';
import { footprintCells, pathLine, type Rotation } from './footprint';
import { queueHeadTile, traceQueue, type QueueTrace } from './queuePaths';

const NB4 = [
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0],
] as const;

/** 資金變動的用途（財務紀錄用；M05 由 Finance 寫入交易紀錄） */
export interface WalletMemo {
  readonly kind: 'ticket' | 'ride-fare' | 'ride-cost' | 'maintenance' | 'build' | 'refund' | 'food-sale' | 'food-cost' | 'staff-wage' | 'mechanic-wage' | 'ride-maint' | 'ride-repair' | 'ride-upgrade' | 'ride-skin' | 'land';
  readonly guestId?: number;
  readonly facilityId?: number;
}

/** 資金來源（GameState 或記帳的 Finance）。建造成功後才扣款。 */
export interface Wallet {
  readonly money: number;
  /** 扣款；資金不足時拒絕（建造） */
  spend(amount: number, memo?: WalletMemo): boolean;
  /** 收入 */
  credit(amount: number, memo?: WalletMemo): void;
  /** 營運支出：一定扣除，資金可為負數 */
  charge(amount: number, memo?: WalletMemo): void;
}

export interface Placement {
  readonly id: number;
  readonly def: FacilityDef;
  x: number;
  z: number;
  rot: Rotation;
  /** 實際支付的建造費（退款依此計算） */
  readonly paid: number;
  /** M11：專用排隊道路隸屬的遊樂設施編號（其他設施沒有） */
  readonly link?: number;
}

export interface PlaceCheck {
  readonly ok: boolean;
  /** 失敗原因（繁體中文，供 UI 顯示） */
  readonly reason: string | null;
  readonly cells: TileCoord[];
  /** 造成失敗的地格（用於紅色標示） */
  readonly blocked: TileCoord[];
}

export type BuildEvent =
  | { type: 'add'; placement: Placement }
  | { type: 'remove'; placement: Placement; refund: number }
  | { type: 'move'; placement: Placement; from: { x: number; z: number; rot: Rotation } }
  /** 讀檔／新遊戲：整份建築資料被替換（不收費、不退款） */
  | { type: 'reset' };

/** 存檔中的建築（純資料） */
export interface PlacementData {
  readonly id: number;
  readonly def: FacilityDef;
  readonly x: number;
  readonly z: number;
  readonly rot: Rotation;
  readonly paid: number;
  readonly link?: number;
}

export interface PathLinePlan {
  /** 依順序的路線格與狀態 */
  readonly cells: { x: number; z: number; status: 'new' | 'existing' | 'blocked' }[];
  readonly newCount: number;
  readonly cost: number;
  readonly affordable: boolean;
  /** M11：排隊道路隸屬的設施（無法判斷為 null）與不能鋪設的原因 */
  readonly link?: number | null;
  readonly reason?: string | null;
}

export const fmtMoney = (n: number) => `$${n.toLocaleString('en-US')}`;

/**
 * 園區建築資料：占地格、放置／移動／拆除與資金交易。
 * 不依賴 Three.js，可直接單元測試；M03 尋路可透過 `occupantAt` 與 RoadNetwork 取得資料。
 */
export class ParkBuildings {
  readonly map: GridMap;
  readonly entrance: EntranceArea;
  /** 資金（建造扣款、拆除退款；M04 起設施搭乘收入也存入此處） */
  readonly wallet: Wallet;
  private guard: ((p: Placement) => string | null) | null = null;
  private removeGuard: ((p: Placement) => string | null) | null = null;
  /** M10：新建時的解鎖條件（回傳原因表示尚未解鎖）；移動既有設施不檢查 */
  private unlockGate: ((def: FacilityDef) => string | null) | null = null;
  private readonly occupant: Int32Array;
  private readonly placements = new Map<number, Placement>();
  private readonly listeners = new Set<(e: BuildEvent) => void>();
  private nextId = 1;
  /** 入口內側通道：只允許道路，避免阻擋固定入口 */
  private readonly apron = new Set<number>();
  private version = 0;

  constructor(map: GridMap, entrance: EntranceArea, wallet: Wallet) {
    this.map = map;
    this.entrance = entrance;
    this.wallet = wallet;
    this.occupant = new Int32Array(map.size);
    const z = entrance.z0 - 1;
    for (let x = entrance.x0; x <= entrance.x1; x++) if (map.inBounds(x, z)) this.apron.add(map.index(x, z));
  }

  /** 每次資料變更遞增，供視圖判斷是否需要重建 */
  get revision(): number {
    return this.version;
  }

  subscribe(fn: (e: BuildEvent) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(e: BuildEvent): void {
    this.version++;
    for (const l of this.listeners) l(e);
  }

  get all(): IterableIterator<Placement> {
    return this.placements.values();
  }

  get count(): number {
    return this.placements.size;
  }

  get(id: number): Placement | undefined {
    return this.placements.get(id);
  }

  occupantAt(x: number, z: number): Placement | undefined {
    if (!this.map.inBounds(x, z)) return undefined;
    const id = this.occupant[this.map.index(x, z)];
    return id ? this.placements.get(id) : undefined;
  }

  isPath(x: number, z: number): boolean {
    return this.occupantAt(x, z)?.def.isPath === true;
  }

  isApron(x: number, z: number): boolean {
    return this.map.inBounds(x, z) && this.apron.has(this.map.index(x, z));
  }

  /**
   * 移動／拆除前的額外限制（例如設施內仍有遊客）。回傳原因字串表示禁止。
   * 由遊客系統設定；建造資料本身不依賴遊客。
   */
  setGuard(fn: ((p: Placement) => string | null) | null): void {
    this.guard = fn;
  }

  /** M07：只限制拆除的條件（例如員工休息室仍有員工隸屬）；移動不受影響 */
  setRemoveGuard(fn: ((p: Placement) => string | null) | null): void {
    this.removeGuard = fn;
  }

  /** M10：設定解鎖條件（依歷史最高園區等級；聲望下降不收回，已建設施不受影響） */
  setUnlockGate(fn: ((def: FacilityDef) => string | null) | null): void {
    this.unlockGate = fn;
  }

  /** 新建此類設施的鎖定原因（null＝已解鎖） */
  lockedReason(def: FacilityDef): string | null {
    return this.unlockGate ? this.unlockGate(def) : null;
  }

  /** 目前禁止移動（action＝move）或拆除（action＝remove）的原因（null＝允許） */
  lockReason(id: number, action: 'move' | 'remove' = 'move'): string | null {
    const p = this.placements.get(id);
    if (!p) return null;
    const why = this.guard ? this.guard(p) : null;
    if (why || action === 'move') return why;
    return this.removeGuard ? this.removeGuard(p) : null;
  }

  /** 驗證放置（ignoreId：移動時忽略自身占地） */
  check(def: FacilityDef, x: number, z: number, rot: Rotation, opts: { ignoreId?: number; checkFunds?: boolean; link?: number; extra?: readonly TileCoord[] } = {}): PlaceCheck {
    const cells = footprintCells(def, x, z, rot);
    const out: TileCoord[] = [];
    const overlap: TileCoord[] = [];
    const entrance: TileCoord[] = [];
    const unowned: TileCoord[] = [];
    const apron: TileCoord[] = [];
    let overlapName = '';
    for (const c of cells) {
      const tile = this.map.get(c.x, c.z);
      if (!tile) {
        out.push(c);
        continue;
      }
      if (tile.kind === 'entrance' || !tile.buildable) {
        entrance.push(c);
        continue;
      }
      if (!tile.owned) {
        unowned.push(c);
        continue;
      }
      const occ = this.occupantAt(c.x, c.z);
      if (occ && occ.id !== opts.ignoreId) {
        overlap.push(c);
        overlapName ||= occ.def.name;
        continue;
      }
      if (!def.isPath && this.isApron(c.x, c.z)) apron.push(c);
    }
    const fail = (reason: string, blocked: TileCoord[]): PlaceCheck => ({ ok: false, reason, cells, blocked });
    const locked = opts.ignoreId === undefined ? this.lockedReason(def) : null;
    if (locked) return fail(locked, []);
    if (out.length) return fail('超出園區土地範圍', out);
    if (unowned.length) return fail('尚未擁有此土地（可在「土地管理」購買）', unowned);
    if (entrance.length) return fail('不可建造在園區入口上', entrance);
    if (overlap.length) return fail(`與「${overlapName}」重疊`, overlap);
    if (apron.length) return fail('不可阻擋園區入口通道（僅能鋪設道路）', apron);
    if (def.queue) {
      const why = this.queueBlock(x, z, opts.link, opts.extra ?? []);
      if (why) return fail(why, cells);
    }
    if ((opts.checkFunds ?? true) && this.wallet.money < def.cost) return fail(`資金不足（需要 ${fmtMoney(def.cost)}）`, []);
    return { ok: true, reason: null, cells, blocked: [] };
  }

  // —— M11 專用排隊道路 ——

  /** 隸屬某設施的排隊道路格（依建造順序） */
  queueTilesOf(rideId: number): Placement[] {
    const out: Placement[] = [];
    for (const p of this.placements.values()) if (p.def.queue && p.link === rideId) out.push(p);
    return out;
  }

  /** 設施的專用排隊路線分析（沒有任何排隊道路＝null：簡易排隊模式） */
  queueTraceFor(rideId: number, isRoad: (x: number, z: number) => boolean): QueueTrace | null {
    const tiles = this.queueTilesOf(rideId);
    if (!tiles.length) return null;
    return traceQueue(rideId, this.queueHead(rideId), tiles.map((q) => ({ x: q.x, z: q.z })), isRoad);
  }

  /** 設施入口外側的隊首格（不是遊樂設施為 null） */
  queueHead(rideId: number): TileCoord | null {
    const r = this.placements.get(rideId);
    if (!r || r.def.category !== 'ride') return null;
    return queueHeadTile(r.def, r.x, r.z, r.rot);
  }

  /**
   * 推斷新排隊格隸屬的設施：位於某設施入口外側（且隊首尚未鋪設）→ 該設施；與某設施的排隊格相鄰 → 該設施。
   * hint：玩家在設施面板選擇「建造排隊道路」時指定的設施（多個候選時以此為準；無法判斷時回傳 null）。
   */
  queueOwnerFor(x: number, z: number, hint?: number | null, extra: readonly { x: number; z: number; link: number }[] = []): number | null {
    const cands: number[] = [];
    for (const p of this.placements.values()) {
      if (p.def.category !== 'ride') continue;
      const h = queueHeadTile(p.def, p.x, p.z, p.rot);
      if (h && h.x === x && h.z === z && !this.queueAt(h.x, h.z, extra)) cands.push(p.id);
    }
    for (const [dx, dz] of NB4) {
      const q = this.queueAt(x + dx, z + dz, extra);
      if (q && !cands.includes(q.link)) cands.push(q.link);
    }
    if (hint != null && cands.includes(hint)) return hint;
    return cands.length === 1 ? cands[0]! : null;
  }

  private queueAt(x: number, z: number, extra: readonly { x: number; z: number; link: number }[]): { link: number } | null {
    const e = extra.find((t) => t.x === x && t.z === z);
    if (e) return e;
    const p = this.occupantAt(x, z);
    return p?.def.queue && p.link !== undefined ? { link: p.link } : null;
  }

  /** 新排隊格的路線規則：加入後由隊首追蹤的路線必須包含新格、且沒有分岔或循環（null＝可以鋪設） */
  private queueBlock(x: number, z: number, link: number | undefined, extraCells: readonly TileCoord[]): string | null {
    if (link === undefined) return '請從遊樂設施入口外側開始鋪設排隊道路，或接在現有排隊道路上';
    const ride = this.placements.get(link);
    if (!ride || ride.def.category !== 'ride') return '排隊道路必須隸屬一座遊樂設施';
    const head = queueHeadTile(ride.def, ride.x, ride.z, ride.rot);
    const owned: TileCoord[] = [...this.queueTilesOf(link).map((q) => ({ x: q.x, z: q.z })), ...extraCells, { x, z }];
    const t = traceQueue(link, head, owned, () => false);
    if (t.reason && /循環|分岔/.test(t.reason)) return t.reason;
    if (!t.tiles.some((c) => c.x === x && c.z === z)) {
      if (!head || !owned.some((c) => c.x === head.x && c.z === head.z)) return `「${ride.def.name}」的排隊道路第一格必須位於設施入口外側`;
      return '排隊道路必須與隊首連續（只能接在目前路線上延伸）';
    }
    return null;
  }

  /** 規劃一段排隊道路（由起點拖曳到終點；隸屬設施由起點推斷） */
  planQueue(def: FacilityDef, from: TileCoord, to: TileCoord, hint?: number | null): PathLinePlan {
    const line = pathLine(from, to);
    const first = line[0]!;
    const existingFirst = this.occupantAt(first.x, first.z);
    const link = existingFirst?.def.queue ? (existingFirst.link ?? null) : this.queueOwnerFor(first.x, first.z, hint);
    const placed: TileCoord[] = [];
    let blocked = false;
    let reason: string | null = link === null ? '請從遊樂設施入口外側開始鋪設排隊道路，或接在現有排隊道路的尾端' : null;
    const cells = line.map(({ x, z }) => {
      const occ = this.occupantAt(x, z);
      if (occ?.def.queue && occ.link === link) return { x, z, status: 'existing' as const };
      if (blocked || link === null) return { x, z, status: 'blocked' as const };
      const c = this.check(def, x, z, 0, { checkFunds: false, link, extra: placed });
      if (!c.ok) {
        blocked = true;
        reason ??= c.reason;
        return { x, z, status: 'blocked' as const };
      }
      placed.push({ x, z });
      return { x, z, status: 'new' as const };
    });
    const newCount = placed.length;
    const cost = newCount * def.cost;
    return { cells, newCount, cost, affordable: cost <= this.wallet.money, link, reason };
  }

  /** 依規劃鋪設排隊道路（總價超過資金時整段不建造；遇到不能鋪設的格子即停止） */
  buildQueue(def: FacilityDef, from: TileCoord, to: TileCoord, hint?: number | null): { ok: boolean; built: number; cost: number; reason: string | null; link: number | null } {
    const plan = this.planQueue(def, from, to, hint);
    const link = plan.link ?? null;
    if (plan.newCount === 0 || link === null) return { ok: false, built: 0, cost: 0, reason: plan.reason ?? '此處已有排隊道路', link };
    if (!plan.affordable) return { ok: false, built: 0, cost: 0, reason: `資金不足（需要 ${fmtMoney(plan.cost)}）`, link };
    let built = 0;
    let cost = 0;
    for (const c of plan.cells) {
      if (c.status !== 'new') continue;
      const r = this.place(def, c.x, c.z, 0, { link });
      if (!r.ok) break;
      built++;
      cost += def.cost;
    }
    return { ok: built > 0, built, cost, reason: null, link };
  }

  /** 建造：驗證通過且扣款成功後才寫入資料 */
  place(def: FacilityDef, x: number, z: number, rot: Rotation, opts: { link?: number } = {}): { ok: true; placement: Placement } | { ok: false; reason: string } {
    const link = def.queue ? (opts.link ?? this.queueOwnerFor(x, z) ?? undefined) : undefined;
    const c = this.check(def, x, z, rot, { link });
    if (!c.ok) return { ok: false, reason: c.reason ?? '無法建造' };
    if (!this.wallet.spend(def.cost, { kind: 'build', facilityId: this.nextId })) return { ok: false, reason: `資金不足（需要 ${fmtMoney(def.cost)}）` };
    const placement: Placement = link !== undefined ? { id: this.nextId++, def, x, z, rot, paid: def.cost, link } : { id: this.nextId++, def, x, z, rot, paid: def.cost };
    this.placements.set(placement.id, placement);
    this.writeCells(c.cells, placement.id);
    this.emit({ type: 'add', placement });
    return { ok: true, placement };
  }

  /** 移動（不收費）。失敗時保留原位置。 */
  move(id: number, x: number, z: number, rot: Rotation): { ok: boolean; reason: string | null } {
    const p = this.placements.get(id);
    if (!p) return { ok: false, reason: '找不到設施' };
    const locked = this.lockReason(id);
    if (locked) return { ok: false, reason: locked };
    if (p.def.queue) return { ok: false, reason: '排隊道路不能移動（可拆除後重新鋪設）' };
    const c = this.check(p.def, x, z, rot, { ignoreId: id, checkFunds: false });
    if (!c.ok) return { ok: false, reason: c.reason };
    const from = { x: p.x, z: p.z, rot: p.rot };
    this.writeCells(footprintCells(p.def, p.x, p.z, p.rot), 0);
    p.x = x;
    p.z = z;
    p.rot = rot;
    this.writeCells(c.cells, id);
    this.emit({ type: 'move', placement: p, from });
    return { ok: true, reason: null };
  }

  /** 拆除退款金額（原始費用 50%，無條件捨去） */
  refundFor(p: Placement): number {
    return Math.floor(p.paid * DEMOLISH_REFUND_RATE);
  }

  /** 拆除：移除占地並退款；同一設施只會退款一次 */
  remove(id: number): { ok: boolean; refund: number; reason?: string } {
    const p = this.placements.get(id);
    if (!p) return { ok: false, refund: 0 };
    const locked = this.lockReason(id, 'remove');
    if (locked) return { ok: false, refund: 0, reason: locked };
    this.placements.delete(id);
    this.writeCells(footprintCells(p.def, p.x, p.z, p.rot), 0);
    const refund = this.refundFor(p);
    this.wallet.credit(refund, { kind: 'refund', facilityId: p.id });
    this.emit({ type: 'remove', placement: p, refund });
    // M11：拆除遊樂設施時，一併拆除隸屬的排隊道路（各退 50%）
    let total = refund;
    if (p.def.category === 'ride') {
      for (const q of this.queueTilesOf(p.id)) {
        this.placements.delete(q.id);
        this.writeCells(footprintCells(q.def, q.x, q.z, q.rot), 0);
        const rq = this.refundFor(q);
        this.wallet.credit(rq, { kind: 'refund', facilityId: q.id });
        this.emit({ type: 'remove', placement: q, refund: rq });
        total += rq;
      }
    }
    return { ok: true, refund: total };
  }

  /** 下一個設施編號（存檔用） */
  get nextPlacementId(): number {
    return this.nextId;
  }

  /**
   * 讀檔／新遊戲：以存檔資料取代全部建築，不經過錢包（不收費、不退款）。
   * 逐一以與建造相同的規則驗證（土地範圍、入口、重疊、入口通道）；任何一筆失敗時完全不變更並回傳原因。
   * 編號必須唯一且小於 nextId。成功後只發出一次 reset 事件，由訂閱者重建道路連通、占用與模型。
   */
  restore(list: readonly PlacementData[], nextId: number): { ok: true } | { ok: false; reason: string } {
    const prev = { placements: new Map(this.placements), occupant: this.occupant.slice(), nextId: this.nextId };
    const fail = (reason: string) => {
      this.placements.clear();
      for (const [k, v] of prev.placements) this.placements.set(k, v);
      this.occupant.set(prev.occupant);
      this.nextId = prev.nextId;
      return { ok: false as const, reason };
    };
    if (!Number.isInteger(nextId) || nextId < 1) return fail('下一個設施編號不正確');
    this.placements.clear();
    this.occupant.fill(0);
    for (const d of list) {
      if (!Number.isInteger(d.id) || d.id < 1 || d.id >= nextId) return fail(`設施編號 ${d.id} 不正確`);
      if (this.placements.has(d.id)) return fail(`設施編號 ${d.id} 重複`);
      if (!Number.isFinite(d.paid) || d.paid < 0) return fail(`設施 #${d.id} 的建造費不正確`);
      // 排隊道路的路線規則（隸屬、連續）在全部載入後檢查；此處只檢查占地
      const c = this.check(d.def.queue ? { ...d.def, queue: false } : d.def, d.x, d.z, d.rot, { checkFunds: false });
      if (!c.ok) return fail(`設施 #${d.id}（${d.def.name}）位置不正確：${c.reason}`);
      if (!!d.def.queue !== (d.link !== undefined && d.link !== null)) return fail(`設施 #${d.id}（${d.def.name}）的所屬設施不正確`);
      const base = { id: d.id, def: d.def, x: d.x, z: d.z, rot: d.rot, paid: d.paid };
      this.placements.set(d.id, d.def.queue ? { ...base, link: d.link! } : base);
      this.writeCells(c.cells, d.id);
    }
    for (const p of this.placements.values()) {
      if (!p.def.queue) continue;
      const owner = p.link !== undefined ? this.placements.get(p.link) : undefined;
      if (!owner || owner.def.category !== 'ride') return fail(`排隊道路 #${p.id} 隸屬的設施 #${p.link} 不存在`);
    }
    // 排隊路線不得分岔或循環（不連續／未接上道路是可能的遊戲狀態：讀檔後停止接收新遊客並顯示原因）
    const owners = new Set<number>();
    for (const p of this.placements.values()) if (p.def.queue && p.link !== undefined) owners.add(p.link);
    for (const id of owners) {
      const t = this.queueTraceFor(id, () => false);
      if (t?.reason && /循環|分岔/.test(t.reason)) return fail(`設施 #${id} 的排隊道路不正確：${t.reason}`);
    }
    this.nextId = nextId;
    this.emit({ type: 'reset' });
    return { ok: true };
  }

  /** 規劃一段連續道路（已有道路不重複收費，無法鋪設的格子標示為 blocked） */
  planPath(def: FacilityDef, from: TileCoord, to: TileCoord, hint?: number | null): PathLinePlan {
    if (def.queue) return this.planQueue(def, from, to, hint);
    const cells = pathLine(from, to).map(({ x, z }) => {
      if (this.isPath(x, z)) return { x, z, status: 'existing' as const };
      const ok = this.check(def, x, z, 0, { checkFunds: false }).ok;
      return { x, z, status: ok ? ('new' as const) : ('blocked' as const) };
    });
    const newCount = cells.filter((c) => c.status === 'new').length;
    const cost = newCount * def.cost;
    return { cells, newCount, cost, affordable: cost <= this.wallet.money };
  }

  /** 依規劃鋪設道路；總價超過資金時整段不建造 */
  buildPath(def: FacilityDef, from: TileCoord, to: TileCoord, hint?: number | null): { ok: boolean; built: number; cost: number; reason: string | null } {
    if (def.queue) return this.buildQueue(def, from, to, hint);
    const plan = this.planPath(def, from, to);
    if (plan.newCount === 0) return { ok: false, built: 0, cost: 0, reason: plan.cells.some((c) => c.status === 'blocked') ? '此路線無法鋪設道路' : '此處已有道路' };
    if (!plan.affordable) return { ok: false, built: 0, cost: 0, reason: `資金不足（需要 ${fmtMoney(plan.cost)}）` };
    let built = 0;
    let cost = 0;
    for (const c of plan.cells) {
      if (c.status !== 'new') continue;
      const r = this.place(def, c.x, c.z, 0);
      if (r.ok) {
        built++;
        cost += def.cost;
      }
    }
    return { ok: built > 0, built, cost, reason: null };
  }

  private writeCells(cells: TileCoord[], id: number): void {
    for (const c of cells) this.occupant[this.map.index(c.x, c.z)] = id;
  }
}
