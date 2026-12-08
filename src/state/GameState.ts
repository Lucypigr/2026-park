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
 * 遊戲狀態容器。M01 只有初始值，經濟、時間與遊客等系統於後續里程碑接入。
 */
export class GameState {
  private status: ParkStatus = { money: STARTING_MONEY, day: 1, guests: 0, isOpen: false };
  private readonly listeners = new Set<Listener>();

  get current(): ParkStatus {
    return this.status;
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    fn(this.status);
    return () => this.listeners.delete(fn);
  }
}
