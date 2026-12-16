/**
 * 遊樂設施營運的集中設定（初始平衡數值）。M05 的門票、維護費、價格接受程度等見 economy/economyConfig.ts。
 * 只有列在 RIDE_SPECS 的設施具備營運功能；餐飲、服務、裝飾設施暫不營運。
 */
import type { RideRatings } from './rideRatings';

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
  /** M07-B：每完成一輪運轉扣除的耐久度（%）、一般保養費、故障維修費 */
  readonly wear: number;
  readonly maintCost: number;
  readonly repairCost: number;
  /**
   * M09-A 體驗評分設計值（0–100）：樂趣度／刺激度／暈眩度。預製設施固定不變，升級與外觀不改變；
   * 取得一律經由 rideRatings.ts 的 rideRatings()（未來自訂軌道設施改由軌道統計計算）。
   */
  readonly ratings: RideRatings;
}

/** 以建造資料的設施 id 為鍵 */
export const RIDE_SPECS: Readonly<Record<string, RideSpec>> = {
  carousel: { capacity: 12, duration: 15, queueMax: 24, price: 15, runCost: 12, wear: 2.5, maintCost: 25, repairCost: 80, ratings: { excitement: 45, intensity: 15, nausea: 10 } },
  'ferris-wheel': { capacity: 16, duration: 25, queueMax: 32, price: 25, runCost: 20, wear: 3, maintCost: 40, repairCost: 120, ratings: { excitement: 55, intensity: 20, nausea: 8 } },
  'pirate-ship': { capacity: 12, duration: 20, queueMax: 24, price: 20, runCost: 15, wear: 3, maintCost: 35, repairCost: 100, ratings: { excitement: 70, intensity: 65, nausea: 50 } },
  // —— M10 機械式設施（容量／運轉秒數／票價／營運成本／評分依 M10 規格；磨損與保養／維修費依價格與強度比照原有設施） ——
  'coffee-cups': { capacity: 12, duration: 12, queueMax: 24, price: 10, runCost: 8, wear: 2.5, maintCost: 20, repairCost: 70, ratings: { excitement: 50, intensity: 25, nausea: 35 } },
  'bumper-cars': { capacity: 16, duration: 18, queueMax: 32, price: 15, runCost: 14, wear: 3, maintCost: 30, repairCost: 90, ratings: { excitement: 65, intensity: 35, nausea: 20 } },
  'swing-chairs': { capacity: 16, duration: 18, queueMax: 32, price: 18, runCost: 16, wear: 3, maintCost: 35, repairCost: 100, ratings: { excitement: 65, intensity: 45, nausea: 35 } },
  'observation-tower': { capacity: 16, duration: 25, queueMax: 24, price: 18, runCost: 12, wear: 2.5, maintCost: 35, repairCost: 110, ratings: { excitement: 60, intensity: 20, nausea: 10 } },
  'drop-tower': { capacity: 12, duration: 16, queueMax: 24, price: 25, runCost: 25, wear: 3.5, maintCost: 50, repairCost: 160, ratings: { excitement: 80, intensity: 85, nausea: 55 } },
  'magic-carpet': { capacity: 16, duration: 18, queueMax: 32, price: 22, runCost: 20, wear: 3, maintCost: 40, repairCost: 130, ratings: { excitement: 72, intensity: 60, nausea: 40 } },
  'extreme-flipper': { capacity: 16, duration: 20, queueMax: 32, price: 28, runCost: 30, wear: 3.5, maintCost: 55, repairCost: 170, ratings: { excitement: 85, intensity: 90, nausea: 80 } },
  octopus: { capacity: 16, duration: 18, queueMax: 32, price: 20, runCost: 18, wear: 3, maintCost: 40, repairCost: 120, ratings: { excitement: 70, intensity: 50, nausea: 65 } },
  // —— M10 雲霄飛車：容量＝列車座位數；duration 為一趟運轉（出發檢查＋一圈）的實測秒數（未升級），
  //    實際營運以測試運轉的物理運轉表為準；加上登乘與下乘約等於規格的整輪週期（25／35／40／35 秒） ——
  'family-coaster': { capacity: 12, duration: 20, queueMax: 24, price: 20, runCost: 20, wear: 2.5, maintCost: 45, repairCost: 140, ratings: { excitement: 70, intensity: 35, nausea: 20 } },
  'wooden-coaster': { capacity: 20, duration: 31, queueMax: 40, price: 35, runCost: 40, wear: 3.5, maintCost: 80, repairCost: 260, ratings: { excitement: 85, intensity: 65, nausea: 45 } },
  'steel-coaster': { capacity: 24, duration: 33, queueMax: 48, price: 45, runCost: 60, wear: 4, maintCost: 110, repairCost: 340, ratings: { excitement: 92, intensity: 85, nausea: 65 } },
  'launch-coaster': { capacity: 24, duration: 29, queueMax: 48, price: 55, runCost: 80, wear: 4.5, maintCost: 150, repairCost: 450, ratings: { excitement: 95, intensity: 95, nausea: 75 } },
};

