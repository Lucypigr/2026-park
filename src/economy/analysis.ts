import type { DayReport, RideReport } from './ParkOps';

/**
 * M11 經營分析（純函式，不依賴 Three.js／DOM）：只讀已結算的每日報表與財務累計，
 * 不產生新資料。回收期為估算：近幾日平均營業利潤 ≤ 0 或樣本不足時回傳「無法估算」。
 * 建議依實際數據的固定規則產生（不隨機）。
 */
export const ANALYSIS_RULES = {
  /** 回收期估算最少需要的已結算營業日 */
  paybackMinDays: 3,
  /** 回收期估算使用最近幾日 */
  paybackDays: 7,
  /** 建議門檻 */
  capacityShare: 0.1,
  priceShare: 0.15,
  preferenceShare: 0.1,
  queueAvgSec: 60,
  abandonShare: 0.05,
  lowLoad: 0.3,
  lowLoadMinRuns: 5,
  earlyShare: 0.2,
  /** 至少多少位入園遊客才給建議 */
  minSample: 10,
} as const;

export interface RideAnalysis {
  readonly id: number;
  readonly name: string;
  readonly riders: number;
  readonly runs: number;
  readonly revenue: number;
  readonly cost: number;
  readonly net: number;
  readonly load: number | null;
  readonly queueAvg: number | null;
  readonly queueMax: number | null;
  readonly abandons: number | null;
}

export interface Payback {
  /** 估算天數；無法估算時為 null */
  readonly days: number | null;
  /** 無法估算的原因 */
  readonly reason: 'loss' | 'sample' | null;
  readonly investment: number;
  readonly avgProfit: number | null;
  readonly sampleDays: number;
}

export interface Suggestion {
  readonly key: string;
  readonly text: string;
}

export interface BusinessAnalysis {
  readonly day: number;
  readonly potential: number | null;
  readonly admitted: number;
  readonly capacityBlocked: number | null;
  readonly unreachable: number | null;
  /** 價格拒絕（門票、設施票價、預算）與偏好拒絕（刺激度、沒有可遊玩設施） */
  readonly priceRejects: number;
  readonly preferenceRejects: number;
  readonly capacity: number | null;
  readonly stayAvg: number | null;
  readonly ridesPerGuest: number | null;
  readonly spendPerGuest: number | null;
  readonly rideRevenue: number;
  readonly rideCost: number;
  readonly foodRevenue: number;
  readonly ticketRevenue: number;
  readonly queueAvg: number | null;
  readonly queueMax: number | null;
  readonly abandons: number | null;
  /** 設施座位利用率（全部設施搭乘人數 ÷ 提供座位） */
  readonly utilization: number | null;
  readonly operatingRevenue: number;
  readonly operatingCost: number;
  readonly operatingProfit: number;
  readonly rides: readonly RideAnalysis[];
  readonly payback: Payback;
  readonly suggestions: readonly Suggestion[];
}

/** 投資累計（財務累計：建造＋升級＋外觀＋土地 − 拆除退款） */
export interface InvestmentTotals {
  readonly build: number;
  readonly upgrade: number;
  readonly skin: number;
  readonly land: number;
  readonly refund: number;
}

export function netInvestment(t: InvestmentTotals): number {
  return Math.max(0, t.build + t.upgrade + t.skin + t.land - t.refund);
}

/** 回收期估算：剩餘投資 ÷ 最近已結算日的平均營業利潤 */
export function estimatePayback(history: readonly DayReport[], investment: number): Payback {
  const recent = history.slice(-ANALYSIS_RULES.paybackDays);
  const n = recent.length;
  if (n < ANALYSIS_RULES.paybackMinDays) return { days: null, reason: 'sample', investment, avgProfit: n ? recent.reduce((s, r) => s + r.operatingProfit, 0) / n : null, sampleDays: n };
  const avg = recent.reduce((s, r) => s + r.operatingProfit, 0) / n;
  if (avg <= 0) return { days: null, reason: 'loss', investment, avgProfit: avg, sampleDays: n };
  return { days: Math.ceil(investment / avg), reason: null, investment, avgProfit: avg, sampleDays: n };
}

function rideAnalysis(r: RideReport): RideAnalysis {
  return {
    id: r.id,
    name: r.name,
    riders: r.riders,
    runs: r.runs,
    revenue: r.revenue,
    cost: r.cost,
    net: r.net,
    load: r.load,
    queueAvg: r.queue?.avg ?? null,
    queueMax: r.queue?.max ?? null,
    abandons: r.queue ? r.queue.abandons : null,
  };
}

const money = (n: number) => `${n < 0 ? '−' : ''}$${Math.abs(Math.round(n)).toLocaleString('en-US')}`;
const pctText = (v: number) => `${Math.round(v * 100)}%`;

