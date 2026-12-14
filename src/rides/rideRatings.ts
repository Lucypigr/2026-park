/**
 * M09-A 遊樂設施體驗評分（不依賴 Three.js、不依賴 DOM）。
 *
 * 三項評分都是 0–100 的「描述性」數值，不是品質分數：
 *  - 樂趣度（excitement）：搭乘的有趣程度。
 *  - 刺激度（intensity）：速度、擺動、失重等強度；不是越高越好，適合程度因遊客而異（M09-B 偏好）。
 *  - 暈眩度（nausea）：搭乘後的不適感；不是品質評分。
 * 不得把三項平均成設施品質，也不得直接加入園區聲望。
 *
 * 評分來源：
 *  - 預製設施（目前三座）：rideConfig.RIDE_SPECS 的 `ratings` 設計值，固定不變，不做假的物理測量。
 *  - 未來自訂軌道設施：由軌道統計（速度、落差、加速度…）計算後，以 `measured` 提供給 rideRatings()。
 * 升級（營運效率／結構強化／乘坐舒適）與外觀不改變基礎評分（避免與舒適加成重複計算滿意度）。
 */
import { RIDE_SPECS } from './rideConfig';

export type RatingKey = 'excitement' | 'intensity' | 'nausea';
export const RATING_KEYS: readonly RatingKey[] = ['excitement', 'intensity', 'nausea'];

export interface RideRatings {
  readonly excitement: number;
  readonly intensity: number;
  readonly nausea: number;
}

export const RATING_MIN = 0;
export const RATING_MAX = 100;

/** 各評分的名稱與說明（介面文字） */
export const RATING_META: Readonly<Record<RatingKey, { readonly label: string; readonly en: string; readonly hint: string }>> = {
  excitement: { label: '樂趣度', en: 'Excitement', hint: '搭乘的有趣程度' },
  intensity: { label: '刺激度', en: 'Intensity', hint: '速度與擺動的強度；不是越高越好，適合程度因人而異' },
  nausea: { label: '暈眩度', en: 'Nausea', hint: '搭乘後的暈眩不適感；不是品質評分' },
};

export type RatingBandKey = 'very-low' | 'low' | 'medium' | 'high' | 'very-high';

export interface RatingBand {
  /** 下限（含） */
  readonly min: number;
  readonly key: RatingBandKey;
  readonly label: string;
}

/** 程度分級（可調整；依 min 由小到大，第一級 min 必須為 0） */
export const RATING_BANDS: readonly RatingBand[] = [
  { min: 0, key: 'very-low', label: '極低' },
  { min: 20, key: 'low', label: '低' },
  { min: 40, key: 'medium', label: '中等' },
  { min: 60, key: 'high', label: '高' },
  { min: 80, key: 'very-high', label: '極高' },
];

/** 限制在 0–100，四捨五入到小數 1 位；非有限數視為 0 */
export function clampRating(v: number): number {
  if (!Number.isFinite(v)) return RATING_MIN;
  return Math.round(Math.max(RATING_MIN, Math.min(RATING_MAX, v)) * 10) / 10;
}

export function isValidRatings(r: unknown): r is RideRatings {
  if (!r || typeof r !== 'object') return false;
  return RATING_KEYS.every((k) => {
    const v = (r as Record<string, unknown>)[k];
    return typeof v === 'number' && Number.isFinite(v) && v >= RATING_MIN && v <= RATING_MAX;
  });
}

/** 數值所屬的程度分級 */
export function ratingBand(value: number, bands: readonly RatingBand[] = RATING_BANDS): RatingBand {
  const v = clampRating(value);
  let out = bands[0];
  for (const b of bands) if (v >= b.min) out = b;
  return out;
}

/**
 * 評分對象：設施類型 id，以及（未來自訂軌道設施）實際測得的評分。
 * 已建造的設施與建造選單都經由此函式取得評分，確保兩處一致。
 */
export interface RatingSubject {
  readonly defId: string;
  readonly measured?: RideRatings | null;
}

/** 取得設施評分；不是遊樂設施（或自訂設施尚未測得）時回傳 null */
export function rideRatings(subject: RatingSubject | string): RideRatings | null {
  const s = typeof subject === 'string' ? { defId: subject } : subject;
  const src = s.measured ?? RIDE_SPECS[s.defId]?.ratings ?? null;
  if (!src) return null;
  return { excitement: clampRating(src.excitement), intensity: clampRating(src.intensity), nausea: clampRating(src.nausea) };
}

/** 簡短的設施體驗說明（介面文字；新增設施時一併加上） */
export const RIDE_EXPERIENCE_NOTES: Readonly<Record<string, string>> = {
  carousel: '低刺激、適合輕鬆搭乘',
  'ferris-wheel': '低刺激、觀景及休閒',
  'pirate-ship': '高刺激、較高暈眩感',
  'coffee-cups': '溫和旋轉、親子同樂',
  'bumper-cars': '輕鬆碰撞、適合全家',
  'swing-chairs': '旋轉飛高、微風拂面',
  'observation-tower': '緩緩升空、俯瞰全園',
  'drop-tower': '高空停頓後急速墜落',
  'magic-carpet': '大幅擺盪、短暫失重',
  'extreme-flipper': '雙臂翻轉、多次倒立',
  octopus: '起伏旋轉、暈眩感較高',
  'family-coaster': '低矮平緩、親子入門',
  'wooden-coaster': '大落差與空中時間山丘',
  'steel-coaster': '垂直迴環與傾斜轉彎',
  'launch-coaster': '瞬間彈射、高速山丘',
};

export interface RatingLine {
  readonly key: RatingKey;
  readonly label: string;
  readonly value: number;
  readonly band: RatingBand;
}

export interface RideExperience {
  readonly ratings: RideRatings;
  readonly lines: readonly RatingLine[];
  readonly note: string;
}

/** 介面用：三項評分、程度分級與體驗說明 */
export function rideExperience(subject: RatingSubject | string): RideExperience | null {
  const ratings = rideRatings(subject);
  if (!ratings) return null;
  const defId = typeof subject === 'string' ? subject : subject.defId;
  return {
    ratings,
    lines: RATING_KEYS.map((key) => ({ key, label: RATING_META[key].label, value: ratings[key], band: ratingBand(ratings[key]) })),
    note: RIDE_EXPERIENCE_NOTES[defId] ?? '',
  };
}
