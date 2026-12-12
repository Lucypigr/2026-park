import { accessTiles, rotatedSize } from '../build/footprint';
import type { ParkBuildings, Placement, Wallet } from '../build/ParkBuildings';
import type { Guest } from '../guests/Guest';
import { clampPrice } from '../economy/economyConfig';
import { willingToPay } from '../economy/pricing';
import { localToTile, tileToLocal, type Pt } from '../rides/rideGeometry';
import { CLEANING_RULES } from '../staff/staffConfig';
import { DEFAULT_SERVICE_RULES, isServiceDef, SERVICE_SPECS, type ServiceRules, type ServiceSpec, type ServiceStatus } from './serviceConfig';

/** 遊客離開服務設施的原因 */
export type ServiceRelease = 'done' | 'timeout' | 'no-money' | 'closed' | 'disconnected' | 'removed' | 'park-closed';

/** 服務設施不接受遊客的原因 */
export type ServiceUnavailable = 'closed' | 'disconnected' | 'full' | 'no-money' | 'too-expensive' | 'cleaning';

/** ServiceSystem 需要的外部功能（由 GuestManager 實作） */
export interface ServiceHost {
  /** 設施入口道路是否與園區入口連通 */
  isConnected(p: Placement): boolean;
  /** 道路格索引是否仍可行走 */
  isWalkableIndex(i: number): boolean;
  index(x: number, z: number): number;
  /** 服務完成（已付款）：恢復需求、增加滿意度；cleanBefore＝使用時的廁所清潔度（其他設施 100） */
  served(g: Guest, s: Service, price: number, cost: number, cleanBefore: number): void;
  /** 遊客交回道路系統；outTile 為入口道路格索引（-1＝道路已不存在，受困等待） */
  released(g: Guest, s: Service, reason: ServiceRelease, outTile: number): void;
  /** M09-B：開始使用時決定本次使用秒數（長椅暈眩休息延長）；回傳 ≤ 0 使用設施預設秒數 */
  useDuration?(g: Guest, s: Service): number;
}

/** 單一服務設施的營運資料（每座設施獨立） */
export interface Service {
  readonly id: number;
  readonly placement: Placement;
  readonly spec: ServiceSpec;
  /** 玩家設定：開放／停止營運 */
  open: boolean;
  /** 玩家設定：目前售價（加入排隊時鎖定） */
  price: number;
  connected: boolean;
  /** 排隊佇列（先到先服務） */
  readonly queue: Guest[];
  /** 服務位置（null＝空位；分配後不重複） */
  readonly slots: (Guest | null)[];
  /** 累計（建造以來）：成功交易／使用次數、收入、商品成本 */
  uses: number;
  revenue: number;
  cost: number;
  /** M07：清潔度 0–100（只有公共廁所會變髒；其他設施固定 100） */
  clean: number;
  /** M07：清潔人員已抵達，暫停接受新遊客（使用中與已排隊的遊客先完成） */
  cleanHold: boolean;
  /** 快取：占地中心、旋轉、入口邊緣與朝外方向 */
  center: Pt;
  rot: number;
  geoKey: string;
  edge: Pt;
  out: Pt;
  roadTile: Pt;
}

/** 設施內的位置（以 rot 0、占地中心為原點的本地座標，單位：格；與 FacilityModels 模型一致） */
interface ServiceLayout {
  /** 每個服務位置：先走到 approach（可省略），再到 slot */
  readonly slots: readonly { readonly approach?: Pt; readonly at: Pt }[];
  /** 使用時隱藏遊客（進入建築內） */
  readonly inside: boolean;
  /** 就座（長椅）：座面高度（格） */
  readonly seatY?: number;
  /** 地台（店舖平台、長椅鋪面）：半寬、半深與高度（遊客站在上面時的地面高度） */
  readonly floor: { readonly hw: number; readonly hd: number; readonly y: number };
}

