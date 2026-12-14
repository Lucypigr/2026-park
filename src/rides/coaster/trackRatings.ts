/**
 * M10 依軌道實測統計修正雲霄飛車評分（可重複使用的評分介面；未來自訂軌道也走同一路徑）。
 *
 * 1. 由測試運轉統計計算「實測評分」：
 *    刺激度：G 力（正向、負向、側向）、最高速度（遞減報酬）、翻轉；
 *    暈眩度：側向 G、急彎、翻轉、負 G；
 *    樂趣度：長度、速度與落差（皆遞減報酬、有上限）、空中時間、翻轉，
 *            刺激度或暈眩度過高時扣分（不會因為「越快越好」而無限增加）。
 * 2. 最終評分＝設計值 + 0.5 ×（實測 − 設計值），修正幅度限制在 ±12，再限制在 0–100。
 *    因此保留設計值的定位，同時反映實際軌道表現；設計值與軌道表現差太多時只部分修正。
 * 升級與外觀不改變評分（只依未升級的測試統計）。
 */
import type { RideRatings } from '../rideRatings';
import { clampRating } from '../rideRatings';
import type { CoasterStats } from './physics';

export const TRACK_RATING_RULES = {
  /** 修正權重與上限 */
  blend: 0.5,
  maxCorrection: 12,
  /** 過高刺激度／暈眩度對樂趣度的扣分門檻與比例 */
  intensityCap: 92,
  nauseaCap: 85,
  overPenalty: 0.8,
} as const;

const sat = (x: number, k: number) => 1 - Math.exp(-Math.max(0, x) / k);

/** 只由軌道統計計算的評分（0–100，未混合設計值） */
export function measuredRatings(s: CoasterStats): RideRatings {
  const R = TRACK_RATING_RULES;
  const neg = Math.max(0, -s.minVertG);
  const intensity =
    6 + Math.max(0, s.maxVertG - 1) * 10 + neg * 14 + s.maxLatG * 9 + 34 * sat(s.maxSpeed, 45) + s.inversions * 10;
  const nausea = 4 + s.maxLatG * 12 + s.sharpTurns * 2.5 + s.inversions * 14 + neg * 10 + Math.max(0, s.maxVertG - 1) * 4;
  let excitement =
    30 + 20 * sat(s.length, 100) + 30 * sat(s.maxSpeed, 35) + 14 * sat(s.maxDrop, 8) + Math.min(12, s.airtime * 6) + Math.min(12, s.inversions * 8);
  excitement -= Math.max(0, intensity - R.intensityCap) * R.overPenalty + Math.max(0, nausea - R.nauseaCap) * R.overPenalty;
  return { excitement: clampRating(excitement), intensity: clampRating(intensity), nausea: clampRating(nausea) };
}

/** 設計值依實測統計修正後的最終評分 */
export function trackRatings(design: RideRatings, stats: CoasterStats): RideRatings {
  const R = TRACK_RATING_RULES;
  const m = measuredRatings(stats);
  const fix = (d: number, v: number) => clampRating(d + Math.max(-R.maxCorrection, Math.min(R.maxCorrection, (v - d) * R.blend)));
  return { excitement: fix(design.excitement, m.excitement), intensity: fix(design.intensity, m.intensity), nausea: fix(design.nausea, m.nausea) };
}
