import type { Wallet, WalletMemo } from '../build/ParkBuildings';
import type { GameState } from '../state/GameState';

/** 交易類型 */
export type FinanceKind =
  | 'ticket'
  | 'ride-fare'
  | 'ride-cost'
  | 'maintenance'
  | 'build'
  | 'refund'
  | 'food-sale'
  | 'food-cost'
  | 'staff-wage'
  | 'mechanic-wage'
  | 'ride-maint'
  | 'ride-repair'
  | 'ride-upgrade'
  | 'ride-skin'
  | 'land';

export const FINANCE_KINDS: readonly FinanceKind[] = [
  'ticket',
  'ride-fare',
  'food-sale',
  'ride-cost',
  'food-cost',
  'maintenance',
  'staff-wage',
  'mechanic-wage',
  'ride-maint',
  'ride-repair',
  'build',
  'ride-upgrade',
  'ride-skin',
  'land',
  'refund',
];

export const FINANCE_LABELS: Record<FinanceKind, string> = {
  ticket: '門票收入',
  'ride-fare': '設施收入',
  'food-sale': '餐飲收入',
  'ride-cost': '設施營運成本',
  'food-cost': '餐飲商品成本',
  maintenance: '園區維護費',
  'staff-wage': '清潔人員薪資',
  'mechanic-wage': '維修技師薪資',
  'ride-maint': '設施保養費',
  'ride-repair': '故障維修費',
  build: '建造支出',
  'ride-upgrade': '設施升級支出',
  'ride-skin': '外觀購買支出',
  land: '土地購買支出',
  refund: '拆除退款',
};

export interface FinanceRecord {
  /** 唯一編號（遞增） */
  readonly id: number;
  /** 歸屬的營業日與遊戲時間（分鐘） */
  readonly day: number;
  readonly minute: number;
  readonly kind: FinanceKind;
  /** 帶正負號：正數＝資金增加，負數＝資金減少 */
  readonly amount: number;
  readonly guestId?: number;
  readonly facilityId?: number;
}

/** 依類型累計的金額（皆為正數） */
export type KindTotals = Record<FinanceKind, number>;

export const zeroTotals = (): KindTotals => ({
  ticket: 0,
  'ride-fare': 0,
  'food-sale': 0,
  'ride-cost': 0,
  'food-cost': 0,
  maintenance: 0,
  'staff-wage': 0,
  'mechanic-wage': 0,
  'ride-maint': 0,
  'ride-repair': 0,
  build: 0,
  'ride-upgrade': 0,
  'ride-skin': 0,
  land: 0,
  refund: 0,
});

/** 收入類型（資金增加）；其餘為支出 */
const INCOME: ReadonlySet<FinanceKind> = new Set(['ticket', 'ride-fare', 'food-sale', 'refund']);

export interface FinanceClock {
  /** 交易歸屬的營業日（結算後的交易歸入下一日） */
  readonly ledgerDay: number;
  readonly minute: number;
}

/**
 * 統一財務：唯一的資金餘額仍由 GameState 保存，所有資金變動都經過這裡並寫入紀錄。
 *  - 建造（spend，資金不足拒絕）／退款（credit）／門票與設施收入（credit）／營運成本與維護費（charge，可為負數）。
 *  - 金額為 0 不建立紀錄（免費設施不產生假收入）。
 *  - 每日與全部時間的累計依類型分開保存（與紀錄清單無關）；最近紀錄只保留固定筆數，
 *    舊紀錄淘汰不影響當日、歷史報表與累計金額。
 */
export class Finance implements Wallet {
  private readonly state: GameState;
  private readonly clock: FinanceClock;
  private readonly recent: FinanceRecord[] = [];
  private readonly lifetime = zeroTotals();
  private readonly lifetimeCount = zeroTotals();
  private today = zeroTotals();
  private todayCount = zeroTotals();
  private nextId = 1;
  readonly limit: number;
  /** 起始資金（存檔驗證：目前資金＝起始資金＋累計淨額）；讀檔時由存檔還原 */
  startingMoney: number;
  private readonly listeners = new Set<(r: FinanceRecord) => void>();

  constructor(state: GameState, clock: FinanceClock, limit = 400) {
    this.state = state;
    this.clock = clock;
    this.limit = limit;
    this.startingMoney = state.money;
  }

  get money(): number {
    return this.state.money;
  }

  /** 投資扣款（建造、設施升級、外觀購買）：資金不足時拒絕且不記錄 */
  spend(amount: number, memo?: WalletMemo): boolean {
    if (!this.state.spend(amount)) return false;
    this.record(memo?.kind ?? 'build', -amount, memo);
    return true;
  }

  /** 收入（門票、設施票價、餐飲收入、拆除退款） */
  credit(amount: number, memo?: WalletMemo): void {
    if (!Number.isFinite(amount) || amount <= 0) return;
    this.state.credit(amount);
    this.record(memo?.kind ?? 'refund', amount, memo);
  }