const LAYOUTS: Readonly<Record<string, ServiceLayout>> = {
  // 2×2 店舖：櫃台位於前緣（z≈0.48），顧客站在櫃台前方的平台上
  'burger-shop': { slots: [{ at: { x: -0.3, z: 0.78 } }], inside: false, floor: { hw: 0.925, hd: 0.925, y: 0.08 } },
  'drink-shop': { slots: [{ at: { x: -0.42, z: 0.78 } }], inside: false, floor: { hw: 0.925, hd: 0.925, y: 0.08 } },
  // 公共廁所：兩扇門（x ±0.38），使用時進入建築
  restroom: { slots: [{ at: { x: -0.38, z: 0.62 } }, { approach: { x: 0, z: 0.82 }, at: { x: 0.38, z: 0.62 } }], inside: true, floor: { hw: 0.925, hd: 0.925, y: 0.08 } },
  // 長椅（2×1）：兩個座位，先走到座位前方再坐下（面向前方）
  bench: { slots: [{ approach: { x: -0.25, z: 0.36 }, at: { x: -0.25, z: 0.05 } }, { approach: { x: 0.25, z: 0.36 }, at: { x: 0.25, z: 0.05 } }], inside: false, seatY: 0.19, floor: { hw: 0.95, hd: 0.425, y: 0.03 } },
};

const remove = <T>(a: T[], v: T): boolean => {
  const i = a.indexOf(v);
  if (i < 0) return false;
  a.splice(i, 1);
  return true;
};

/**
 * 商店與服務設施營運（不依賴 Three.js，固定步長，由 GuestManager.step 呼叫）。
 *  - 遊客沿道路走到入口道路格 → 加入排隊（FIFO，鎖定售價）→ 輪到時走到服務位置 → 服務／使用 → 完成交易 → 交回道路。
 *  - 交易在服務完成時進行一次：確認金錢 → 扣除遊客金錢 → 園區收入（餐飲收入）→ 商品成本（餐飲商品成本）→ 恢復需求。
 *    未完成即取消（停止營運、道路斷開、拆除、閉園）時不收費、不扣成本。
 *  - 排隊位置在入口前的道路格上，服務位置在占地內；座位與服務位置不重複分配。
 */
export class ServiceSystem {
  readonly rules: ServiceRules;
  private readonly host: ServiceHost;
  private readonly wallet: Wallet;
  private readonly services = new Map<number, Service>();
  private acceptingNew = true;

  constructor(host: ServiceHost, wallet: Wallet, rules: ServiceRules = DEFAULT_SERVICE_RULES) {
    this.host = host;
    this.wallet = wallet;
    this.rules = rules;
  }

  get all(): IterableIterator<Service> {
    return this.services.values();
  }

  get(id: number): Service | undefined {
    return this.services.get(id);
  }

  isService(p: Placement): boolean {
    return isServiceDef(p.def.id);
  }

  accepting(s: Service): boolean {
    return s.open && s.connected && this.acceptingNew && !s.cleanHold;
  }

  status(s: Service): ServiceStatus {
    if (!s.open) return 'closed';
    if (!s.connected) return 'disconnected';
    if (s.cleanHold) return 'cleaning';
    return this.users(s) + s.queue.length > 0 ? 'busy' : 'idle';
  }

  /** 正在服務／使用中的人數（含走向服務位置者） */
  users(s: Service): number {
    let n = 0;
    for (const g of s.slots) if (g) n++;
    return n;
  }

  /** 設施內的遊客數（排隊、使用中）；大於 0 時禁止移動與拆除 */
  occupancy(id: number): number {
    const s = this.services.get(id);
    return s ? s.queue.length + this.users(s) : 0;
  }

  /** 遊客是否可以選擇此設施；可以時回傳 null */
  unavailable(id: number, g: Guest): ServiceUnavailable | null {
    const s = this.services.get(id);
    if (!s || !s.open || !this.acceptingNew) return 'closed';
    if (!s.connected) return 'disconnected';
    if (s.cleanHold) return 'cleaning';
    if (this.users(s) >= s.spec.capacity && s.queue.length >= s.spec.queueMax) return 'full';
    if (g.money < s.price) return 'no-money';
    if (!willingToPay(s.price, s.spec.price, g.tolerance)) return 'too-expensive';
    return null;
  }

  // —— 資料同步 ——

  /** 讀檔／新遊戲：移除所有設施紀錄（遊客已由 GuestManager 清除） */
  clear(): void {
    this.services.clear();
  }

