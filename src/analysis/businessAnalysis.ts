import type { DayReport } from '../economy/ParkOps';

/**
 * M11：經營分析（不依賴 DOM 與 Three.js，可單元測試）。
 *
 * 資料來源只有已完成的每日報表（`DayReport`，與 Finance 對帳一致）與目前園區的設施清單；
 * 建議一律由固定門檻判斷，不使用亂數，並附上依據的數字。投資回收期為估算，明確標示。
 */
export const ANALYSIS_RULES = {
  /** 分析的營業日數（最近 N 日，不足時使用全部） */
  days: 7,
  /** 投資回收期至少需要的營業日數 */
  paybackMinDays: 3,
  /** 容量不足：因人數已滿未入園 ≥ 潛在客源的 5% 且 ≥ 10 人 */
  capacityShare: 0.05,
  capacityMin: 10,
  /** 家庭設施不足：家庭成員 ≥ 入園人數的 20%，且兒童可搭乘（刺激度 ≤ 40）的遊樂設施少於 2 座 */
  familyShare: 0.2,
  kidRideMin: 2,
  kidIntensity: 40,
  /** 排隊過長：平均排隊 > 90 秒，或放棄排隊 ≥ 搭乘人次的 10%（且 ≥ 5 人） */
  waitLong: 90,
  abandonShare: 0.1,
  abandonMin: 5,
  /** 使用率低：平均滿座率 < 30% 且運轉 ≥ 5 輪 */
  loadLow: 0.3,
  loadMinRuns: 5,
  /** 餐飲／廁所不足：相關不滿原因影響 ≥ 5 人，或入園 ≥ 20 人卻沒有此類設施 */
  needGuests: 5,
  needAdmissions: 20,
  /** 持續虧損：每日都虧損且至少 3 日資料 */
  lossDays: 3,
} as const;

export interface AnalysisRide {
  readonly id: number;
  readonly name: string;
  /** 目前刺激度（判斷兒童可搭乘） */
  readonly intensity: number;
}

export interface AnalysisContext {
  /** 累計投資：建造＋升級＋外觀＋土地 − 拆除退款（Finance 全期累計） */
  readonly investment: number;
  readonly capacity: number;
  readonly maxCapacity: number;
  /** 目前的遊樂設施 */
  readonly rides: readonly AnalysisRide[];
  /** 目前的餐飲（漢堡店、飲料店）與廁所數量 */
  readonly foodShops: number;
  readonly restrooms: number;
}

export interface RideAnalysis {
  readonly id: number;
  readonly name: string;
  readonly days: number;
  readonly riders: number;
  readonly runs: number;
  readonly revenue: number;
  /** 營運成本＋保養維修費 */
  readonly cost: number;
  readonly net: number;
  /** 平均滿座率（搭乘人數 ÷ 提供座位）；沒有運轉為 null */
  readonly load: number | null;
  /** 平均排隊秒數（依登乘人數加權）；沒有資料為 null */
  readonly waitAvg: number | null;
  readonly waitMax: number;
  readonly abandons: number;
  /** 每日都虧損的天數（連續計算到最近一日） */
  readonly lossStreak: number;
}

export interface Suggestion {
  readonly key: 'capacity' | 'family' | 'queue' | 'load' | 'food' | 'restroom' | 'loss';
  readonly tone: 'warn' | 'info';
  readonly text: string;
}

export interface Analysis {
  readonly days: number;
  readonly firstDay: number | null;
  readonly lastDay: number | null;
  /** 潛在遊客（有客源資料的日數合計；沒有資料為 null） */
  readonly potential: number | null;
  readonly admissions: number;
  readonly capacityTurned: number | null;
  /** 價格（門票、設施票價、預算不足）與設施偏好（沒有可遊玩、刺激度不符）未入園 */
  readonly priceRejected: number;
  readonly preferenceRejected: number;
  readonly stayAvg: number | null;
  readonly ridesPerGuest: number | null;
  readonly spendPerGuest: number | null;
  readonly operatingRevenue: number;
  readonly operatingCost: number;
  readonly operatingProfit: number;
  readonly avgDailyProfit: number | null;
  readonly rides: readonly RideAnalysis[];
  readonly investment: number;
  /** 投資回收期估算（營業日）；無法估算時 null 並附原因 */
  readonly payback: { readonly days: number | null; readonly reason: string | null };
  readonly suggestions: readonly Suggestion[];
}

const sum = <T>(list: readonly T[], f: (x: T) => number) => list.reduce((s, x) => s + f(x), 0);
const money = (n: number) => `${n < 0 ? '−' : ''}$${Math.abs(Math.round(n)).toLocaleString('en-US')}`;
const pct = (v: number) => `${Math.round(v * 100)}%`;

