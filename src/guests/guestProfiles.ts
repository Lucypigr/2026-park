import type { RideRatings } from '../rides/rideRatings';

/**
 * M09-B 遊客個性、設施偏好、價值判斷與暈眩的集中設定與純函式（不依賴 Three.js、不依賴 GuestManager）。
 * 所有數值為 Tiny Park Tycoon 自行設計的初始平衡值，不是 RCT 系列的原版數值。
 *  - 個性只描述偏好（理想刺激度、可接受刺激度上限、暈眩耐受度），不綁定特定設施；
 *    任何有體驗評分（rideRatings）的設施都直接參與計算，新增設施不需修改這裡。
 *  - 刺激度不是越高越好：偏好分數看「與理想刺激度的距離」，超過上限才視為不適合。
 */

export type ProfileKey = 'casual' | 'balanced' | 'thrill';
export const PROFILE_KEYS: readonly ProfileKey[] = ['casual', 'balanced', 'thrill'];

export interface GuestProfileDef {
  readonly key: ProfileKey;
  readonly label: string;
  /** 生成比例（三種合計 1） */
  readonly share: number;
  /** 理想刺激度 */
  readonly idealIntensity: number;
  /** 可接受刺激度上限（設施刺激度超過即不適合） */
  readonly maxIntensity: number;
  /** 暈眩耐受度範圍（每位遊客在範圍內抽一次） */
  readonly toleranceMin: number;
  readonly toleranceMax: number;
}

export const GUEST_PROFILES: Readonly<Record<ProfileKey, GuestProfileDef>> = {
  casual: { key: 'casual', label: '休閒型', share: 0.35, idealIntensity: 15, maxIntensity: 55, toleranceMin: 20, toleranceMax: 45 },
  balanced: { key: 'balanced', label: '均衡型', share: 0.4, idealIntensity: 40, maxIntensity: 80, toleranceMin: 45, toleranceMax: 70 },
  thrill: { key: 'thrill', label: '刺激型', share: 0.25, idealIntensity: 70, maxIntensity: 100, toleranceMin: 65, toleranceMax: 90 },
};

/** 每位遊客的個人特徵（入園前決定，本次入園期間不變） */
export interface GuestTraits {
  readonly profile: ProfileKey;
  readonly idealIntensity: number;
  readonly maxIntensity: number;
  /** 暈眩耐受度 0–100（越高越不容易暈） */
  readonly nauseaTolerance: number;
}

/**
 * 由兩個 [0,1) 亂數決定個性與耐受度（呼叫端以固定種子亂數提供，結果可重現）。
 * 依 PROFILE_KEYS 順序累加比例；耐受度取整數（顯示與測試一致）。
 */
export function drawTraits(u1: number, u2: number, profiles: Readonly<Record<ProfileKey, GuestProfileDef>> = GUEST_PROFILES): GuestTraits {
  let acc = 0;
  let def = profiles[PROFILE_KEYS[PROFILE_KEYS.length - 1]];
  const total = PROFILE_KEYS.reduce((s, k) => s + profiles[k].share, 0);
  for (const k of PROFILE_KEYS) {
    acc += profiles[k].share / total;
    if (u1 < acc) {
      def = profiles[k];
      break;
    }
  }
  const tol = Math.round(def.toleranceMin + u2 * (def.toleranceMax - def.toleranceMin + 1) - 0.5);
  return {
    profile: def.key,
    idealIntensity: def.idealIntensity,
    maxIntensity: def.maxIntensity,
    nauseaTolerance: Math.min(def.toleranceMax, Math.max(def.toleranceMin, tol)),
  };
}

// —— 設施偏好評分 ——

export type PreferenceFactor = 'excitement' | 'intensity' | 'nausea' | 'value' | 'queue' | 'distance';
export const PREFERENCE_FACTORS: readonly PreferenceFactor[] = ['excitement', 'intensity', 'nausea', 'value', 'queue', 'distance'];

