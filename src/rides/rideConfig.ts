/**
 * 遊樂設施營運的集中設定（初始平衡數值）。M05 的門票、維護費、價格接受程度等見 economy/economyConfig.ts。
 * 只有列在 RIDE_SPECS 的設施具備營運功能；餐飲、服務、裝飾設施暫不營運。
 */

export interface RideSpec {
  /** 最大搭乘容量（座位數） */
  readonly capacity: number;
  /** 單次營運時間（秒） */
  readonly duration: number;
  /** 排隊人數上限 */
  readonly queueMax: number;
  /** 預設每人搭乘費用（也是遊客價格接受程度的參考價格；玩家可在 $0–100 間調整） */
  readonly price: number;
  /** 每輪營運成本（實際開始運轉時扣除一次，與搭乘人數無關；閒置、等待、暫停不收） */
  readonly runCost: number;
}

/** 以建造資料的設施 id 為鍵 */
export const RIDE_SPECS: Readonly<Record<string, RideSpec>> = {
  carousel: { capacity: 12, duration: 15, queueMax: 24, price: 15, runCost: 12 },
  'ferris-wheel': { capacity: 16, duration: 25, queueMax: 32, price: 25, runCost: 20 },
  'pirate-ship': { capacity: 12, duration: 20, queueMax: 24, price: 20, runCost: 15 },
};

export interface RideRules {
  /** 第一位遊客登乘後，最多再等待幾秒收集其他搭乘者 */
  readonly boardWindow: number;
  /** 相鄰兩位遊客登乘確認的間隔（秒，避免同時擠向同一位置） */
  readonly admitInterval: number;
  /** 排隊最多等待秒數，超過即離開隊伍並重新選擇目標 */
  readonly queueTimeout: number;
  /** 退出隊伍（超時／滿員）後，多久內不再選擇同一設施（秒） */
  readonly avoidCooldown: number;
  /** 摩天輪逐廂登乘／下乘時，每轉一格車廂的秒數 */
  readonly indexStep: number;
  /** 下乘時相鄰遊客起身的間隔（秒） */
  readonly unloadStagger: number;
  /** 下乘最短時間（秒） */
  readonly unloadMin: number;
  /** 遊客入園時攜帶的金錢範圍 */
  readonly guestMoneyMin: number;
  readonly guestMoneyMax: number;
}

export const DEFAULT_RIDE_RULES: RideRules = {
  boardWindow: 5,
  admitInterval: 0.3,
  queueTimeout: 30,
  avoidCooldown: 45,
  indexStep: 0.3,
  unloadStagger: 0.15,
  unloadMin: 1,
  guestMoneyMin: 100,
  guestMoneyMax: 200,
};

export const isRideDef = (defId: string): boolean => defId in RIDE_SPECS;

/**
 * 營運狀態：
 *  closed 停止營運、idle 等待遊客、boarding 遊客登乘、running 運轉中、unloading 遊客下乘。
 */
export type RideStatus = 'closed' | 'idle' | 'boarding' | 'running' | 'unloading';

export const RIDE_STATUS_LABELS: Record<RideStatus, string> = {
  closed: '停止營運',
  idle: '等待遊客',
  boarding: '遊客登乘',
  running: '運轉中',
  unloading: '遊客下乘',
};