/**
 * M07-B 耐久度與保養規則（固定門檻，可預測；不使用隨機事故，也不逐影格判定）。
 *  66–100 正常、41–65 建議保養、大於 20 至 40 需要保養、20 以下（含）完成一輪後故障。
 */
export interface DurabilityRules {
  readonly max: number;
  /** 小於或等於此值：建議保養（自動派遣技師） */
  readonly recommendAt: number;
  /** 小於或等於此值：需要保養 */
  readonly needAt: number;
  /** 完成一輪後小於或等於此值：故障 */
  readonly brokenAt: number;
  /** 工作時間（模擬秒） */
  readonly maintTime: number;
  readonly repairTime: number;
  /** 技師抵達後等待乘客下乘的最長時間（防呆；超過即放棄並恢復營運） */
  readonly holdTimeout: number;
}

export const DURABILITY_RULES: DurabilityRules = {
  max: 100,
  recommendAt: 65,
  needAt: 40,
  brokenAt: 20,
  maintTime: 8,
  repairTime: 15,
  holdTimeout: 90,
};

/** 耐久度狀態 */
export type RideCondition = 'normal' | 'recommend' | 'need' | 'broken';

export const CONDITION_LABELS: Record<RideCondition, string> = {
  normal: '正常',
  recommend: '建議保養',
  need: '需要保養',
  broken: '故障',
};

/** 依耐久度與故障旗標判斷狀態（故障只在完成一輪後設定，因此以旗標為準） */
export function conditionOf(durability: number, broken: boolean, rules: DurabilityRules = DURABILITY_RULES): RideCondition {
  if (broken) return 'broken';
  if (durability <= rules.needAt) return 'need';
  if (durability <= rules.recommendAt) return 'recommend';
  return 'normal';
}

/** 保養工作種類：一般保養／故障維修 */
export type ServiceWork = 'maint' | 'repair';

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

/** 營運循環階段 */
export type RidePhase = 'idle' | 'boarding' | 'running' | 'unloading' | 'testing';

/**
 * 營運狀態：
 *  closed 停止營運、idle 等待遊客、boarding 遊客登乘、running 運轉中、unloading 遊客下乘；
 *  M10：testing 雲霄飛車空車測試運轉、untested 雲霄飛車尚未通過測試（不接待遊客）；
 *  M07-B：broken 故障（停止接待）、maintaining 保養中、repairing 維修中（技師抵達後，乘客下乘完畢才開始工作）。
 */
export type RideStatus = 'closed' | RidePhase | 'broken' | 'maintaining' | 'repairing' | 'untested';

export const RIDE_STATUS_LABELS: Record<RideStatus, string> = {
  closed: '停止營運',
  idle: '等待遊客',
  boarding: '遊客登乘',
  running: '運轉中',
  unloading: '遊客下乘',
  broken: '故障',
  maintaining: '保養中',
  repairing: '維修中',
  testing: '測試運轉中',
  untested: '尚未通過測試',
};

/**
 * M11 出發條件（玩家可在設施面板設定；null＝標準：沿用原有行為，第一位登乘後最多等待 boardWindow 秒）。
 * 設定後：滿座立即出發；達到最低載客率且沒有可立即登乘的遊客時出發；等待達到上限時只要有 1 位以上乘客就必定出發。
 */
export const DISPATCH_RULES = {
  minLoads: [0.25, 0.5, 0.75, 1] as const,
  maxWaits: [5, 10, 15] as const,
};

export type DispatchMinLoad = (typeof DISPATCH_RULES.minLoads)[number];
export type DispatchMaxWait = (typeof DISPATCH_RULES.maxWaits)[number];

export interface DispatchSetting {
  /** 最低載客率（0.25／0.5／0.75／1） */
  readonly minLoad: DispatchMinLoad;
  /** 最長等待秒數（模擬秒，第一位乘客登乘起算） */
  readonly maxWait: DispatchMaxWait;
}

export function isDispatchSetting(v: unknown): v is DispatchSetting {
  if (!v || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  return (DISPATCH_RULES.minLoads as readonly unknown[]).includes(o.minLoad) && (DISPATCH_RULES.maxWaits as readonly unknown[]).includes(o.maxWait);
}
