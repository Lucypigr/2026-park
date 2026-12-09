import type { GuestEvent, GuestManager, RejectReason } from '../guests/GuestManager';
import type { GameState } from '../state/GameState';
import { ECONOMY, minutesPerSecond, type EconomyConfig, type Speed } from './economyConfig';
import { summarize, type Finance, type FinanceClock, type KindTotals } from './Finance';

/** 園區營運階段：準備中 → 營業中 → 閉園清場 → 結算 →（下一日）準備中 */
export type ParkPhase = 'preparing' | 'open' | 'closing' | 'settlement';

export const PHASE_LABELS: Record<ParkPhase, string> = {
  preparing: '準備中',
  open: '營業中',
  closing: '閉園清場',
  settlement: '結算',
};

/** 遊戲時鐘（營業日、遊戲分鐘、階段、速度）。財務紀錄依此標記日期與時間。 */
export class GameClock implements FinanceClock {
  day = 1;
  minute: number;
  phase: ParkPhase = 'preparing';
  speed: Speed = 1;

  constructor(config: EconomyConfig = ECONOMY) {
    this.minute = config.openMinute;
  }

  /** 結算畫面之後的交易（例如結算後先建造）歸入下一個營業日，已完成的報表不再變動 */
  get ledgerDay(): number {
    return this.phase === 'settlement' ? this.day + 1 : this.day;
  }
}

/** 單一遊樂設施的當日營運 */
export interface RideDayStats {
  readonly id: number;
  readonly defId: string;
  readonly name: string;
  /** 搭乘人次（含免費） */
  riders: number;
  /** 運轉次數 */
  runs: number;
  /** 累計提供座位（運轉次數 × 容量） */
  seats: number;
  revenue: number;
  cost: number;
}

export interface RideReport {
  readonly id: number;
  readonly defId: string;
  readonly name: string;
  readonly riders: number;
  readonly runs: number;
  readonly revenue: number;
  readonly cost: number;
  readonly net: number;
  /** 平均載客率（搭乘人數 ÷ 累計提供座位）；沒有運轉時為 null（無資料） */
  readonly load: number | null;
}

/** 每日結算報表 */
export interface DayReport {
  readonly day: number;
  readonly admissions: number;
  readonly rejected: number;
  readonly rejectReasons: Readonly<Record<RejectReason, number>>;
  readonly ridesCompleted: number;
  readonly ticketRevenue: number;
  readonly rideRevenue: number;
  readonly rideCosts: number;
  readonly maintenance: number;
  readonly buildSpend: number;
  readonly refunds: number;
  readonly operatingRevenue: number;
  readonly operatingCost: number;
  readonly operatingProfit: number;
  readonly netChange: number;
  readonly startMoney: number;
  readonly endMoney: number;
  readonly evacuated: number;
  readonly rides: readonly RideReport[];
}

export const loadOf = (s: { riders: number; seats: number; runs: number }): number | null => (s.runs > 0 && s.seats > 0 ? s.riders / s.seats : null);

const zeroReasons = (): Record<RejectReason, number> => ({ 'no-ride': 0, 'no-money': 0, 'ticket-price': 0, 'ride-price': 0 });

/**
 * 每日營運循環（不依賴 Three.js）：
 *  - 時間只由固定步長推進（1 倍速：營業 9 小時＝360 模擬秒），速度倍率改變每個影格推進的模擬時間，與 FPS 無關。
 *  - 準備中：時間停在 09:00，可建造與設定價格；開始營業後時間前進、生成遊客、開始記錄。
 *  - 18:00 進入閉園清場：時間停在 18:00，模擬繼續；停止生成與新的付費搭乘，已付款者完成本輪後離園。
 *    全部遊客離園且設施停止後結算；清場逾時強制清除剩餘遊客，避免無法結算。
 *  - 結算：扣除每日維護費一次、產生報表（保留最近 7 天）；按「下一日」回到準備中。
 */
export class ParkOps {
  readonly config: EconomyConfig;
  readonly clock: GameClock;
  private readonly state: GameState;
  private readonly finance: Finance;
  private readonly guests: GuestManager;
  private acc = 0;
  private openTime = 0;
  private closingTime = 0;
  private settledDay = 0;
  private startMoney: number;
  private admissions = 0;
  private rejected = 0;
  private rejectReasons = zeroReasons();
  private ridesCompleted = 0;
  private evacuated = 0;
  private rideStats = new Map<number, RideDayStats>();
  private readonly reports: DayReport[] = [];
  private readonly listeners = new Set<() => void>();

  constructor(clock: GameClock, state: GameState, finance: Finance, guests: GuestManager, config: EconomyConfig = ECONOMY) {
    this.clock = clock;
    this.state = state;
    this.finance = finance;
    this.guests = guests;
    this.config = config;
    this.startMoney = state.money;
    guests.setAdmission({ ticketReference: config.ticketPrice, toleranceMin: config.toleranceMin, toleranceMax: config.toleranceMax }, config.ticketPrice);
    guests.setSpawning(false);
    guests.subscribe((e) => this.onGuestEvent(e));
    state.setDay(clock.day);
  }

