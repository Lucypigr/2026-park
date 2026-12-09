/**
 * 遊客模擬的集中設定。
 * 以下為 M03 測試參數，不是最終經營平衡數值；M04 之後可依需求調整或由關卡設定覆寫。
 */
export interface GuestConfig {
  /** 每隔幾秒嘗試生成一位遊客 */
  readonly spawnInterval: number;
  /** 園內遊客上限 */
  readonly maxGuests: number;
  /** 移動速度（格／秒） */
  readonly speedMin: number;
  readonly speedMax: number;
  /** 抵達設施後停留秒數 */
  readonly visitMin: number;
  readonly visitMax: number;
  /** 參觀幾個設施後離園 */
  readonly visitCountMin: number;
  readonly visitCountMax: number;
  /** 選擇目的地前的停頓秒數 */
  readonly thinkMin: number;
  readonly thinkMax: number;
  /** 無法恢復路徑（等待中）超過此秒數即清除遊客，避免永久卡死 */
  readonly waitTimeout: number;
  /** 遊樂設施相對其他設施被選中的權重（優先選擇遊樂設施） */
  readonly rideWeight: number;
  /** 模擬固定時間步長（秒） */
  readonly fixedStep: number;
  /** 每個影格最多執行的模擬步數（避免卡頓後追趕過多） */
  readonly maxStepsPerFrame: number;
  /** 道路變更後，每個模擬步最多重新檢查並重新尋路的遊客數 */
  readonly recheckBudget: number;
}

export const DEFAULT_GUEST_CONFIG: GuestConfig = {
  spawnInterval: 2,
  maxGuests: 50,
  speedMin: 1.2,
  speedMax: 1.8,
  visitMin: 2,
  visitMax: 4,
  visitCountMin: 2,
  visitCountMax: 4,
  thinkMin: 0.3,
  thinkMax: 0.8,
  waitTimeout: 30,
  rideWeight: 4,
  fixedStep: 1 / 30,
  maxStepsPerFrame: 4,
  recheckBudget: 12,
};

/** 可重現的亂數（mulberry32）；測試以固定種子取得相同結果。狀態可讀寫（存檔保存亂數狀態） */
export interface Rng {
  (): number;
  getState(): number;
  setState(state: number): void;
}

export function createRng(seed: number): Rng {
  let a = seed >>> 0;
  const rng = (() => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }) as Rng;
  rng.getState = () => a;
  rng.setState = (s: number) => {
    a = s >>> 0;
  };
  return rng;
}
