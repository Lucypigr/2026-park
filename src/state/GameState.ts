/** 已確認的經營規格常數（M01 僅用於顯示初始狀態）。 */
export const STARTING_MONEY = 50_000;

export interface ParkStatus {
  readonly money: number;
  readonly day: number;
  readonly guests: number;
  readonly isOpen: boolean;
}

type Listener = (status: ParkStatus) => void;

/**
 * 遊戲狀態容器。M02 起支援建造扣款／拆除退款；M03 起顯示園內遊客數；時間與營收於後續里程碑接入。
 */
export class GameState {
  private status: ParkStatus = { money: STARTING_MONEY, day: 1, guests: 0, isOpen: false };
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

  credit(amount: number): void {
    if (!Number.isFinite(amount) || amount <= 0) return;
    this.update({ money: this.status.money + amount });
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