  /** 建造資料變更：新增／移除設施紀錄、更新位置，並重新判斷道路連通 */
  sync(buildings: ParkBuildings): void {
    const seen = new Set<number>();
    for (const p of buildings.all) {
      if (!isServiceDef(p.def.id)) continue;
      seen.add(p.id);
      let s = this.services.get(p.id);
      if (!s) {
        s = this.create(p);
        this.services.set(p.id, s);
      }
      this.updateGeometry(s);
    }
    for (const [id, s] of this.services) {
      if (seen.has(id)) continue;
      // 有遊客時禁止拆除；若仍發生（防呆）則取消服務並交回道路系統
      this.evict(s, 'removed');
      this.services.delete(id);
    }
    this.refreshConnectivity();
  }

  /** 道路網變更後：更新連通狀態；不再接受遊客的設施取消排隊與服務 */
  refreshConnectivity(): void {
    for (const s of this.services.values()) {
      s.connected = this.host.isConnected(s.placement);
      if (!s.open) this.evict(s, 'closed');
      else if (!s.connected) this.evict(s, 'disconnected');
    }
  }

  private create(p: Placement): Service {
    const spec = SERVICE_SPECS[p.def.id];
    const layout = LAYOUTS[p.def.id];
    const zero = { x: 0, z: 0 };
    return {
      id: p.id,
      placement: p,
      spec,
      open: true,
      price: spec.price,
      connected: false,
      queue: [],
      slots: new Array(Math.min(spec.capacity, layout.slots.length)).fill(null),
      uses: 0,
      revenue: 0,
      cost: 0,
      clean: 100,
      cleanHold: false,
      center: zero,
      rot: 0,
      geoKey: '',
      edge: zero,
      out: zero,
      roadTile: zero,
    };
  }

  private updateGeometry(s: Service): void {
    const p = s.placement;
    const key = `${p.x},${p.z},${p.rot}`;
    if (key === s.geoKey) return;
    s.geoKey = key;
    const size = rotatedSize(p.def, p.rot);
    s.center = { x: p.x + size.w / 2, z: p.z + size.d / 2 };
    s.rot = p.rot;
    const a = accessTiles(p.def, p.x, p.z, p.rot).find((t) => t.kind === 'entrance')!;
    const v = [
      { x: 0, z: -1 },
      { x: 1, z: 0 },
      { x: 0, z: 1 },
      { x: -1, z: 0 },
    ][a.dir];
    s.out = v;
    s.edge = { x: a.cell.x + 0.5 + v.x * 0.5, z: a.cell.z + 0.5 + v.z * 0.5 };
    s.roadTile = a.tile;
  }

  // —— 控制 ——

  /** 開放／停止營運。停止後取消排隊與尚未完成的服務（不收費） */
  setOpen(id: number, open: boolean): boolean {
    const s = this.services.get(id);
    if (!s) return false;
    s.open = open;
    if (!open) this.evict(s, 'closed');
    return true;
  }

  /** 設定售價（$0–100 整數；免費設施固定為 0）；只影響之後加入排隊的遊客 */
  setPrice(id: number, price: number): number | null {
    const s = this.services.get(id);
    if (!s || s.spec.kind !== 'food') return null;
    s.price = clampPrice(price);
    return s.price;
  }

  /**
   * 是否接受新顧客（營業中）。閉園清場時關閉：取消所有排隊與尚未完成的服務（不收費、不扣商品成本），遊客離園。
   */
  setAccepting(on: boolean): void {
    this.acceptingNew = on;
    if (!on) for (const s of this.services.values()) this.evict(s, 'park-closed');
  }

  /** 遊客抵達入口道路格：加入排隊（或直接前往空的服務位置）。不符合條件時回傳原因 */
  join(id: number, g: Guest): ServiceUnavailable | null {
    const why = this.unavailable(id, g);
    if (why) return why;
    const s = this.services.get(id)!;
    if (g.svcId !== null || g.rideId !== null) return 'full';
    g.svcId = s.id;
    g.svcPrice = s.price;
    g.svcTime = 0;
    g.svcSlot = -1;
    g.inside = false;
    g.exitFrom = null;
    g.route = [];
    g.routeIndex = 0;
    g.nextTile = -1;
    const free = s.queue.length === 0 ? s.slots.indexOf(null) : -1;
    if (free >= 0) this.toSlot(s, g, free);
    else {
      s.queue.push(g);
      g.svcPhase = 'queue';
      g.state = 'service-queue';
      g.stateTime = 0;
    }
    return null;
  }