export interface PreferenceRules {
  /** 各項（皆標準化為 0–100）的權重，合計 1 */
  readonly weights: Readonly<Record<PreferenceFactor, number>>;
  /**
   * 尚未體驗過的設施類型：偏好分數加分（0–100 尺度）。
   * 同一座設施本次入園仍只搭乘一次（沿用 M03「不重複參觀」，不會因偏好分數高而重複搭乘）；
   * 已搭過同類型的另一座設施（例如第二座旋轉木馬）視為已體驗：不加分，且權重 × experiencedFactor。
   */
  readonly unvisitedBonus: number;
  readonly experiencedFactor: number;
  /** 選擇權重＝rideWeight ×（偏好分數 ÷ scoreRef）^sharpness：分數差距放大為選擇機率差距 */
  readonly scoreRef: number;
  readonly sharpness: number;
  /** 排隊等待：預估秒數 ≥ waitScale 時排隊分數為 0 */
  readonly waitScale: number;
  /** 距離：分數＝100 ÷ (1 + 道路距離 ÷ distanceScale) */
  readonly distanceScale: number;
  /** 價格價值：分數＝感知品質 ×（valueFree − valueSlope × 票價／基準票價），限制 0–100 */
  readonly valueFree: number;
  readonly valueSlope: number;
  /** 基準票價為 0 但設定了票價時，視為的票價比例（避免除以零） */
  readonly zeroBaseRatio: number;
}

export const PREFERENCE_RULES: PreferenceRules = {
  weights: { excitement: 0.25, intensity: 0.3, nausea: 0.15, value: 0.15, queue: 0.1, distance: 0.05 },
  unvisitedBonus: 15,
  experiencedFactor: 0.5,
  scoreRef: 70,
  sharpness: 3,
  waitScale: 90,
  distanceScale: 20,
  valueFree: 1.5,
  valueSlope: 0.5,
  zeroBaseRatio: 2,
};

/** 搭乘後滿意度的刺激度適配修正（M06 基礎 +8 另計） */
export interface FitRules {
  readonly goodAt: number;
  readonly poorBelow: number;
  readonly goodBonus: number;
  readonly poorPenalty: number;
}

export const FIT_RULES: FitRules = { goodAt: 80, poorBelow: 50, goodBonus: 3, poorPenalty: 3 };

/** 暈眩規則（0–100，越高越不舒服；以模擬秒計算） */
export interface NauseaRules {
  /** 搭乘完成增加量＝設施暈眩度 ×（gainBase + gainScale ×（1 − 耐受度／100）） */
  readonly gainBase: number;
  readonly gainScale: number;
  /** 一般非搭乘狀態每模擬秒恢復；實際坐在長椅上改用 benchRecover（取代，不相加） */
  readonly recover: number;
  readonly benchRecover: number;
  /** 行為門檻：輕微不適、明顯不適、嚴重不適 */
  readonly mildAt: number;
  readonly strongAt: number;
  readonly severeAt: number;
  /** 輕微不適時，暈眩度 ≥ mildRideNausea 的設施選擇權重 × mildFactor */
  readonly mildRideNausea: number;
  readonly mildFactor: number;
  /** 明顯不適時，避開暈眩度高於此值的設施 */
  readonly strongMaxRideNausea: number;
  /** 長椅休息：因暈眩坐下時，坐到暈眩值 ≤ restTarget 為止（至少長椅原本的使用秒數，最多 restMax 秒） */
  readonly restTarget: number;
  readonly restMax: number;
  /** 長椅選擇權重（明顯不適起考慮；嚴重不適列為迫切） */
  readonly restWeight: number;
  /** 嚴重不適但長椅暫時全滿：原地休息 restWait 秒後再找；連續 restTries 次仍找不到就提早離園 */
  readonly restWait: number;
  readonly restTries: number;
  /** 滿意度：暈眩值 ≥ strongAt 扣 strongPenalty、≥ severeAt 扣 severePenalty（同一原因冷卻，不疊加） */
  readonly strongPenalty: number;
  readonly severePenalty: number;
  /** 休息後下降至少這麼多才顯示「舒服多了」 */
  readonly relievedDrop: number;
}

