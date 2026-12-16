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

/**
 * M11 園區模擬容量（同時在園遊客上限）：玩家在準備中或每日結算時選擇，存於遊戲存檔。
 *  - 正式選項：輕量 50／標準 100／大型 150（新遊戲預設 100；v0.5.0 以前的舊存檔維持 50）。
 *  - 200 只作壓力測試（除錯介面或獨立測試建置），不出現在介面、不寫入存檔。
 * 容量不隨 FPS 或畫質自動改變（不同裝置的經營結果一致）；提高容量不增加潛在客源，只減少因人數上限無法入園。
 */
export const CAPACITY_RULES = {
  options: [50, 100, 150] as const,
  labels: { 50: '輕量', 100: '標準', 150: '大型' } as Readonly<Record<number, string>>,
  newGame: 100,
  legacy: 50,
  stress: 200,
} as const;
export type GuestCapacity = (typeof CAPACITY_RULES.options)[number];
export const isGuestCapacity = (n: unknown): n is GuestCapacity => (CAPACITY_RULES.options as readonly unknown[]).includes(n);
/** 視圖與緩衝區需配置的最大人數（含壓力測試） */
export const MAX_GUEST_SLOTS = CAPACITY_RULES.stress;
