/**
 * M08-A 園區聲望與園區等級（不依賴 Three.js；本專案獨立設計的數值與公式）。
 *  - 聲望（0–100，初始 50）是長期指標，與當日評價（M06 平均滿意度）分開。
 *    每日結算一次：新聲望 = 舊聲望 + (當日評價 − 舊聲望) × 0.25 × 樣本權重；樣本權重 = min(有效樣本數 ÷ 10, 1)。
 *    當日評價已包含滿意度的所有扣分（清潔、餐飲、價格、排隊、故障…），這裡不重複扣分。
 *  - 園區等級依聲望門檻解鎖；只記錄歷史最高解鎖等級，聲望下降不收回。
 *  - 遊客吸引力倍率 = 0.5 + 聲望 ÷ 100；生成嘗試間隔 = 基準間隔 ÷ 倍率（每日開園時確定）。
 */

export interface ParkLevelDef {
  readonly level: number;
  readonly name: string;
  /** 解鎖所需聲望 */
  readonly threshold: number;
}

export const PARK_LEVELS: readonly ParkLevelDef[] = [
  { level: 1, name: '新興遊樂園', threshold: 0 },
  { level: 2, name: '地方遊樂園', threshold: 60 },
  { level: 3, name: '知名遊樂園', threshold: 75 },
  { level: 4, name: '區域級主題樂園', threshold: 85 },
  { level: 5, name: '頂級主題樂園', threshold: 95 },
];

export const MAX_LEVEL = PARK_LEVELS.length;

export interface ReputationRules {
  readonly initial: number;
  readonly min: number;
  readonly max: number;
  /** 每日向當日評價靠近的比例 */
  readonly rate: number;
  /** 樣本權重達到 1 所需的有效評價樣本數 */
  readonly fullSamples: number;
  /** 吸引力倍率 = base + 聲望 × perPoint */
  readonly attractionBase: number;
  readonly attractionPerPoint: number;
  /** 保存的聲望歷史日數 */
  readonly historyDays: number;
}

export const REPUTATION_RULES: ReputationRules = {
  initial: 50,
  min: 0,
  max: 100,
  rate: 0.25,
  fullSamples: 10,
  attractionBase: 0.5,
  attractionPerPoint: 0.01,
  historyDays: 30,
};

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** 聲望對應的等級（只依門檻，不考慮歷史最高） */
export function levelFor(reputation: number): number {
  let lv = 1;
  for (const d of PARK_LEVELS) if (reputation >= d.threshold) lv = d.level;
  return lv;
}

export function levelDef(level: number): ParkLevelDef {
  return PARK_LEVELS[clamp(Math.round(level), 1, MAX_LEVEL) - 1]!;
}

/** 遊客吸引力倍率（0.5–1.5） */
export function attractionOf(reputation: number, rules: ReputationRules = REPUTATION_RULES): number {
  return rules.attractionBase + clamp(reputation, rules.min, rules.max) * rules.attractionPerPoint;
}

/** 樣本權重 = min(樣本數 ÷ fullSamples, 1) */
export function sampleWeight(samples: number, rules: ReputationRules = REPUTATION_RULES): number {
  return samples > 0 ? Math.min(samples / rules.fullSamples, 1) : 0;
}

/** 一日的聲望更新（純函式）；沒有有效樣本（score 為 null 或 0 人）時維持原聲望 */
export function nextReputation(old: number, score: number | null, samples: number, rules: ReputationRules = REPUTATION_RULES): { value: number; weight: number } {
  const weight = score === null ? 0 : sampleWeight(samples, rules);
  if (weight <= 0 || score === null) return { value: old, weight: 0 };
  return { value: clamp(old + (clamp(score, 0, 100) - old) * rules.rate * weight, rules.min, rules.max), weight };
}

