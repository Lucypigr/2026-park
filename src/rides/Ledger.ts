/**
 * 交易紀錄（M04 只有設施搭乘收入；M05 經濟系統可沿用同一格式加入其他收支類型）。
 * 只保留最近的明細，總額與筆數另外累計，長時間遊玩不會無限成長。
 */
export type TransactionKind = 'ride-fare';

export interface Transaction {
  readonly id: number;
  /** 模擬時間（秒） */
  readonly time: number;
  readonly kind: TransactionKind;
  /** 正數＝園區收入 */
  readonly amount: number;
  readonly guestId: number;
  readonly facilityId: number;
}

export class Ledger {
  private readonly recent: Transaction[] = [];
  private nextId = 1;
  private sum = 0;
  private n = 0;
  readonly limit: number;

  constructor(limit = 500) {
    this.limit = limit;
  }

  record(t: Omit<Transaction, 'id'>): Transaction {
    const tx: Transaction = { id: this.nextId++, ...t };
    this.recent.push(tx);
    if (this.recent.length > this.limit) this.recent.shift();
    this.sum += tx.amount;
    this.n++;
    return tx;
  }

  /** 累計收入 */
  get total(): number {
    return this.sum;
  }

  /** 累計筆數 */
  get count(): number {
    return this.n;
  }

  /** 最近的交易明細（舊 → 新） */
  get entries(): readonly Transaction[] {
    return this.recent;
  }
}