  /** 營運支出（設施營運、維護費、商品成本、員工薪資、保養與維修費）：一定會扣除，資金可以變成負數 */
  charge(amount: number, memo?: WalletMemo): void {
    if (!Number.isFinite(amount) || amount <= 0) return;
    this.state.charge(amount);
    this.record(memo?.kind ?? 'maintenance', -amount, memo);
  }

  private record(kind: FinanceKind, amount: number, memo?: WalletMemo): void {
    if (amount === 0) return;
    const r: FinanceRecord = {
      id: this.nextId++,
      day: this.clock.ledgerDay,
      minute: this.clock.minute,
      kind,
      amount,
      ...(memo?.guestId !== undefined ? { guestId: memo.guestId } : {}),
      ...(memo?.facilityId !== undefined ? { facilityId: memo.facilityId } : {}),
    };
    this.recent.push(r);
    if (this.recent.length > this.limit) this.recent.shift();
    const abs = Math.abs(amount);
    this.today[kind] += abs;
    this.todayCount[kind]++;
    this.lifetime[kind] += abs;
    this.lifetimeCount[kind]++;
    for (const l of this.listeners) l(r);
  }

  subscribe(fn: (r: FinanceRecord) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** 目前營業日依類型累計（正數） */
  get todayTotals(): Readonly<KindTotals> {
    return this.today;
  }

  get todayCounts(): Readonly<KindTotals> {
    return this.todayCount;
  }

  /** 開始新的記帳日（結算完成時呼叫），回傳上一日的累計 */
  closeDay(): { totals: KindTotals; counts: KindTotals } {
    const out = { totals: this.today, counts: this.todayCount };
    this.today = zeroTotals();
    this.todayCount = zeroTotals();
    return out;
  }

  /** 全部時間的累計（正數） */
  totalOf(kind: FinanceKind): number {
    return this.lifetime[kind];
  }

  countOf(kind: FinanceKind): number {
    return this.lifetimeCount[kind];
  }

  /** 所有紀錄的帶號總和（對帳：期初資金 + 淨額 = 目前資金） */
  get net(): number {
    let s = 0;
    for (const k of FINANCE_KINDS) s += INCOME.has(k) ? this.lifetime[k] : -this.lifetime[k];
    return s;
  }

  get count(): number {
    return this.nextId - 1;
  }

  /** 存檔用：最近紀錄、累計與下一個交易編號（純資料） */
  snapshot(): FinanceSnapshot {
    return {
      nextId: this.nextId,
      lifetime: { ...this.lifetime },
      lifetimeCount: { ...this.lifetimeCount },
      today: { ...this.today },
      todayCount: { ...this.todayCount },
      recent: this.recent.map((r) => ({ ...r })),
    };
  }

  /** 讀檔／新遊戲：還原記帳資料（資金餘額由 GameState 另外還原，不產生交易） */
  restore(s: FinanceSnapshot): void {
    this.nextId = s.nextId;
    Object.assign(this.lifetime, s.lifetime);
    Object.assign(this.lifetimeCount, s.lifetimeCount);
    this.today = { ...s.today };
    this.todayCount = { ...s.todayCount };
    this.recent.length = 0;
    this.recent.push(...s.recent.slice(-this.limit).map((r) => ({ ...r })));
  }

  /** 最近的紀錄（舊 → 新） */
  get entries(): readonly FinanceRecord[] {
    return this.recent;
  }
}

export interface FinanceSnapshot {
  readonly nextId: number;
  readonly lifetime: KindTotals;
  readonly lifetimeCount: KindTotals;
  readonly today: KindTotals;
  readonly todayCount: KindTotals;
  readonly recent: FinanceRecord[];
}

/** 收入類型判斷（存檔驗證：紀錄的正負號必須與類型一致） */
export const isIncomeKind = (k: FinanceKind): boolean => INCOME.has(k);

/** 營業收入、成本、利潤與淨現金變化（依規格公式） */
export function summarize(t: Readonly<KindTotals>) {
  const operatingRevenue = t.ticket + t['ride-fare'] + t['food-sale'];
  // M07：營業成本＝設施營運成本＋園區維護費＋餐飲商品成本＋員工薪資（清潔人員＋維修技師）＋設施保養費＋故障維修費
  const wages = t['staff-wage'] + t['mechanic-wage'];
  const upkeep = t['ride-maint'] + t['ride-repair'];
  const operatingCost = t['ride-cost'] + t.maintenance + t['food-cost'] + wages + upkeep;
  const operatingProfit = operatingRevenue - operatingCost;
  // M08-B／M08-C：投資支出＝建造＋設施升級＋外觀購買＋土地購買（不計入營業成本）
  const investment = t.build + t['ride-upgrade'] + t['ride-skin'] + t.land;
  const netChange = operatingProfit - investment + t.refund;
  return { operatingRevenue, operatingCost, operatingProfit, netChange, wages, upkeep, investment };
}