export const NAUSEA_RULES: NauseaRules = {
  gainBase: 0.15,
  gainScale: 0.6,
  recover: 0.15,
  benchRecover: 0.6,
  mildAt: 30,
  strongAt: 60,
  severeAt: 80,
  mildRideNausea: 30,
  mildFactor: 0.5,
  strongMaxRideNausea: 30,
  restTarget: 20,
  restMax: 60,
  restWeight: 3,
  restWait: 5,
  restTries: 3,
  strongPenalty: 3,
  severePenalty: 5,
  relievedDrop: 10,
};

export type NauseaLevel = 'normal' | 'mild' | 'strong' | 'severe';
export const NAUSEA_LEVEL_LABELS: Record<NauseaLevel, string> = { normal: '正常', mild: '輕微不適', strong: '明顯不適', severe: '嚴重不適' };

export function nauseaLevel(v: number, r: NauseaRules = NAUSEA_RULES): NauseaLevel {
  if (v >= r.severeAt) return 'severe';
  if (v >= r.strongAt) return 'strong';
  if (v >= r.mildAt) return 'mild';
  return 'normal';
}

const clamp100 = (v: number) => (Number.isFinite(v) ? Math.min(100, Math.max(0, v)) : 0);

/** 完成一次搭乘的暈眩增加量 */
export function nauseaGain(rideNausea: number, tolerance: number, r: NauseaRules = NAUSEA_RULES): number {
  return clamp100(clamp100(rideNausea) * (r.gainBase + r.gainScale * (1 - clamp100(tolerance) / 100)));
}

/** 刺激度適配：100 − |設施刺激度 − 理想刺激度| */
export function intensityFit(intensity: number, ideal: number): number {
  return clamp100(100 - Math.abs(clamp100(intensity) - clamp100(ideal)));
}

/** 搭乘後滿意度的適配修正（+3／0／−3） */
export function fitAdjustment(fit: number, r: FitRules = FIT_RULES): number {
  if (fit >= r.goodAt) return r.goodBonus;
  if (fit < r.poorBelow) return -r.poorPenalty;
  return 0;
}

/** 價格價值（0–100）：感知品質 ×（valueFree − valueSlope × 票價比例）；免費為最高，票價越高越低 */
export function priceValue(quality: number, price: number, basePrice: number, r: PreferenceRules = PREFERENCE_RULES): number {
  const p = Number.isFinite(price) && price > 0 ? price : 0;
  const ratio = p === 0 ? 0 : basePrice > 0 ? p / basePrice : r.zeroBaseRatio;
  return clamp100(clamp100(quality) * (r.valueFree - r.valueSlope * ratio));
}

/** 偏好評分的輸入（一位遊客 × 一座設施；呼叫端已完成可行性篩選） */
export interface RideChoiceInput {
  readonly ratings: RideRatings;
  /** 實際票價與基準票價（設定資料的預設票價） */
  readonly price: number;
  readonly basePrice: number;
  /** 預估排隊等待（模擬秒） */
  readonly waitSeconds: number;
  /** 道路距離（格） */
  readonly distance: number;
  /** 本次入園已搭乘過同類型設施的次數（0＝尚未體驗過這種設施） */
  readonly typeRidden: number;
}

export interface GuestChoiceState {
  readonly traits: GuestTraits;
  /** 目前暈眩值 */
  readonly nausea: number;
}

export interface RideScore {
  /** 各項標準化分數（0–100） */
  readonly parts: Readonly<Record<PreferenceFactor, number>>;
  /** 加權合計（0–100）＋未搭乘加分 */
  readonly score: number;
  /** 選擇權重倍率（乘上 guestConfig.rideWeight；已含已體驗類型與輕微不適倍率） */
  readonly weight: number;
  /** 刺激度適配（搭乘後滿意度修正使用） */
  readonly fit: number;
  /** 加權貢獻最大的項目（或「尚未搭乘」） */
  readonly reason: PreferenceFactor | 'unvisited';
}