  // —— 查詢 ——

  get phase(): ParkPhase {
    return this.clock.phase;
  }

  get day(): number {
    return this.clock.day;
  }

  get minute(): number {
    return this.clock.minute;
  }

  get speed(): Speed {
    return this.clock.speed;
  }

  get ticketPrice(): number {
    return this.guests.ticketPrice;
  }

  /** 渲染插值係數（0–1） */
  get alpha(): number {
    return this.acc / this.guests.config.fixedStep;
  }

  /** 最近的結算報表（舊 → 新，最多 historyDays 天） */
  get history(): readonly DayReport[] {
    return this.reports;
  }

  get lastReport(): DayReport | null {
    return this.reports[this.reports.length - 1] ?? null;
  }

  /** 今日入園人數與拒絕入園人數 */
  get todayGuests(): { admissions: number; rejected: number; ridesCompleted: number } {
    return { admissions: this.admissions, rejected: this.rejected, ridesCompleted: this.ridesCompleted };
  }

  /** 今日營運收支（結算畫面時為剛結算的那一天） */
  get today(): ReturnType<typeof summarize> & { totals: Readonly<KindTotals>; startMoney: number } {
    if (this.phase === 'settlement' && this.lastReport) {
      const r = this.lastReport;
      const totals: KindTotals = { ticket: r.ticketRevenue, 'ride-fare': r.rideRevenue, 'ride-cost': r.rideCosts, maintenance: r.maintenance, build: r.buildSpend, refund: r.refunds };
      return { ...summarize(totals), totals, startMoney: r.startMoney };
    }
    const totals = this.finance.todayTotals;
    return { ...summarize(totals), totals, startMoney: this.startMoney };
  }