  /** M07：清潔人員抵達／離開：暫停或恢復接受新遊客 */
  setCleanHold(id: number, on: boolean): void {
    const s = this.services.get(id);
    if (s) s.cleanHold = on;
  }

  /** M07：清潔完成，恢復清潔度並重新接受遊客 */
  cleaned(id: number): void {
    const s = this.services.get(id);
    if (!s) return;
    s.clean = 100;
    s.cleanHold = false;
  }

  /** 公共廁所（清潔任務與園區清潔度） */
  *restrooms(): IterableIterator<Service> {
    for (const s of this.services.values()) if (s.spec.kind === 'restroom') yield s;
  }

  /** 移除遊客的服務紀錄（遊客被清除時） */
  forget(g: Guest): void {
    const s = g.svcId !== null ? this.services.get(g.svcId) : undefined;
    if (s) {
      remove(s.queue, g);
      for (let i = 0; i < s.slots.length; i++) if (s.slots[i] === g) s.slots[i] = null;
    }
    this.clearGuest(g);
  }

  /** 站在設施邊緣受困的遊客：入口道路恢復時回傳該道路格，否則 -1 */
  resume(g: Guest): number {
    const s = g.exitFrom !== null ? this.services.get(g.exitFrom) : undefined;
    if (!s) return -1;
    const i = this.host.index(s.roadTile.x, s.roadTile.z);
    return i >= 0 && this.host.isWalkableIndex(i) ? i : -1;
  }

  /** 長椅座位姿勢（就座中）：位置（地格座標）、座面高度、朝向（弧度，繞 Y 軸） */
  seatPose(g: Guest): { x: number; z: number; y: number; yaw: number } | null {
    if (g.svcId === null || g.svcPhase !== 'using') return null;
    const s = this.services.get(g.svcId);
    const layout = s ? LAYOUTS[s.placement.def.id] : undefined;
    if (!s || layout?.seatY === undefined || g.svcSlot < 0) return null;
    const p = localToTile(s.center, s.rot, layout.slots[g.svcSlot].at);
    return { x: p.x, z: p.z, y: layout.seatY, yaw: (-s.rot * Math.PI) / 2 };
  }

  /** 設施占地內的地面高度（平台、鋪面）；占地外為 0（渲染用） */
  groundAt(id: number, x: number, z: number): number {
    const s = this.services.get(id);
    if (!s) return 0;
    const f = LAYOUTS[s.placement.def.id].floor;
    const l = tileToLocal(s.center, s.rot, { x, z });
    return Math.abs(l.x) <= f.hw && Math.abs(l.z) <= f.hd ? f.y : 0;
  }

  // —— 模擬 ——

  step(dt: number): void {
    for (const s of this.services.values()) this.updateService(s, dt);
  }

  private updateService(s: Service, dt: number): void {
    // 空出的服務位置：隊首已走到排隊最前方時前往
    for (let i = 0; i < s.slots.length; i++) {
      if (s.slots[i] !== null || s.queue.length === 0) continue;
      const head = s.queue[0];
      const front = this.queuePoint(s, 0);
      if (Math.hypot(head.x - front.x, head.z - front.z) > 0.12) continue;
      s.queue.shift();
      this.toSlot(s, head, i);
    }
    // 排隊：依名次走到排隊位置；逾時離開
    for (let k = 0; k < s.queue.length; k++) {
      const g = s.queue[k];
      g.svcTime += dt;
      const q = this.queuePoint(s, k);
      g.route = [{ x: q.x, z: q.z, tile: -1 }];
      g.routeIndex = 0;
      this.walk(g, dt);
      if (g.svcTime >= this.rules.queueTimeout) {
        s.queue.splice(k, 1);
        k--;
        this.release(s, g, 'timeout');
      }
    }
    // 服務位置：走過去 → 使用 → 完成
    for (let i = 0; i < s.slots.length; i++) {
      const g = s.slots[i];
      if (!g) continue;
      if (g.svcPhase === 'to-slot') {
        if (this.walk(g, dt)) {
          g.svcPhase = 'using';
          g.svcTime = 0;
          g.svcDuration = this.host.useDuration?.(g, s) ?? -1;
          g.moving = false;
          g.inside = LAYOUTS[s.placement.def.id].inside;
        }
      } else if (g.svcPhase === 'using') {
        g.svcTime += dt;
        g.moving = false;
        // 浮點累加誤差容許值：避免 N 步的累加略小於整數秒而多等一步
        if (g.svcTime >= (g.svcDuration > 0 ? g.svcDuration : s.spec.duration) - 1e-9) {
          s.slots[i] = null;
          this.complete(s, g);
        }
      }
    }
  }