/** 依報表數據產生建議（固定規則、依嚴重程度排序，最多 5 則） */
function suggest(a: Omit<BusinessAnalysis, 'suggestions'>, r: DayReport, capacityMax: number): Suggestion[] {
  const out: Suggestion[] = [];
  const R = ANALYSIS_RULES;
  const pot = a.potential ?? a.admitted + r.rejected;
  if (a.admitted < R.minSample) return [{ key: 'sample', text: `入園遊客 ${a.admitted} 人，樣本太少，暫不提供建議。` }];
  if (a.operatingProfit < 0) out.push({ key: 'loss', text: `當日營業虧損 ${money(-a.operatingProfit)}（收入 ${money(a.operatingRevenue)}、成本 ${money(a.operatingCost)}）：先檢查下方虧損的設施與員工薪資。` });
  if (a.capacityBlocked !== null && pot > 0 && a.capacityBlocked / pot >= R.capacityShare) {
    const more = a.capacity !== null && a.capacity < capacityMax;
    out.push({ key: 'capacity', text: `人數上限擋下 ${a.capacityBlocked} 人（潛在遊客的 ${pctText(a.capacityBlocked / pot)}）${more ? `：可在準備中提高園區模擬容量（正式最高 ${capacityMax} 人）` : '：已是正式最高容量，可增加設施與排隊容量提高周轉'}。` });
  }
  if (pot > 0 && r.rejectReasons['ticket-price'] / pot >= R.priceShare) out.push({ key: 'ticket', text: `${r.rejectReasons['ticket-price']} 人因門票太貴未入園（${pctText(r.rejectReasons['ticket-price'] / pot)}）：可小幅降低門票。` });
  if (pot > 0 && a.preferenceRejects / pot >= R.preferenceShare) out.push({ key: 'pref', text: `${a.preferenceRejects} 人找不到符合刺激度或可遊玩的設施（${pctText(a.preferenceRejects / pot)}）：可增加不同刺激度的設施。` });
  if (a.unreachable) out.push({ key: 'road', text: `${a.unreachable} 人因道路未連接無法入園：檢查入口道路。` });
  if (a.queueAvg !== null && a.queueAvg >= R.queueAvgSec) out.push({ key: 'queue', text: `平均排隊 ${Math.round(a.queueAvg)} 秒（最長 ${Math.round(a.queueMax ?? 0)} 秒）：可增加同類設施或降低最低載客率縮短等待。` });
  if (a.abandons !== null && a.admitted > 0 && a.abandons / a.admitted >= R.abandonShare) out.push({ key: 'abandon', text: `${a.abandons} 人中途放棄排隊：排隊過長或需求未滿足，可增加餐飲／廁所或分散設施。` });
  const losers = a.rides.filter((x) => x.runs > 0 && x.net < 0).sort((p, q) => p.net - q.net);
  if (losers.length) out.push({ key: 'ride-loss', text: `${losers.slice(0, 2).map((x) => `${x.name} #${x.id}（${money(x.net)}）`).join('、')} 收入低於營運成本：可調整票價或出發條件。` });
  const low = a.rides.filter((x) => x.runs >= R.lowLoadMinRuns && x.load !== null && x.load < R.lowLoad).sort((p, q) => (p.load ?? 0) - (q.load ?? 0));
  if (low.length) out.push({ key: 'low-load', text: `${low.slice(0, 2).map((x) => `${x.name} #${x.id}（載客 ${pctText(x.load ?? 0)}）`).join('、')} 經常空轉：可提高最低載客率減少每輪營運成本。` });
  if (r.guestsLeft > 0 && r.earlyLeaves / r.guestsLeft >= R.earlyShare) {
    const top = r.complaints[0];
    out.push({ key: 'early', text: `${r.earlyLeaves} 人提早離園（${pctText(r.earlyLeaves / r.guestsLeft)}）${top ? `，主要不滿：${top.label}` : ''}。` });
  }
  if (!out.length) out.push({ key: 'ok', text: '各項指標在正常範圍內，沒有需要立即處理的項目。' });
  return out.slice(0, 5);
}

/**
 * 由已結算報表計算經營分析。
 * @param r 要分析的營業日報表
 * @param history 已結算報表（舊 → 新，含 r）——回收期只用 r 當日（含）以前
 * @param investment 目前淨投資
 * @param capacityMax 正式最高容量（建議用）
 */
export function analyzeDay(r: DayReport, history: readonly DayReport[], investment: number, capacityMax: number): BusinessAnalysis {
  const d = r.demand;
  const o = r.ops;
  const rr = r.rejectReasons;
  const priceRejects = rr['ticket-price'] + rr['ride-price'] + rr['no-money'];
  const preferenceRejects = rr.intensity + rr['no-ride'];
  let riders = 0;
  let seats = 0;
  for (const x of r.rides) {
    // 載客率＝搭乘 ÷ 提供座位 → 座位＝搭乘 ÷ 載客率（載客率 0 或無資料時座位數未知，不計入）
    if (x.load !== null && x.load > 0) {
      riders += x.riders;
      seats += x.riders / x.load;
    }
  }
  const upto = history.filter((h) => h.day <= r.day);
  const base = {
    day: r.day,
    potential: d ? d.potential : null,
    admitted: r.admissions,
    capacityBlocked: d ? d.capacity : null,
    unreachable: d ? d.unreachable : null,
    priceRejects,
    preferenceRejects,
    capacity: o ? o.capacity : d ? d.maxGuests : null,
    stayAvg: o ? o.stayAvg : null,
    ridesPerGuest: r.admissions > 0 ? r.ridesCompleted / r.admissions : null,
    spendPerGuest: r.admissions > 0 ? (r.ticketRevenue + r.rideRevenue + r.foodRevenue) / r.admissions : null,
    rideRevenue: r.rideRevenue,
    rideCost: r.rideCosts,
    foodRevenue: r.foodRevenue,
    ticketRevenue: r.ticketRevenue,
    queueAvg: o ? o.waitAvg : null,
    queueMax: o ? o.waitMax : null,
    abandons: o ? o.abandons : null,
    utilization: seats > 0 ? riders / seats : null,
    operatingRevenue: r.operatingRevenue,
    operatingCost: r.operatingCost,
    operatingProfit: r.operatingProfit,
    rides: r.rides.map(rideAnalysis),
    payback: estimatePayback(upto, investment),
  };
  return { ...base, suggestions: suggest(base, r, capacityMax) };
}