  /** 遊樂設施今日營運（未營運時為 0） */
  rideToday(id: number): RideReport | null {
    const r = this.guests.rides.get(id);
    const s = this.rideStats.get(id) ?? (r ? this.emptyStats(id, r.placement.def.id, r.placement.def.name) : null);
    return s ? toRideReport(s) : null;
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  // —— 控制 ——

  /** 開始營業（只在準備中有效） */
  open(): boolean {
    if (this.phase !== 'preparing') return false;
    this.clock.phase = 'open';
    this.openTime = 0;
    this.clock.minute = this.config.openMinute;
    if (this.clock.speed === 0) this.clock.speed = 1;
    this.guests.setSpawning(true);
    this.emit();
    return true;
  }

  setSpeed(speed: number): boolean {
    if (!this.config.speeds.includes(speed as Speed)) return false;
    if (this.clock.speed === speed) return true;
    this.clock.speed = speed as Speed;
    this.emit();
    return true;
  }

  setTicketPrice(price: number): number {
    const p = this.guests.setTicketPrice(price);
    this.emit();
    return p;
  }

  setRidePrice(id: number, price: number): number | null {
    const p = this.guests.rides.setPrice(id, price);
    if (p !== null) this.emit();
    return p;
  }

  /** 下一日：保留資金、建築、道路、價格與設施設定，回到 09:00 準備中 */
  nextDay(): boolean {
    if (this.phase !== 'settlement') return false;
    this.clock.day++;
    this.clock.minute = this.config.openMinute;
    this.clock.phase = 'preparing';
    this.acc = 0;
    this.state.setDay(this.clock.day);
    this.emit();
    return true;
  }

  /**
   * 測試用：營業中直接設定時鐘（例如跳到 18:00 驗證閉園，或回到較早時間讓長時間的回歸測試維持營業）。
   * 只改變時間，不產生任何交易；遊戲介面不會呼叫。
   */
  debugSetMinute(minute: number): boolean {
    if (this.phase !== 'open') return false;
    const c = this.config;
    const m = Math.min(c.closeMinute, Math.max(c.openMinute, minute));
    this.openTime = (m - c.openMinute) / minutesPerSecond(c);
    this.clock.minute = m;
    this.emit();
    return true;
  }

  // —— 時間推進 ——

  /** 每個影格呼叫：現實秒數 × 速度倍率，以固定步長推進（影格過長時只推進上限，不追趕） */
  advance(realDt: number): void {
    const speed = this.clock.speed;
    if (speed === 0) return;
    const step = this.guests.config.fixedStep;
    this.acc += Math.max(0, Math.min(realDt, this.config.maxFrameSeconds)) * speed;
    while (this.acc >= step) {
      this.step(step);
      this.acc -= step;
    }
  }

  /** 直接推進指定模擬秒數（測試用；與 advance 相同的固定步長，忽略速度倍率） */
  simulate(seconds: number): void {
    const step = this.guests.config.fixedStep;
    for (let t = 0; t < seconds - 1e-9; t += step) this.step(step);
  }

  /** 推進到指定階段或超過秒數上限（測試用）；回傳實際模擬秒數 */
  simulateUntil(phase: ParkPhase, maxSeconds: number): number {
    const step = this.guests.config.fixedStep;
    let t = 0;
    while (this.phase !== phase && t < maxSeconds) {
      this.step(step);
      t += step;
    }
    return t;
  }

  step(dt: number): void {
    const c = this.config;
    const phase = this.clock.phase;
    if (phase === 'settlement') return;
    if (phase === 'open') {
      this.openTime += dt;
      this.clock.minute = Math.min(c.closeMinute, c.openMinute + this.openTime * minutesPerSecond(c));
      if (this.openTime >= c.dayRealSeconds - 1e-6) this.startClosing();
    }
    this.guests.step(dt);
    if (this.clock.phase === 'closing') {
      this.closingTime += dt;
      if (this.closingTime >= c.closingTimeout && this.guests.count > 0) this.evacuated += this.guests.evacuate();
      if (this.guests.count === 0 && this.ridesStopped()) this.settle();
    }
  }

  private startClosing(): void {
    this.clock.phase = 'closing';
    this.clock.minute = this.config.closeMinute;
    this.closingTime = 0;
    // 停止生成；尚未登乘（未付款）的遊客退出隊伍並離園，已付款者完成本輪後離開
    this.guests.setSpawning(false);
    this.emit();
  }

  private ridesStopped(): boolean {
    for (const r of this.guests.rides.all) if (r.phase !== 'idle') return false;
    return true;
  }

  /** 結算（每日只執行一次）：扣除維護費 → 產生報表 → 開始新的記帳日 */
  private settle(): void {
    if (this.settledDay === this.clock.day) return;
    this.settledDay = this.clock.day;
    this.finance.charge(this.config.dailyMaintenance, { kind: 'maintenance' });
    const { totals } = this.finance.closeDay();
    const sum = summarize(totals);
    for (const r of this.guests.rides.all) if (!this.rideStats.has(r.id)) this.rideStats.set(r.id, this.emptyStats(r.id, r.placement.def.id, r.placement.def.name));
    const report: DayReport = {
      day: this.clock.day,
      admissions: this.admissions,
      rejected: this.rejected,
      rejectReasons: { ...this.rejectReasons },
      ridesCompleted: this.ridesCompleted,
      ticketRevenue: totals.ticket,
      rideRevenue: totals['ride-fare'],
      rideCosts: totals['ride-cost'],
      maintenance: totals.maintenance,
      buildSpend: totals.build,
      refunds: totals.refund,
      ...sum,
      startMoney: this.startMoney,
      endMoney: this.state.money,
      evacuated: this.evacuated,
      rides: [...this.rideStats.values()].map(toRideReport),
    };
    this.reports.push(report);
    while (this.reports.length > this.config.historyDays) this.reports.shift();
    // 新的記帳日
    this.startMoney = this.state.money;
    this.admissions = 0;
    this.rejected = 0;
    this.rejectReasons = zeroReasons();
    this.ridesCompleted = 0;
    this.evacuated = 0;
    this.rideStats = new Map();
    this.clock.phase = 'settlement';
    this.emit();
  }

  private onGuestEvent(e: GuestEvent): void {
    switch (e.type) {
      case 'admit':
        this.admissions++;
        break;
      case 'reject':
        this.rejected++;
        this.rejectReasons[e.reason]++;
        break;
      case 'ride-end':
        this.ridesCompleted++;
        break;
      case 'fare': {
        const s = this.statsFor(e.placement.id, e.placement.def.id, e.placement.def.name);
        s.riders++;
        s.revenue += e.amount;
        break;
      }
      case 'ride-run': {
        const s = this.statsFor(e.placement.id, e.placement.def.id, e.placement.def.name);
        s.runs++;
        s.seats += e.capacity;
        s.cost += e.cost;
        break;
      }
      default:
        break;
    }
  }

  private statsFor(id: number, defId: string, name: string): RideDayStats {
    let s = this.rideStats.get(id);
    if (!s) {
      s = this.emptyStats(id, defId, name);
      this.rideStats.set(id, s);
    }
    return s;
  }

  private emptyStats(id: number, defId: string, name: string): RideDayStats {
    return { id, defId, name, riders: 0, runs: 0, seats: 0, revenue: 0, cost: 0 };
  }

  private emit(): void {
    for (const l of this.listeners) l();
  }
}

function toRideReport(s: RideDayStats): RideReport {
  return { id: s.id, defId: s.defId, name: s.name, riders: s.riders, runs: s.runs, revenue: s.revenue, cost: s.cost, net: s.revenue - s.cost, load: loadOf(s) };
}