  /** 完成服務：付費商品在此交易一次（金錢不足時不購買、不收費） */
  private complete(s: Service, g: Guest): void {
    g.inside = false;
    const price = s.spec.kind === 'food' ? g.svcPrice : 0;
    if (price > 0 && g.money < price) {
      this.release(s, g, 'no-money');
      return;
    }
    let cost = 0;
    if (s.spec.kind === 'food') {
      g.money -= price;
      g.spent += price;
      this.wallet.credit(price, { kind: 'food-sale', guestId: g.id, facilityId: s.id });
      cost = s.spec.unitCost;
      this.wallet.charge(cost, { kind: 'food-cost', guestId: g.id, facilityId: s.id });
      s.revenue += price;
      s.cost += cost;
    }
    s.uses++;
    const before = s.clean;
    // M07：每位遊客完成使用後，廁所清潔度下降
    if (s.spec.kind === 'restroom') s.clean = Math.max(0, s.clean - CLEANING_RULES.restroomDirtPerUse);
    this.host.served(g, s, price, cost, before);
    this.release(s, g, 'done');
  }

  /** 取消設施內所有排隊與服務（不收費），遊客交回道路系統 */
  private evict(s: Service, reason: ServiceRelease): void {
    const all = [...s.queue];
    for (const g of s.slots) if (g) all.push(g);
    s.queue.length = 0;
    s.slots.fill(null);
    for (const g of all) this.release(s, g, reason);
  }

  private release(s: Service, g: Guest, reason: ServiceRelease): void {
    this.clearGuest(g);
    // 從服務位置／排隊位置走回入口道路格（尚未踏上道路前記錄所在設施）
    g.exitFrom = s.id;
    const i = this.host.index(s.roadTile.x, s.roadTile.z);
    this.host.released(g, s, reason, i >= 0 && this.host.isWalkableIndex(i) ? i : -1);
  }

  private clearGuest(g: Guest): void {
    g.svcId = null;
    g.svcPhase = null;
    g.svcSlot = -1;
    g.svcPrice = -1;
    g.svcTime = 0;
    g.svcDuration = -1;
    g.inside = false;
  }

  private toSlot(s: Service, g: Guest, i: number): void {
    s.slots[i] = g;
    g.svcSlot = i;
    g.svcPhase = 'to-slot';
    g.svcTime = 0;
    g.state = 'service';
    g.stateTime = 0;
    const slot = LAYOUTS[s.placement.def.id].slots[i];
    const pts = slot.approach ? [slot.approach, slot.at] : [slot.at];
    g.route = pts.map((p) => {
      const t = localToTile(s.center, s.rot, p);
      return { x: t.x, z: t.z, tile: -1 };
    });
    g.routeIndex = 0;
  }

  /** 排隊位置：入口前的道路格上，由入口邊緣向外排列（左右微錯開） */
  queuePoint(s: Service, k: number): Pt {
    const d = 0.2 + 0.14 * k;
    const side = (k % 2 === 0 ? -1 : 1) * 0.08;
    return { x: s.edge.x + s.out.x * d - s.out.z * side, z: s.edge.z + s.out.z * d + s.out.x * side };
  }

  private walk(g: Guest, dt: number): boolean {
    let rest = g.speed * this.rules.walkFactor * dt;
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
        moved = moved || d > 1e-6;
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
}
