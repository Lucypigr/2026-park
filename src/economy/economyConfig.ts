/**
 * M05 經濟與營運循環的集中設定（初始平衡數值，後續可統一調整）。
 * 遊樂設施的預設票價與每輪營運成本集中於 `rides/rideConfig.ts` 的 RIDE_SPECS。
 */

export type Speed = 0 | 1 | 2 | 4;

export interface EconomyConfig {
  /** 營業時間（遊戲內分鐘，自 00:00 起算） */
  readonly openMinute: number;
  readonly closeMinute: number;
  /** 1 倍速下完整營業時間對應的現實秒數 */
  readonly dayRealSeconds: number;
  /** 可選的時間倍率（0＝暫停） */
  readonly speeds: readonly Speed[];
  /** 預設入園門票 */
  readonly ticketPrice: number;
  /** 門票與設施價格可設定範圍（整數） */
  readonly priceMin: number;
  readonly priceMax: number;
  /** 園區每日基本維護費（結算前扣除一次；未來由員工、維修等成本擴充） */
  readonly dailyMaintenance: number;
  /**
   * 遊客價格接受程度：每位遊客入園時抽一次（固定種子亂數），之後不再改變。
   * 願意支付的最高價格＝參考價格 × 接受程度；參考價格＝預設門票／預設設施票價。
   */
  readonly toleranceMin: number;
  readonly toleranceMax: number;
  /** 閉園清場超過此模擬秒數仍有遊客（例如道路斷開受困），強制清場後結算 */
  readonly closingTimeout: number;
  /** 保留的歷史營業日數 */
  readonly historyDays: number;
  /** 每個影格最多推進的現實秒數（卡頓或背景返回不追趕） */
  readonly maxFrameSeconds: number;
}

export const ECONOMY: EconomyConfig = {
  openMinute: 9 * 60,
  closeMinute: 18 * 60,
  dayRealSeconds: 360,
  speeds: [0, 1, 2, 4],
  ticketPrice: 10,
  priceMin: 0,
  priceMax: 100,
  dailyMaintenance: 50,
  toleranceMin: 1.0,
  toleranceMax: 2.5,
  closingTimeout: 240,
  historyDays: 7,
  maxFrameSeconds: 0.5,
};

/** 遊戲分鐘／模擬秒（1 倍速 6 分鐘＝9 小時 → 1.5） */
export const minutesPerSecond = (c: EconomyConfig = ECONOMY) => (c.closeMinute - c.openMinute) / c.dayRealSeconds;

/** 價格限制在設定範圍內的整數 */
export function clampPrice(p: number, c: EconomyConfig = ECONOMY): number {
  if (!Number.isFinite(p)) return c.priceMin;
  return Math.min(c.priceMax, Math.max(c.priceMin, Math.round(p)));
}

export const fmtClock = (minute: number) => {
  const m = Math.floor(minute + 1e-6);
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};