/**
 * 偏好評分（純函式）。各項標準化為 0–100：
 *  excitement 樂趣度；intensity 100 − |刺激度 − 理想|；
 *  nausea 100 ×（1 − 預估搭乘後暈眩值 ÷ 耐受度），已計入目前暈眩值；
 *  value 價格價值（感知品質＝(樂趣度＋刺激度適配)/2）；queue 100 ×（1 − 預估等待 ÷ waitScale）；distance 100 ÷ (1 + 距離 ÷ distanceScale)。
 */
export function scoreRide(g: GuestChoiceState, c: RideChoiceInput, pr: PreferenceRules = PREFERENCE_RULES, nr: NauseaRules = NAUSEA_RULES): RideScore {
  const t = g.traits;
  const ex = clamp100(c.ratings.excitement);
  const fit = intensityFit(c.ratings.intensity, t.idealIntensity);
  const projected = clamp100(g.nausea + nauseaGain(c.ratings.nausea, t.nauseaTolerance, nr));
  const naus = clamp100(100 * (1 - projected / Math.max(1, t.nauseaTolerance)));
  const value = priceValue((ex + fit) / 2, c.price, c.basePrice, pr);
  const wait = Number.isFinite(c.waitSeconds) ? Math.max(0, c.waitSeconds) : pr.waitScale;
  const queue = clamp100(100 * (1 - wait / pr.waitScale));
  const dist = Number.isFinite(c.distance) ? Math.max(0, c.distance) : 1e9;
  const distance = clamp100(100 / (1 + dist / pr.distanceScale));
  const parts: Record<PreferenceFactor, number> = { excitement: ex, intensity: fit, nausea: naus, value, queue, distance };
  let sum = 0;
  let reason: PreferenceFactor | 'unvisited' = 'excitement';
  let best = -1;
  for (const k of PREFERENCE_FACTORS) {
    const v = pr.weights[k] * parts[k];
    sum += v;
    // 同分時依 PREFERENCE_FACTORS 順序取第一個（穩定）
    if (v > best + 1e-9) {
      best = v;
      reason = k;
    }
  }
  const fresh = c.typeRidden === 0;
  const score = sum + (fresh ? pr.unvisitedBonus : 0);
  if (fresh && pr.unvisitedBonus > best) reason = 'unvisited';
  let weight = Math.pow(Math.max(0, score) / pr.scoreRef, pr.sharpness);
  if (!fresh) weight *= pr.experiencedFactor;
  if (g.nausea >= nr.mildAt && c.ratings.nausea >= nr.mildRideNausea) weight *= nr.mildFactor;
  return { parts, score, weight, fit, reason };
}

/** 選擇理由（遊客面板顯示） */
export const CHOICE_REASON_LABELS: Record<PreferenceFactor | 'unvisited', string> = {
  excitement: '樂趣度高',
  intensity: '刺激程度符合喜好',
  nausea: '不容易暈',
  value: '價格划算',
  queue: '排隊人少',
  distance: '距離近',
  unvisited: '還沒玩過這種設施',
};

/** 想法文字（依實際事件顯示；顯示想法不等於扣滿意度） */
export const PROFILE_THOUGHTS = {
  fit: '這個設施剛好適合我！',
  likeIntensity: '我喜歡這種刺激程度。',
  worth: '這趟體驗很值得。',
  tooIntense: '這個設施對我來說太刺激了。',
  wantMore: '我想玩更刺激的設施。',
  notWorth: '這個價格不太值得。',
  dizzy: '我有點頭暈。',
  needRest: '我需要找地方休息。',
  sick: '頭暈得不太舒服。',
  verySick: '頭暈得很難受……',
  relieved: '休息之後舒服多了。',
  tooDizzy: '頭太暈了，先回家休息。',
} as const;