/** 一日的聲望結算紀錄（報表與歷史共用） */
export interface ReputationDay {
  readonly day: number;
  readonly before: number;
  readonly after: number;
  readonly delta: number;
  /** 當日評價（平均滿意度；無樣本為 null）與有效樣本數、樣本權重 */
  readonly rating: number | null;
  readonly samples: number;
  readonly weight: number;
  /** 結算後的歷史最高解鎖等級，與本日新解鎖的等級（由低到高） */
  readonly maxLevel: number;
  readonly unlocked: readonly number[];
}

export interface ReputationSnapshot {
  readonly value: number;
  readonly maxLevel: number;
  /** 最後一次更新聲望的營業日（防止重複更新） */
  readonly lastDay: number;
  readonly history: ReputationDay[];
}

/** 下一等級進度 */
export interface LevelProgress {
  readonly level: number;
  readonly name: string;
  /** 聲望目前對應的等級（可能低於已解鎖等級） */
  readonly currentLevel: number;
  readonly next: ParkLevelDef | null;
  /** 0–1：由目前等級門檻到下一等級門檻 */
  readonly progress: number;
  /** 距離下一等級還需要的聲望（已達最高等級為 0） */
  readonly remaining: number;
}

export class Reputation {
  readonly rules: ReputationRules;
  private val: number;
  private max: number;
  private last = 0;
  private hist: ReputationDay[] = [];

  constructor(rules: ReputationRules = REPUTATION_RULES) {
    this.rules = rules;
    this.val = rules.initial;
    this.max = levelFor(rules.initial);
  }

  get value(): number {
    return this.val;
  }

  /** 歷史最高解鎖等級 */
  get maxLevel(): number {
    return this.max;
  }

  get lastDay(): number {
    return this.last;
  }

  get history(): readonly ReputationDay[] {
    return this.hist;
  }

  get attraction(): number {
    return attractionOf(this.val, this.rules);
  }

  progress(): LevelProgress {
    const def = levelDef(this.max);
    const next = this.max < MAX_LEVEL ? levelDef(this.max + 1) : null;
    const remaining = next ? Math.max(0, next.threshold - this.val) : 0;
    const progress = next ? clamp((this.val - def.threshold) / (next.threshold - def.threshold), 0, 1) : 1;
    return { level: this.max, name: def.name, currentLevel: levelFor(this.val), next, progress, remaining };
  }

  /**
   * 每日結算時呼叫一次（同一營業日重複呼叫回傳 null、不改變聲望）。
   * 回傳本日紀錄（含新解鎖的等級）。
   */
  settle(day: number, rating: { score: number | null; samples: number }): ReputationDay | null {
    if (day <= this.last) return null;
    this.last = day;
    const before = this.val;
    const { value, weight } = nextReputation(before, rating.score, rating.samples, this.rules);
    this.val = value;
    const unlocked: number[] = [];
    const lv = levelFor(value);
    while (this.max < lv) {
      this.max++;
      unlocked.push(this.max);
    }
    const rec: ReputationDay = { day, before, after: value, delta: value - before, rating: weight > 0 ? rating.score : null, samples: rating.samples, weight, maxLevel: this.max, unlocked };
    this.hist.push(rec);
    while (this.hist.length > this.rules.historyDays) this.hist.shift();
    return rec;
  }

  snapshot(): ReputationSnapshot {
    return { value: this.val, maxLevel: this.max, lastDay: this.last, history: this.hist.map((h) => ({ ...h, unlocked: [...h.unlocked] })) };
  }

  restore(s: ReputationSnapshot): void {
    this.val = clamp(s.value, this.rules.min, this.rules.max);
    // 歷史最高等級不低於目前聲望對應的等級
    this.max = Math.max(clamp(Math.round(s.maxLevel), 1, MAX_LEVEL), levelFor(this.val));
    this.last = s.lastDay;
    this.hist = s.history.slice(-this.rules.historyDays).map((h) => ({ ...h, unlocked: [...h.unlocked] }));
  }

  /** 新遊戲 */
  reset(): void {
    this.restore({ value: this.rules.initial, maxLevel: 1, lastDay: 0, history: [] });
  }
}
