/** 已確認的經營規格常數（M01 僅用於顯示初始狀態）。 */
export const STARTING_MONEY = 50_000;

export interface ParkStatus {
  readonly money: number;
  readonly day: number;
  readonly guests: number;
}

type Listener = (status: ParkStatus) => void;

/**
 * 遊戲狀態容器：唯一的資金餘額、營業日與園內遊客數。
 * M05 起所有正式營運的資金變動都經由 economy/Finance（記帳）呼叫這裡；時間與開閉園由 economy/ParkOps 管理。
 */
export class GameState {
  private status: ParkStatus = { money: STARTING_MONEY, day: 1, guests: 0 };
  private readonly listeners = new Set<Listener>();

  get current(): ParkStatus {
    return this.status;
  }

  get money(): number {
    return this.status.money;
  }

  /** 扣款；金額不足或不合法時回傳 false 且不變更資金 */
  spend(amount: number): boolean {
    if (!Number.isFinite(amount) || amount < 0 || amount > this.status.money) return false;
    this.update({ money: this.status.money - amount });
    return true;
  }

  /** 園內遊客數（M03 測試模式；不涉及任何收入或支出） */
  setGuests(count: number): void {
    if (count === this.status.guests || !Number.isInteger(count) || count < 0) return;
    this.update({ guests: count });
  }

  /** 營運支出（設施營運成本、維護費）：一定扣除，資金可以變成負數 */
  charge(amount: number): void {
    if (!Number.isFinite(amount) || amount <= 0) return;
    this.update({ money: this.status.money - amount });
  }

  setDay(day: number): void {
    if (day !== this.status.day) this.update({ day });
  }

  credit(amount: number): void {
    if (!Number.isFinite(amount) || amount <= 0) return;
    this.update({ money: this.status.money + amount });
  }

  /** 讀檔／新遊戲：直接設定資金與營業日（不經過記帳，不屬於收支） */
  restore(money: number, day: number): void {
    this.update({ money, day, guests: 0 });
  }

  private update(patch: Partial<ParkStatus>): void {
    this.status = { ...this.status, ...patch };
    for (const l of this.listeners) l(this.status);
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    fn(this.status);
    return () => this.listeners.delete(fn);
  }
}