export function analyze(history: readonly DayReport[], ctx: AnalysisContext): Analysis {
  const R = ANALYSIS_RULES;
  const reports = history.slice(-R.days);
  const n = reports.length;
  const withDemand = reports.filter((r) => r.demand);
  const potential = withDemand.length ? sum(withDemand, (r) => r.demand!.potential) : null;
  const capacityTurned = withDemand.length ? sum(withDemand, (r) => r.demand!.capacity) : null;
  const admissions = sum(reports, (r) => r.admissions);
  const priceRejected = sum(reports, (r) => r.rejectReasons['ticket-price'] + r.rejectReasons['ride-price'] + r.rejectReasons['no-money']);
  const preferenceRejected = sum(reports, (r) => r.rejectReasons['no-ride'] + r.rejectReasons.intensity);
  const withStay = reports.filter((r) => r.stay && r.stay.n > 0);
  const stayN = sum(withStay, (r) => r.stay!.n);
  const stayAvg = stayN ? sum(withStay, (r) => r.stay!.avg! * r.stay!.n) / stayN : null;
  const spend = sum(reports, (r) => r.totals.ticket + r.totals['ride-fare'] + r.totals['food-sale']);
  const operatingRevenue = sum(reports, (r) => r.operatingRevenue);
  const operatingCost = sum(reports, (r) => r.operatingCost);
  const operatingProfit = sum(reports, (r) => r.operatingProfit);
  const avgDailyProfit = n ? operatingProfit / n : null;

  // —— 各設施（依目前設施編號彙整；已拆除的設施也列出，名稱取報表） ——
  const byId = new Map<number, { name: string; days: number; riders: number; runs: number; revenue: number; cost: number; seats: number; seatsKnown: boolean; waitSum: number; waitN: number; waitMax: number; abandons: number; nets: number[] }>();
  for (const r of reports) {
    for (const x of r.rides) {
      let a = byId.get(x.id);
      if (!a) {
        a = { name: x.name, days: 0, riders: 0, runs: 0, revenue: 0, cost: 0, seats: 0, seatsKnown: true, waitSum: 0, waitN: 0, waitMax: 0, abandons: 0, nets: [] };
        byId.set(x.id, a);
      }
      a.days++;
      a.riders += x.riders;
      a.runs += x.runs;
      a.revenue += x.revenue;
      a.cost += x.cost + x.upkeep;
      if (x.queue) {
        a.seats += x.queue.seats;
        if (x.queue.waitAvg !== null) {
          a.waitSum += x.queue.waitAvg * x.riders;
          a.waitN += x.riders;
        }
        a.waitMax = Math.max(a.waitMax, x.queue.waitMax);
        a.abandons += x.queue.abandons;
      } else a.seatsKnown = false;
      a.nets.push(x.revenue - x.cost - x.upkeep);
    }
  }
  const rides: RideAnalysis[] = [...byId.entries()].map(([id, a]) => {
    let lossStreak = 0;
    for (let i = a.nets.length - 1; i >= 0 && a.nets[i]! < 0; i--) lossStreak++;
    // 滿座率：有座位資料時以座位計算，舊報表沒有座位資料時無法計算
    const load = a.runs > 0 && a.seatsKnown && a.seats > 0 ? a.riders / a.seats : null;
    return {
      id,
      name: a.name,
      days: a.days,
      riders: a.riders,
      runs: a.runs,
      revenue: a.revenue,
      cost: a.cost,
      net: a.revenue - a.cost,
      load,
      waitAvg: a.waitN ? a.waitSum / a.waitN : null,
      waitMax: a.waitMax,
      abandons: a.abandons,
      lossStreak,
    };
  });
  rides.sort((a, b) => b.net - a.net || a.id - b.id);

  // —— 投資回收期（估算） ——
  let payback: Analysis['payback'];
  if (n < R.paybackMinDays) payback = { days: null, reason: `樣本不足（需要至少 ${R.paybackMinDays} 個完成的營業日，目前 ${n} 日）` };
  else if (!avgDailyProfit || avgDailyProfit <= 0) payback = { days: null, reason: '近期營業利潤為虧損或 0，無法估算' };
  else payback = { days: ctx.investment / avgDailyProfit, reason: null };

  // —— 建議（固定門檻；只在有實際數據時提出） ——
  const suggestions: Suggestion[] = [];
  if (n > 0) {
    if (potential && capacityTurned !== null && capacityTurned >= R.capacityMin && capacityTurned / potential >= R.capacityShare) {
      suggestions.push({
        key: 'capacity',
        tone: 'warn',
        text:
          `容量不足：近 ${n} 日有 ${capacityTurned} 人因園內人數已滿未入園（占潛在客源 ${pct(capacityTurned / potential)}）。` +
          (ctx.capacity < ctx.maxCapacity ? `可在「營運」把園區容量由 ${ctx.capacity} 人提高（不增加客源，只減少容量不足）` : `已是最大容量 ${ctx.capacity} 人，可提高門票分散人潮`),
      });
    }
    const family = sum(reports, (r) => r.groups?.byType.family.guests ?? 0);
    const withGroups = reports.filter((r) => r.groups);
    const groupAdmissions = sum(withGroups, (r) => r.admissions);
    const kidRides = ctx.rides.filter((r) => r.intensity <= R.kidIntensity).length;
    if (groupAdmissions > 0 && family / groupAdmissions >= R.familyShare && kidRides < R.kidRideMin) {
      suggestions.push({
        key: 'family',
        tone: 'warn',
        text: `家庭設施不足：家庭遊客占入園 ${pct(family / groupAdmissions)}，但兒童可搭乘（刺激度 ≤ ${R.kidIntensity}）的遊樂設施只有 ${kidRides} 座；兒童不搭超過上限的設施`,
      });
    }
    for (const r of rides) {
      if (!ctx.rides.some((x) => x.id === r.id)) continue;
      const longWait = r.waitAvg !== null && r.waitAvg > R.waitLong;
      const abandon = r.abandons >= R.abandonMin && r.abandons >= r.riders * R.abandonShare;
      if (longWait || abandon) {
        suggestions.push({
          key: 'queue',
          tone: 'warn',
          text:
            `排隊過長：${r.name} ` +
            [longWait ? `平均排隊 ${Math.round(r.waitAvg!)} 秒（最長 ${Math.round(r.waitMax)} 秒）` : '', abandon ? `${r.abandons} 人放棄排隊` : ''].filter(Boolean).join('、') +
            `。可升級營運效率、降低最長發車等待，或增建同類設施分散人潮`,
        });
      }
    }
    for (const r of rides) {
      if (!ctx.rides.some((x) => x.id === r.id)) continue;
      if (r.load !== null && r.runs >= R.loadMinRuns && r.load < R.loadLow) {
        suggestions.push({
          key: 'load',
          tone: 'info',
          text: `使用率低：${r.name} 平均滿座率 ${pct(r.load)}（${r.runs} 輪、${r.riders} 人次）。可延長最長發車等待以提高滿座率，或檢查票價與位置`,
        });
      }
    }
    const complaint = (keys: string[]) => {
      const last = reports[reports.length - 1]!;
      return sum(
        last.complaints.filter((c) => keys.includes(c.reason)),
        (c) => c.guests,
      );
    };
    const hungry = complaint(['hunger', 'hydration']);
    if (hungry >= R.needGuests || (ctx.foodShops === 0 && admissions >= R.needAdmissions)) {
      suggestions.push({
        key: 'food',
        tone: 'warn',
        text: ctx.foodShops === 0 ? `餐飲不足：園內沒有餐飲設施（近 ${n} 日入園 ${admissions} 人）` : `餐飲不足：最近一日有 ${hungry} 位遊客主要因飢餓或口渴而不滿；可增設漢堡店或飲料店`,
      });
    }
    const toilet = complaint(['bladder']);
    if (toilet >= R.needGuests || (ctx.restrooms === 0 && admissions >= R.needAdmissions)) {
      suggestions.push({
        key: 'restroom',
        tone: 'warn',
        text: ctx.restrooms === 0 ? `廁所不足：園內沒有公共廁所（近 ${n} 日入園 ${admissions} 人）` : `廁所不足：最近一日有 ${toilet} 位遊客主要因想上廁所而不滿；可增設公共廁所`,
      });
    }
    for (const r of rides) {
      if (!ctx.rides.some((x) => x.id === r.id)) continue;
      if (r.lossStreak >= R.lossDays) {
        suggestions.push({ key: 'loss', tone: 'warn', text: `持續虧損：${r.name} 連續 ${r.lossStreak} 日虧損（近 ${n} 日合計 ${money(r.net)}）。可調整票價、發車設定或考慮移動位置` });
      }
    }
  }

  return {
    days: n,
    firstDay: n ? reports[0]!.day : null,
    lastDay: n ? reports[n - 1]!.day : null,
    potential,
    admissions,
    capacityTurned,
    priceRejected,
    preferenceRejected,
    stayAvg,
    ridesPerGuest: admissions ? sum(reports, (r) => r.ridesCompleted) / admissions : null,
    spendPerGuest: admissions ? spend / admissions : null,
    operatingRevenue,
    operatingCost,
    operatingProfit,
    avgDailyProfit,
    rides,
    investment: ctx.investment,
    payback,
    suggestions,
  };
}
