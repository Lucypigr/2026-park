/**
 * M11 園區遊客容量（同時在園上限）：集中設定。
 *  - 正式選項：輕量 50、標準 100、大型 150；新遊戲預設標準 100，舊存檔（v9 以前）維持 50 並提示可以提升。
 *  - 200 人只保留為壓力測試選項（除錯介面與效能測試建置），不在介面開放、不寫入存檔。
 *  - 容量只在準備中或結算時調整，不隨 FPS 或裝置自動改變（不同裝置的經營結果一致）；與畫質設定分開。
 *  - 提高容量不增加客源：潛在遊客仍依聲望的既有生成規則，只減少「因人數上限未入園」。
 */
export type CapacityKey = 'light' | 'standard' | 'large';

export interface CapacityOption {
  readonly key: CapacityKey;
  readonly guests: number;
  readonly name: string;
  readonly note: string;
}

export const CAPACITY_OPTIONS: readonly CapacityOption[] = [
  { key: 'light', guests: 50, name: '輕量', note: '50 人：與 v0.5.0 以前相同，適合小型園區與效能較低的裝置' },
  { key: 'standard', guests: 100, name: '標準', note: '100 人：新遊戲預設' },
  { key: 'large', guests: 150, name: '大型', note: '150 人：大型園區（裝置負擔較高）' },
];

export const CAPACITY_RULES = {
  /** 新遊戲預設 */
  newGame: 100,
  /** v9 以前的舊存檔（當時上限 50） */
  legacy: 50,
  /** 壓力測試（不正式開放、不存檔） */
  stress: 200,
} as const;

/** 是否為正式容量選項（存檔驗證與介面使用） */
export function isCapacity(n: unknown): n is number {
  return typeof n === 'number' && CAPACITY_OPTIONS.some((o) => o.guests === n);
}

export function capacityOption(n: number): CapacityOption | null {
  return CAPACITY_OPTIONS.find((o) => o.guests === n) ?? null;
}
