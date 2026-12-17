import { analyze, type Analysis } from '../analysis/businessAnalysis';
import type { Heatmap } from '../analysis/heatmap';
import type { EarlyLeaveReason, GuestEvent, GuestManager, RejectReason } from '../guests/GuestManager';
import type { GameState } from '../state/GameState';
import type { ChunkStatus, LandOwnership } from '../map/land';
import { ECONOMY, minutesPerSecond, type EconomyConfig, type Speed } from './economyConfig';
import { summarize, type Finance, type FinanceClock, type KindTotals } from './Finance';
import { MOOD_REASON_LABELS, type MoodReason } from '../guests/needsConfig';
import { NAUSEA_RULES, type ProfileKey } from '../guests/guestProfiles';
import { CAPACITY_OPTIONS, CAPACITY_RULES, isCapacity } from '../guests/capacity';
import { AGE_CLASSES, GROUP_TYPES, type AgeClass, type GroupLeaveReason, type GroupType } from '../guests/groups';
import type { ServiceKind } from '../services/serviceConfig';
import { levelDef, Reputation, type ReputationDay, type ReputationSnapshot } from './reputation';
import {
  effectText,
  MAX_TIER,
  RIDE_SKINS,
  RIDE_UPGRADES,
  skinCost,
  tierOf,
  UPGRADE_TRACKS,
  upgradeCost,
  type RideSkin,
  type UpgradeTrack,
} from '../rides/rideUpgrades';

/** 園區營運階段：準備中 → 營業中 → 閉園清場 → 結算 →（下一日）準備中 */
export type ParkPhase = 'preparing' | 'open' | 'closing' | 'settlement';

export const PHASE_LABELS: Record<ParkPhase, string> = {
  preparing: '準備中',
  open: '營業中',
  closing: '閉園清場',
  settlement: '結算',
};

/** 遊戲時鐘（營業日、遊戲分鐘、階段、速度）。財務紀錄依此標記日期與時間。 */
export class GameClock implements FinanceClock {
  day = 1;
  minute: number;
  phase: ParkPhase = 'preparing';
  speed: Speed = 1;

  constructor(config: EconomyConfig = ECONOMY) {
    this.minute = config.openMinute;
  }

  /** 結算畫面之後的交易（例如結算後先建造）歸入下一個營業日，已完成的報表不再變動 */
  get ledgerDay(): number {
    return this.phase === 'settlement' ? this.day + 1 : this.day;
  }
}

/** 單一遊樂設施的當日營運 */
export interface RideDayStats {
  readonly id: number;
  readonly defId: string;
  readonly name: string;
  /** 搭乘人次（含免費） */
  riders: number;
  /** 運轉次數 */
  runs: number;
  /** 累計提供座位（運轉次數 × 容量） */
  seats: number;
  revenue: number;
  cost: number;
  /** M07-B：故障次數、保養次數、維修次數、保養與維修費用、停機時間（營業中故障或保養／維修的模擬秒數） */
  breakdowns: number;
  maints: number;
  repairs: number;
  upkeep: number;
  downtime: number;
  /** M11：登乘者的排隊時間（模擬秒，加入隊伍到登乘付款）與放棄排隊（逾時或自行離開）人數 */
  waitSum: number;
  waitN: number;
  waitMax: number;
  abandons: number;
}

/** M11：遊樂設施的發車與排隊統計（v9 以前的舊報表為 null，介面顯示「無資料」） */
export interface RideQueueReport {
  /** 累計提供座位（運轉次數 × 可用座位） */
  readonly seats: number;
  /** 平均／最長排隊時間（模擬秒；沒有登乘者時 null／0） */
  readonly waitAvg: number | null;
  readonly waitMax: number;
  /** 放棄排隊人數（排隊逾時或自行離開；設施停止營運、故障等由設施造成的離開不計） */
  readonly abandons: number;
}

export interface RideReport {
  readonly id: number;
  readonly defId: string;
  readonly name: string;
  readonly riders: number;
  readonly runs: number;
  readonly revenue: number;
  readonly cost: number;
  readonly net: number;
  /** 平均載客率（搭乘人數 ÷ 累計提供座位）；沒有運轉時為 null（無資料） */
  readonly load: number | null;
  /** M07-B：故障／保養／維修次數、保養與維修費用、停機時間（模擬秒） */
  readonly breakdowns: number;
  readonly maints: number;
  readonly repairs: number;
  readonly upkeep: number;
  readonly downtime: number;
  /** M11：發車與排隊統計（v9 以前的舊報表為 null） */
  readonly queue: RideQueueReport | null;
}

/** M11：遊客平均停留時間（正常離園者，模擬秒；v9 以前的舊報表為 null） */
export interface StayReport {
  readonly n: number;
  readonly avg: number | null;
}

/** M07-B：每日保養與維修統計 */
export interface UpkeepReport {
  readonly breakdowns: number;
  readonly maints: number;
  readonly maintCost: number;
  readonly repairs: number;
  readonly repairCost: number;
  /** 所有設施停機時間合計（模擬秒） */
  readonly downtime: number;
  /** 結算時仍故障的設施數 */
  readonly brokenAtClose: number;
}

/** 單一商店／服務設施的當日營運 */
export interface ServiceReport {
  readonly id: number;
  readonly defId: string;
  readonly name: string;
  readonly kind: ServiceKind;
  /** 成功交易（商店）或使用（廁所、長椅）次數 */
  readonly uses: number;
  readonly revenue: number;
  readonly cost: number;
  readonly net: number;
}

/** 不滿原因（當日離園遊客累計扣除的滿意度） */
export interface ComplaintStat {
  readonly reason: MoodReason;
  readonly label: string;
  /** 累計扣除的滿意度 */
  readonly points: number;
  /** 以此為最主要不滿原因的遊客數 */
  readonly guests: number;
}

/** 園區評價：當日正常離園遊客最終滿意度的平均（0–100）與星級（0.5 顆一級）；沒有樣本時為 null（尚無評價） */
export interface ParkRating {
  readonly score: number | null;
  readonly stars: number | null;
  readonly samples: number;
}

export function ratingOf(sum: number, samples: number): ParkRating {
  if (samples <= 0) return { score: null, stars: null, samples: 0 };
  const score = sum / samples;
  return { score, stars: Math.max(0.5, Math.round((score / 20) * 2) / 2), samples };
}

/** 每日結算報表 */
export interface DayReport {
  readonly day: number;
  readonly admissions: number;
  readonly rejected: number;
  readonly rejectReasons: Readonly<Record<RejectReason, number>>;
  readonly ridesCompleted: number;
  readonly ticketRevenue: number;
  readonly rideRevenue: number;
  readonly rideCosts: number;
  readonly maintenance: number;
  readonly buildSpend: number;
  readonly refunds: number;
  /** M08-B：設施升級支出、外觀購買支出與投資合計（建造＋升級＋外觀；不計入營業成本）。v4 以前的報表為 0 */
  readonly upgradeSpend: number;
  readonly skinSpend: number;
  /** M08-C：土地購買支出（投資；v5 以前的報表為 0） */
  readonly landSpend: number;
  /** M08-C：截至當日結算的累計土地購買支出（v5 以前的報表為 0） */
  readonly landTotal: number;
  readonly investment: number;
  readonly operatingRevenue: number;
  readonly operatingCost: number;
  readonly operatingProfit: number;
  readonly netChange: number;
  readonly startMoney: number;
  readonly endMoney: number;
  readonly evacuated: number;
  readonly rides: readonly RideReport[];
  // —— M06：餐飲、滿意度、評價 ——
  /** 依類型的完整累計（含餐飲） */
  readonly totals: Readonly<KindTotals>;
  readonly foodRevenue: number;
  readonly foodCost: number;
  readonly foodNet: number;
  /** 正常離園人數（含提早離園）與其中提早離園人數；異常清除（受困逾時、建築占用、清場逾時）另計 */
  readonly guestsLeft: number;
  readonly earlyLeaves: number;
  readonly abnormalLeaves: number;
  /** 園區評價（平均滿意度） */
  readonly rating: ParkRating;
  /** 主要不滿原因（依累計扣除量排序，最多 3 項） */
  readonly complaints: readonly ComplaintStat[];
  readonly services: readonly ServiceReport[];
  // —— M07-A：員工與清潔 ——
  /** 員工薪資（依開園時的員工名單，結算前扣除一次）與當日名單人數 */
  readonly wages: number;
  readonly staffCount: number;
  readonly cleaning: CleaningReport;
  // —— M07-B：維修技師、保養與故障 ——
  /** 維修技師薪資與人數（wages／staffCount 為全部員工合計） */
  readonly mechanicWages: number;
  readonly mechanicCount: number;
  readonly upkeep: UpkeepReport;
  // —— M08-A：聲望與客源（v3 以前的舊報表沒有資料，為 null） ——
  readonly reputation: ReputationDay | null;
  readonly demand: DemandReport | null;
  // —— M09-B：遊客類型與暈眩（v6 以前的舊報表沒有資料，為 null，介面顯示「無資料」） ——
  readonly profiles: ProfileReport | null;
  // —— M09-C：群組遊客（v7 以前的舊報表沒有資料，為 null，介面顯示「無資料」） ——
  readonly groups: GroupReport | null;
  // —— M11：停留時間（v9 以前的舊報表為 null） ——
  readonly stay: StayReport | null;
}

/** M09-C：一種群組類型的當日統計（人數、花費、搭乘皆以「人」計；groups 為組數，單人每人一組） */
export interface GroupTypeStats {
  /** 入園組數與入園人數 */
  readonly groups: number;
  readonly guests: number;
  /** 正常離園人數與其滿意度合計（平均＝satisfactionSum ÷ left） */
  readonly left: number;
  readonly satisfactionSum: number;
  /** 花費：門票、設施票價、餐飲與服務 */
  readonly ticket: number;
  readonly ride: number;
  readonly food: number;
  /** 完成搭乘次數 */
  readonly rides: number;
}

/** M09-C：每日群組統計（各類型合計須與報表的入園、搭乘、收入、離園一致） */
export interface GroupReport {
  readonly byType: Readonly<Record<GroupType, GroupTypeStats>>;
  /** 入園人數依年齡層 */
  readonly ages: Readonly<Record<AgeClass, number>>;
  /** 整組拒絕入園的組數、因人數上限或道路未連接而未進行檢查的組數 */
  readonly rejectedGroups: number;
  readonly turnedAwayGroups: number;
  /** 個人提早離園原因（合計＝earlyLeaves） */
  readonly earlyLeave: Readonly<Record<EarlyLeaveReason, number>>;
  /** 群組一起離園的原因（組數） */
  readonly groupLeaves: Readonly<Record<GroupLeaveReason, number>>;
  /** 群組成員（離園者）平均等待同伴秒數（沒有群組成員離園為 null） */
  readonly waitAvg: number | null;
}

const zeroTypeStats = () => ({ groups: 0, guests: 0, left: 0, satisfactionSum: 0, ticket: 0, ride: 0, food: 0, rides: 0 });
const zeroGroupStats = () => ({
  byType: Object.fromEntries(GROUP_TYPES.map((k) => [k, zeroTypeStats()])) as Record<GroupType, ReturnType<typeof zeroTypeStats>>,
  ages: Object.fromEntries(AGE_CLASSES.map((k) => [k, 0])) as Record<AgeClass, number>,
  rejectedGroups: 0,
  turnedAwayGroups: 0,
  earlyLeave: { mood: 0, nausea: 0 } as Record<EarlyLeaveReason, number>,
  groupLeaves: { goal: 0, mood: 0, nausea: 0, closing: 0 } as Record<GroupLeaveReason, number>,
  waitSum: 0,
  waitN: 0,
});

/** M09-B：每日遊客類型與暈眩統計 */
export interface ProfileReport {
  /** 各類型入園人數（合計＝admissions） */
  readonly admitted: Readonly<Record<ProfileKey, number>>;
  /** 各類型完成搭乘次數（合計＝ridesCompleted） */
  readonly rides: Readonly<Record<ProfileKey, number>>;
  /** 因沒有符合刺激度接受範圍的設施而拒絕入園（＝rejectReasons.intensity） */
  readonly rejectedIntensity: number;
  /** 因暈眩前往休息的遊客數（每人只計一次） */
  readonly nauseaRest: number;
  /** 因嚴重暈眩提前離園的人數（包含在 earlyLeaves 內） */
  readonly nauseaLeave: number;
  /** 當日離開園區的遊客中，最高暈眩值達明顯不適（≥ 60）的人數與最高暈眩值平均（沒有離園遊客為 null） */
  readonly highNausea: number;
  readonly peakNauseaAvg: number | null;
}

const zeroByProfile = (): Record<ProfileKey, number> => ({ casual: 0, balanced: 0, thrill: 0 });
const zeroProfileStats = () => ({ admitted: zeroByProfile(), rides: zeroByProfile(), nauseaRest: 0, nauseaLeave: 0, highNausea: 0, peakSum: 0, peakN: 0 });

/**
 * M08-A：每日客源。潛在客源＝生成嘗試次數（依吸引力倍率）；
 * 潛在客源 = 實際入園 + 入園檢查拒絕（門票、設施、資金） + 人數上限 + 道路未連接。
 */
export interface DemandReport {
  /** 當日吸引力倍率與生成嘗試間隔（模擬秒） */
  readonly attraction: number;
  readonly interval: number;
  readonly potential: number;
  readonly admitted: number;
  readonly rejected: number;
  readonly capacity: number;
  readonly unreachable: number;
  /** 園內人數上限 */
  readonly maxGuests: number;
}

/** 每日清潔統計 */
export interface CleaningReport {
  /** 購買後產生的垃圾、投入垃圾桶、留在道路上 */
  readonly litterGenerated: number;
  readonly litterBinned: number;
  readonly litterDropped: number;
  /** 清潔人員完成：清理道路垃圾、清空垃圾桶、清潔廁所 */
  readonly litterCleaned: number;
  readonly binsEmptied: number;
  readonly restroomsCleaned: number;
  /** 閉園時仍留在道路上的垃圾與已滿的垃圾桶 */
  readonly litterAtClose: number;
  readonly fullBinsAtClose: number;
  /** 營業時間的平均園區清潔度（每模擬秒取樣；沒有樣本為 null）與結算時的清潔度 */
  readonly cleanlinessAvg: number | null;
  readonly cleanlinessEnd: number;
}

const zeroCleaning = () => ({ litterGenerated: 0, litterBinned: 0, litterDropped: 0, litterCleaned: 0, binsEmptied: 0, restroomsCleaned: 0 });

export const loadOf = (s: { riders: number; seats: number; runs: number }): number | null => (s.runs > 0 && s.seats > 0 ? s.riders / s.seats : null);

const zeroReasons = (): Record<RejectReason, number> => ({ 'no-ride': 0, 'no-money': 0, 'ticket-price': 0, 'ride-price': 0, intensity: 0 });

/**
 * 每日營運循環（不依賴 Three.js）：
 *  - 時間只由固定步長推進（1 倍速：營業 9 小時＝360 模擬秒），速度倍率改變每個影格推進的模擬時間，與 FPS 無關。
 *  - 準備中：時間停在 09:00，可建造與設定價格；開始營業後時間前進、生成遊客、開始記錄。
 *  - 18:00 進入閉園清場：時間停在 18:00，模擬繼續；停止生成與新的付費搭乘，已付款者完成本輪後離園。
 *    全部遊客離園且設施停止後結算；清場逾時強制清除剩餘遊客，避免無法結算。
 *  - 結算：扣除每日維護費一次、產生報表（保留最近 7 天）；按「下一日」回到準備中。
 */
export class ParkOps {
  readonly config: EconomyConfig;
  readonly clock: GameClock;
  private readonly state: GameState;
  private readonly finance: Finance;
  private readonly guests: GuestManager;
  private acc = 0;
  private openTime = 0;
  private closingTime = 0;
  private settledDay = 0;
  private startMoney: number;
  private admissions = 0;
  private rejected = 0;
  private rejectReasons = zeroReasons();
  private ridesCompleted = 0;
  private evacuated = 0;
  private rideStats = new Map<number, RideDayStats>();
  private serviceStats = new Map<number, { id: number; defId: string; name: string; kind: ServiceKind; uses: number; revenue: number; cost: number }>();
  private guestsLeft = 0;
  /** M11：正常離園遊客的停留時間合計（模擬秒） */
  private staySum = 0;
  private earlyLeaves = 0;
  /** M09-B：今日遊客類型與暈眩統計 */
  private profileStats = zeroProfileStats();
  /** M09-C：今日群組統計 */
  private groupStats = zeroGroupStats();
  private abnormalLeaves = 0;
  private satisfactionSum = 0;
  private lost = new Map<MoodReason, { points: number; guests: number }>();
  /** M07：開園時確定的員工名單（薪資依此計算）、已支付薪資的營業日 */
  private wageRoster = { wages: 0, count: 0, janitorWages: 0, mechanicWages: 0, mechanicCount: 0 };
  private wagesPaidDay = 0;
  private cleaningStats = zeroCleaning();
  private cleanSamples = { sum: 0, n: 0, timer: 0 };
  private readonly reports: DayReport[] = [];
  /** M08-A：長期聲望與園區等級；當日吸引力倍率（開園時確定）與客源統計 */
  readonly reputation = new Reputation();
  /** M08-C：土地擁有狀態（attachLand） */
  private land: LandOwnership | null = null;
  private dayAttraction = 1;
  private capacityBlocked = 0;
  private unreachable = 0;
  private readonly listeners = new Set<() => void>();

  constructor(clock: GameClock, state: GameState, finance: Finance, guests: GuestManager, config: EconomyConfig = ECONOMY) {
    this.clock = clock;
    this.state = state;
    this.finance = finance;
    this.guests = guests;
    // 未經存檔還原時沿用 GuestManager 的設定（單元測試的獨立場景維持原本 50 人）
    this.officialCap = isCapacity(guests.config.maxGuests) ? guests.config.maxGuests : CAPACITY_RULES.newGame;
    this.config = config;
    this.startMoney = state.money;
    guests.setAdmission({ ticketReference: config.ticketPrice, toleranceMin: config.toleranceMin, toleranceMax: config.toleranceMax }, config.ticketPrice);
    guests.setSpawning(false);
    guests.subscribe((e) => this.onGuestEvent(e));
    guests.staff.setManageable(true);
    state.setDay(clock.day);
  }

  /** 今日員工薪資：營業中為開園名單（確定），準備中為目前名單（預估），結算後為剛結算的金額 */
  get wagesToday(): { amount: number; staff: number; fixed: boolean; mechanicWages: number; mechanics: number } {
    if (this.phase === 'settlement' && this.lastReport) {
      const r = this.lastReport;
      return { amount: r.wages, staff: r.staffCount, fixed: true, mechanicWages: r.mechanicWages, mechanics: r.mechanicCount };
    }
    const w = this.wageRoster;
    if (this.phase === 'open' || this.phase === 'closing') return { amount: w.wages, staff: w.count, fixed: true, mechanicWages: w.mechanicWages, mechanics: w.mechanicCount };
    const ro = this.guests.staff.roster();
    return { amount: this.guests.staff.dailyWages, staff: this.guests.staff.count, fixed: false, mechanicWages: ro.mechanic.wages, mechanics: ro.mechanic.count };
  }

  /** M07-B：今日保養與維修統計（結算畫面時為剛結算的那一天） */
  get upkeepToday(): UpkeepReport {
    if (this.phase === 'settlement' && this.lastReport) return this.lastReport.upkeep;
    return this.upkeepReport();
  }

  private upkeepReport(): UpkeepReport {
    let breakdowns = 0;
    let maints = 0;
    let repairs = 0;
    let downtime = 0;
    for (const s of this.rideStats.values()) {
      breakdowns += s.breakdowns;
      maints += s.maints;
      repairs += s.repairs;
      downtime += s.downtime;
    }
    let brokenAtClose = 0;
    for (const r of this.guests.rides.all) if (r.broken) brokenAtClose++;
    const t = this.finance.todayTotals;
    return { breakdowns, maints, maintCost: t['ride-maint'], repairs, repairCost: t['ride-repair'], downtime, brokenAtClose };
  }

  /** 今日清潔統計（結算畫面時為剛結算的那一天） */
  get cleaningToday(): CleaningReport {
    if (this.phase === 'settlement' && this.lastReport) return this.lastReport.cleaning;
    return this.cleaningReport();
  }

  private cleaningReport(): CleaningReport {
    return {
      ...this.cleaningStats,
      litterAtClose: this.guests.cleaning.litterCount,
      fullBinsAtClose: this.guests.cleaning.fullBins,
      cleanlinessAvg: this.cleanSamples.n ? this.cleanSamples.sum / this.cleanSamples.n : null,
      cleanlinessEnd: this.guests.cleanlinessDetail().score,
    };
  }

  // —— 查詢 ——

  get phase(): ParkPhase {
    return this.clock.phase;
  }

  get day(): number {
    return this.clock.day;
  }

  get minute(): number {
    return this.clock.minute;
  }

  get speed(): Speed {
    return this.clock.speed;
  }

  get ticketPrice(): number {
    return this.guests.ticketPrice;
  }

  /** 渲染插值係數（0–1） */
  get alpha(): number {
    return this.acc / this.guests.config.fixedStep;
  }

  /** 最近的結算報表（舊 → 新，最多 historyDays 天） */
  /**
   * M11：經營分析（最近完成的營業日報表＋目前設施；建議依固定門檻，不使用亂數）。
   * 累計投資＝建造＋升級＋外觀＋土地 − 拆除退款（Finance 全期累計）。
   */
  analysis(): Analysis {
    const f = this.finance;
    const investment = f.totalOf('build') + f.totalOf('ride-upgrade') + f.totalOf('ride-skin') + f.totalOf('land') - f.totalOf('refund');
    const rs = this.guests.rides;
    let foodShops = 0;
    let restrooms = 0;
    for (const s of this.guests.services.all) {
      if (s.spec.kind === 'food') foodShops++;
      else if (s.spec.kind === 'restroom') restrooms++;
    }
    return analyze(this.reports, {
      investment,
      capacity: this.officialCap,
      maxCapacity: Math.max(...CAPACITY_OPTIONS.map((o) => o.guests)),
      rides: [...rs.all].map((r) => ({ id: r.id, name: r.placement.def.name, intensity: rs.ratings(r).intensity })),
      foodShops,
      restrooms,
    });
  }

  get history(): readonly DayReport[] {
    return this.reports;
  }

  get lastReport(): DayReport | null {
    return this.reports[this.reports.length - 1] ?? null;
  }

  /**
   * M08-A：今日遊客吸引力倍率。營業中／清場為開園時確定的倍率；準備中為依目前聲望的預估（開園時確定）；
   * 結算畫面為剛結算那一天的倍率。
   */
  get attractionToday(): { value: number; fixed: boolean } {
    if (this.phase === 'open' || this.phase === 'closing') return { value: this.dayAttraction, fixed: true };
    if (this.phase === 'settlement' && this.lastReport?.demand) return { value: this.lastReport.demand.attraction, fixed: true };
    return { value: this.reputation.attraction, fixed: false };
  }

  /** M08-A：今日客源（結算畫面時為剛結算的那一天） */
  get demandToday(): DemandReport {
    if (this.phase === 'settlement' && this.lastReport?.demand) return this.lastReport.demand;
    return this.demandReport();
  }

  private demandReport(): DemandReport {
    const a = this.phase === 'preparing' ? this.reputation.attraction : this.dayAttraction;
    return {
      attraction: a,
      interval: this.guests.config.spawnInterval / a,
      potential: this.admissions + this.rejected + this.capacityBlocked + this.unreachable,
      admitted: this.admissions,
      rejected: this.rejected,
      capacity: this.capacityBlocked,
      unreachable: this.unreachable,
      maxGuests: this.guests.config.maxGuests,
    };
  }

  /** M08-A：今日拒絕入園原因（結算畫面時為剛結算的那一天） */
  get rejectReasonsToday(): Readonly<Record<RejectReason, number>> {
    if (this.phase === 'settlement' && this.lastReport) return this.lastReport.rejectReasons;
    return this.rejectReasons;
  }

  /** M09-B：今日遊客類型與暈眩統計（結算畫面時為剛結算的那一天） */
  get profilesToday(): ProfileReport {
    if (this.phase === 'settlement' && this.lastReport?.profiles) return this.lastReport.profiles;
    return this.profileReport();
  }

  private profileReport(): ProfileReport {
    const p = this.profileStats;
    return {
      admitted: { ...p.admitted },
      rides: { ...p.rides },
      rejectedIntensity: this.rejectReasons.intensity,
      nauseaRest: p.nauseaRest,
      nauseaLeave: p.nauseaLeave,
      highNausea: p.highNausea,
      peakNauseaAvg: p.peakN > 0 ? p.peakSum / p.peakN : null,
    };
  }

  /** M09-C：今日群組統計（結算畫面時為剛結算的那一天） */
  get groupsToday(): GroupReport {
    if (this.phase === 'settlement' && this.lastReport?.groups) return this.lastReport.groups;
    return this.groupReport();
  }

  private groupReport(): GroupReport {
    const g = this.groupStats;
    return {
      byType: Object.fromEntries(GROUP_TYPES.map((k) => [k, { ...g.byType[k] }])) as Record<GroupType, GroupTypeStats>,
      ages: { ...g.ages },
      rejectedGroups: g.rejectedGroups,
      turnedAwayGroups: g.turnedAwayGroups,
      earlyLeave: { ...g.earlyLeave },
      groupLeaves: { ...g.groupLeaves },
      waitAvg: g.waitN > 0 ? g.waitSum / g.waitN : null,
    };
  }

  /** 今日入園人數與拒絕入園人數 */
  get todayGuests(): { admissions: number; rejected: number; ridesCompleted: number } {
    return { admissions: this.admissions, rejected: this.rejected, ridesCompleted: this.ridesCompleted };
  }

  /** 今日營運收支（結算畫面時為剛結算的那一天） */
  get today(): ReturnType<typeof summarize> & { totals: Readonly<KindTotals>; startMoney: number } {
    if (this.phase === 'settlement' && this.lastReport) {
      const r = this.lastReport;
      return { ...summarize(r.totals), totals: r.totals, startMoney: r.startMoney };
    }
    const totals = this.finance.todayTotals;
    return { ...summarize(totals), totals, startMoney: this.startMoney };
  }

  /** 今日園區評價：已正常離園遊客的平均最終滿意度（結算畫面時為剛結算的那一天） */
  get rating(): ParkRating {
    if (this.phase === 'settlement' && this.lastReport) return this.lastReport.rating;
    return ratingOf(this.satisfactionSum, this.guestsLeft);
  }

  /** 今日離園統計（結算畫面時為剛結算的那一天） */
  get todayLeaves(): { left: number; early: number; abnormal: number } {
    if (this.phase === 'settlement' && this.lastReport) {
      const r = this.lastReport;
      return { left: r.guestsLeft, early: r.earlyLeaves, abnormal: r.abnormalLeaves };
    }
    return { left: this.guestsLeft, early: this.earlyLeaves, abnormal: this.abnormalLeaves };
  }

  /** 目前園內遊客的平均滿意度（沒有遊客時為 null） */
  get parkSatisfaction(): number | null {
    let sum = 0;
    let n = 0;
    for (const g of this.guests.all) {
      sum += g.satisfaction;
      n++;
    }
    return n ? sum / n : null;
  }

  /** 今日主要不滿原因（依累計扣除量排序） */
  complaints(limit = 3): ComplaintStat[] {
    if (this.phase === 'settlement' && this.lastReport) return [...this.lastReport.complaints];
    return topComplaints(this.lost, limit);
  }

  /** 商店／服務設施今日營運（未營運時為 0） */
  serviceToday(id: number): ServiceReport | null {
    const sv = this.guests.services.get(id);
    if (!sv) return null;
    const s = this.serviceStats.get(id);
    const uses = s?.uses ?? 0;
    const revenue = s?.revenue ?? 0;
    const cost = s?.cost ?? 0;
    return { id, defId: sv.placement.def.id, name: sv.placement.def.name, kind: sv.spec.kind, uses, revenue, cost, net: revenue - cost };
  }

  /** 遊樂設施今日營運（未營運時為 0） */
  rideToday(id: number): RideReport | null {
    const r = this.guests.rides.get(id);
    const s = this.rideStats.get(id) ?? (r ? this.emptyStats(id, r.placement.def.id, r.placement.def.name) : null);
    return s ? toRideReport(s) : null;
  }

  /** 通知監聽者重新整理（測試注入資料後使用；不改變任何狀態） */
  notify(): void {
    this.emit();
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  // —— 控制 ——

  /** 開始營業（只在準備中有效） */
  open(): boolean {
    if (this.phase !== 'preparing') return false;
    this.clock.phase = 'open';
    this.openTime = 0;
    // M11：熱力圖每日開園歸零
    this.heat?.reset();
    this.clock.minute = this.config.openMinute;
    if (this.clock.speed === 0) this.clock.speed = 1;
    // M07：薪資依開園時的員工名單計算；營業中不可聘僱或解僱；員工從休息室開始工作
    const staff = this.guests.staff;
    const ro = staff.roster();
    this.wageRoster = { wages: staff.dailyWages, count: staff.count, janitorWages: ro.janitor.wages, mechanicWages: ro.mechanic.wages, mechanicCount: ro.mechanic.count };
    staff.setManageable(false);
    staff.setOnDuty(true);
    this.cleanSamples = { sum: 0, n: 0, timer: 0 };
    // M08-A：當日吸引力倍率在開園時依聲望確定（營業中不變）
    this.dayAttraction = this.reputation.attraction;
    this.guests.setSpawnRate(this.dayAttraction);
    this.guests.setSpawning(true);
    this.emit();
    return true;
  }

  setSpeed(speed: number): boolean {
    if (!this.config.speeds.includes(speed as Speed)) return false;
    if (this.clock.speed === speed) return true;
    this.clock.speed = speed as Speed;
    this.emit();
    return true;
  }

  setTicketPrice(price: number): number {
    const p = this.guests.setTicketPrice(price);
    this.emit();
    return p;
  }

  setRidePrice(id: number, price: number): number | null {
    const p = this.guests.rides.setPrice(id, price);
    if (p !== null) this.emit();
    return p;
  }

  /** 商店售價（$0–100；只影響之後排隊的顧客） */
  setServicePrice(id: number, price: number): number | null {
    const p = this.guests.services.setPrice(id, price);
    if (p !== null) this.emit();
    return p;
  }

  // —— M08-B：設施升級與外觀 ——

  /**
   * 是否可以變更設施（升級、外觀）：只在準備中或結算；設施沒有乘客、排隊者或進行中的保養／維修。
   * 可以時回傳 null，否則回傳原因（繁體中文）。
   */
  rideChangeBlock(id: number): string | null {
    const r = this.guests.rides.get(id);
    if (!r) return '找不到遊樂設施';
    if (this.phase !== 'preparing' && this.phase !== 'settlement') return '只能在準備中或結算時變更設施（營業中不可升級或更換外觀）';
    if (r.service) return `${r.placement.def.name}正在${r.service.work === 'repair' || r.broken ? '維修' : '保養'}，完成後才能變更`;
    return this.guests.lockReason(id);
  }

  /** 升級路線的狀態：目前階級、下一階效果與費用、門檻與不可升級的原因（null＝可以升級） */
  upgradeInfo(id: number, track: UpgradeTrack): UpgradeInfo | null {
    const r = this.guests.rides.get(id);
    if (!r || !UPGRADE_TRACKS.includes(track)) return null;
    const def = RIDE_UPGRADES[track];
    const tier = r.upgrades[track];
    const next = tier < MAX_TIER ? tier + 1 : null;
    const t = next ? tierOf(track, next) : null;
    const cost = next ? upgradeCost(r.placement.def.cost, track, next) : 0;
    const level = this.reputation.maxLevel;
    let reason: string | null = null;
    let unlocked = true;
    if (!next || !t) reason = '已達最高階';
    else if (level < t.minLevel) {
      unlocked = false;
      reason = `需要園區 Lv.${t.minLevel} ${levelDef(t.minLevel).name}（歷史最高 Lv.${level}）`;
    } else reason = this.rideChangeBlock(id) ?? (this.finance.money < cost ? `資金不足（需要 ${fmt(cost)}）` : null);
    return {
      track,
      name: def.name,
      summary: def.summary,
      tier,
      maxTier: MAX_TIER,
      current: effectText(track, tier),
      next,
      nextEffect: next ? effectText(track, next) : null,
      cost,
      minLevel: t?.minLevel ?? null,
      unlocked,
      reason,
    };
  }

  /**
   * 升級一條路線一階（只能從目前階級升到下一階，不能跳級）：檢查全部條件 → 經 Finance 扣款（不足拒絕、不記錄）→ 套用效果。
   * expectTier：介面確認時看到的目標階級；不一致時（例如重複點擊）拒絕，避免重複扣款。不恢復耐久度、不解除故障。
   */
  upgradeRide(id: number, track: UpgradeTrack, expectTier?: number): { ok: boolean; reason?: string; tier?: number; cost?: number } {
    const info = this.upgradeInfo(id, track);
    if (!info) return { ok: false, reason: '找不到遊樂設施或升級路線' };
    if (expectTier !== undefined && expectTier !== info.next) return { ok: false, reason: info.next === null ? '已達最高階' : `目前只能升級到第 ${info.next} 階` };
    if (info.reason || !info.next) return { ok: false, reason: info.reason ?? '已達最高階' };
    const r = this.guests.rides.get(id)!;
    if (!this.finance.spend(info.cost, { kind: 'ride-upgrade', facilityId: id })) return { ok: false, reason: '資金不足' };
    this.guests.rides.setUpgrades(id, { ...r.upgrades, [track]: info.next });
    r.upgradeSpent += info.cost;
    this.emit();
    return { ok: true, tier: info.next, cost: info.cost };
  }

  /** 外觀清單：是否擁有、使用中、解鎖門檻、初次購買費用與不可購買／切換的原因 */
  skinInfo(id: number): SkinInfo[] | null {
    const r = this.guests.rides.get(id);
    if (!r) return null;
    const level = this.reputation.maxLevel;
    const block = this.rideChangeBlock(id);
    return RIDE_SKINS.map((d) => {
      const owned = r.skins.includes(d.id);
      const unlocked = level >= d.minLevel;
      const cost = owned ? 0 : skinCost(r.placement.def.cost, d.id);
      let reason: string | null = null;
      if (r.skin === d.id) reason = '使用中';
      else if (!owned && !unlocked) reason = `需要園區 Lv.${d.minLevel} ${levelDef(d.minLevel).name}`;
      else reason = block ?? (!owned && this.finance.money < cost ? `資金不足（需要 ${fmt(cost)}）` : null);
      return { skin: d.id, name: d.name, summary: d.summary, owned, current: r.skin === d.id, unlocked, minLevel: d.minLevel, cost, reason };
    });
  }

  /**
   * 使用外觀：已擁有時免費切換；未擁有時購買（經 Finance 扣款一次）後切換。
   * 只改變外觀資料，不重建設施實體，不影響占地、出入口、座位、動畫、耐久度、價格與營運數值。
   */
  applySkin(id: number, skin: RideSkin): { ok: boolean; reason?: string; cost?: number; bought?: boolean } {
    const list = this.skinInfo(id);
    if (!list) return { ok: false, reason: '找不到遊樂設施' };
    const info = list.find((x) => x.skin === skin);
    if (!info) return { ok: false, reason: '未知的外觀' };
    if (info.reason) return { ok: false, reason: info.reason };
    const r = this.guests.rides.get(id)!;
    if (!info.owned) {
      if (!this.finance.spend(info.cost, { kind: 'ride-skin', facilityId: id })) return { ok: false, reason: '資金不足' };
      r.skinSpent += info.cost;
    }
    this.guests.rides.setSkins(id, skin, [...r.skins, skin]);
    this.emit();
    return { ok: true, cost: info.owned ? 0 : info.cost, bought: !info.owned };
  }

  // —— M11 園區遊客容量 ——

  /** 玩家選擇的正式容量（50／100／150，寫入存檔） */
  private officialCap: number = CAPACITY_RULES.newGame;
  /** 壓力測試覆寫（200 人等；只供除錯介面與效能測試建置，不寫入存檔） */
  private stressCap: number | null = null;
  /** M11：舊存檔（v9 以前）讀入時維持 50 人；介面據此提示可以提升容量（玩家調整後清除） */
  legacyCapacity = false;

  /** 目前實際的同時在園上限 */
  get capacity(): number {
    return this.guests.config.maxGuests;
  }

  /** 玩家選擇的正式容量（存檔保存的值） */
  get savedCapacity(): number {
    return this.officialCap;
  }

  /** 是否正在使用壓力測試容量 */
  get stressCapacity(): boolean {
    return this.stressCap !== null;
  }

  private applyCapacity(): void {
    this.guests.setMaxGuests(this.stressCap ?? this.officialCap);
  }

  /** 容量不能調整的原因（null＝可以）：只在準備中或結算（不受 FPS 或裝置影響） */
  capacityBlock(): string | null {
    if (this.phase !== 'preparing' && this.phase !== 'settlement') return '只能在準備中或每日結算時調整園區容量';
    return null;
  }

  /**
   * 設定園區遊客容量（50／100／150）。提高容量不增加客源，只減少因人數上限未入園的遊客；
   * stress＝true 只供壓力測試（200 人，除錯介面），不在介面開放、不寫入存檔。
   */
  setCapacity(n: number, opts: { stress?: boolean } = {}): { ok: boolean; reason?: string } {
    const stress = opts.stress === true && n === CAPACITY_RULES.stress;
    if (!isCapacity(n) && !stress) return { ok: false, reason: '容量只能是 50、100 或 150 人' };
    const why = this.capacityBlock();
    if (why) return { ok: false, reason: why };
    if (stress) this.stressCap = n;
    else {
      this.officialCap = n;
      this.stressCap = null;
      this.legacyCapacity = false;
    }
    this.applyCapacity();
    this.emit();
    return { ok: true };
  }

  /** 效能測試建置（VITE_BENCH_GUESTS）專用：固定的壓力測試上限，不受階段限制、不寫入存檔 */
  setStressOverride(n: number | null): void {
    this.stressCap = n !== null && Number.isInteger(n) && n > 0 ? n : null;
    this.applyCapacity();
  }

  // —— M08-C 土地 ——

  /** 連結土地擁有狀態（正式遊戲由 Game 在建立時呼叫；未連結時不能購買土地） */
  /** M11：熱力圖統計（營業中每模擬秒取樣；只讀資料） */
  private heat: Heatmap | null = null;

  attachHeatmap(h: Heatmap): void {
    this.heat = h;
  }

  get heatmap(): Heatmap | null {
    return this.heat;
  }

  attachLand(land: LandOwnership): void {
    this.land = land;
  }

  get landOwnership(): LandOwnership | null {
    return this.land;
  }

  /** 土地總覽：擁有／最大面積、已購買塊數、下一塊價格與等級門檻、累計支出 */
  landSummary(): LandSummary | null {
    const l = this.land;
    if (!l) return null;
    const next = l.nextTier();
    return {
      zones: l.rules.zones.map((z, i) => {
        const t = l.zoneNextTier(i);
        return { key: z.key, name: z.name, purchased: l.purchasedIn(i), purchasable: l.purchasableIn(i), nextPrice: t?.price ?? null, nextLevel: t?.minLevel ?? null };
      }),
      ownedArea: l.ownedArea,
      maxArea: l.maxArea,
      ownedChunks: l.ownedIds().length,
      totalChunks: l.count,
      purchased: l.purchased,
      purchasable: l.purchasable,
      nextPrice: next?.price ?? null,
      nextLevel: next?.minLevel ?? null,
      level: this.reputation.maxLevel,
      spent: l.spent,
      phaseOk: this.phase === 'preparing' || this.phase === 'settlement',
    };
  }

  /** 單一地塊的狀態、面積、價格、需要等級、購買後剩餘資金與不能購買的原因（null＝可以購買） */
  landInfo(id: number): LandChunkInfo | null {
    const l = this.land;
    if (!l || !l.validId(id)) return null;
    const r = l.rect(id);
    const area = l.rules.chunkSize ** 2;
    const status = l.status(id);
    const next = l.tierFor(id);
    const price = status === 'owned' || !next ? 0 : next.price;
    const minLevel = status === 'owned' || !next ? null : next.minLevel;
    const level = this.reputation.maxLevel;
    let reason = l.structuralBlock(id);
    if (!reason && this.phase !== 'preparing' && this.phase !== 'settlement') reason = '只能在準備中或結算時購買土地';
    if (!reason && minLevel !== null && level < minLevel) reason = `需要園區 Lv.${minLevel} ${levelDef(minLevel).name}（歷史最高 Lv.${level}）`;
    if (!reason && this.finance.money < price) reason = `資金不足（需要 ${fmt(price)}，目前 ${fmt(this.finance.money)}）`;
    return {
      id,
      zone: l.rules.zones[l.zoneOf(id)]?.name ?? '',
      label: l.label(id),
      direction: l.direction(id),
      status,
      x0: r.x0,
      z0: r.z0,
      x1: r.x1,
      z1: r.z1,
      area,
      price,
      minLevel,
      level,
      money: this.finance.money,
      moneyAfter: this.finance.money - price,
      reason,
    };
  }

  /**
   * 購買地塊：檢查全部條件（範圍、重複、相鄰、階段、等級、資金）→ 經 Finance 扣款一次（不足拒絕、不記錄）→ 標記為擁有。
   * expectPurchased：介面確認時看到的已購買塊數；不一致時（例如重複點擊）拒絕，避免重複扣款。所有權永久保留，不能出售。
   */
  buyLand(id: number, expectPurchased?: number): { ok: boolean; reason?: string; cost?: number } {
    const l = this.land;
    if (!l) return { ok: false, reason: '土地系統未啟用' };
    if (!l.validId(id)) return { ok: false, reason: '地塊超出最大地圖範圍' };
    if (expectPurchased !== undefined && expectPurchased !== l.purchased) return { ok: false, reason: l.isOwned(id) ? '此地塊已擁有' : '土地狀態已改變，請重新確認' };
    const info = this.landInfo(id)!;
    if (info.reason) return { ok: false, reason: info.reason };
    if (!this.finance.spend(info.price, { kind: 'land' })) return { ok: false, reason: '資金不足' };
    l.acquire(id, this.clock.ledgerDay, info.price);
    // 新土地不改變道路，但仍讓遊客／員工重新檢查目的地與路徑快取
    this.guests.worldChanged();
    this.emit();
    return { ok: true, cost: info.price };
  }

  /** 下一日：保留資金、建築、道路、價格與設施設定，回到 09:00 準備中 */
  nextDay(): boolean {
    if (this.phase !== 'settlement') return false;
    this.clock.day++;
    this.clock.minute = this.config.openMinute;
    this.clock.phase = 'preparing';
    this.acc = 0;
    this.state.setDay(this.clock.day);
    this.emit();
    return true;
  }

  /**
   * 測試用：營業中直接設定時鐘（例如跳到 18:00 驗證閉園，或回到較早時間讓長時間的回歸測試維持營業）。
   * 只改變時間，不產生任何交易；遊戲介面不會呼叫。
   */
  debugSetMinute(minute: number): boolean {
    if (this.phase !== 'open') return false;
    const c = this.config;
    const m = Math.min(c.closeMinute, Math.max(c.openMinute, minute));
    this.openTime = (m - c.openMinute) / minutesPerSecond(c);
    this.clock.minute = m;
    this.emit();
    return true;
  }

  // —— 存檔 ——

  /** 是否為可存檔的安全時點（準備中或結算；園內沒有遊客、設施皆停止） */
  get safeToSave(): boolean {
    return (this.phase === 'preparing' || this.phase === 'settlement') && this.guests.count === 0;
  }

  /** 存檔用：時鐘、結算狀態、期初資金與最近報表（只在安全時點呼叫；當日遊客統計此時必為 0） */
  snapshot(): OpsSnapshot {
    return {
      day: this.clock.day,
      phase: this.clock.phase as SafePhase,
      minute: this.clock.minute,
      speed: this.clock.speed,
      settledDay: this.settledDay,
      wagesPaidDay: this.wagesPaidDay,
      startMoney: this.startMoney,
      ticketPrice: this.ticketPrice,
      reports: this.reports.map((r) => structuredCloneReport(r)),
      reputation: this.reputation.snapshot(),
      capacity: this.officialCap,
      capacityLegacy: this.legacyCapacity,
    };
  }

  /** 讀檔／新遊戲：還原時鐘與報表；當日統計歸零（安全時點沒有進行中的營運） */
  restore(s: OpsSnapshot): void {
    this.clock.day = s.day;
    this.clock.phase = s.phase;
    this.clock.minute = s.minute;
    this.clock.speed = s.speed;
    this.acc = 0;
    this.openTime = 0;
    this.closingTime = 0;
    this.settledDay = s.settledDay;
    this.wagesPaidDay = s.wagesPaidDay;
    this.wageRoster = { wages: 0, count: 0, janitorWages: 0, mechanicWages: 0, mechanicCount: 0 };
    this.cleaningStats = zeroCleaning();
    this.cleanSamples = { sum: 0, n: 0, timer: 0 };
    this.startMoney = s.startMoney;
    this.admissions = 0;
    this.rejected = 0;
    this.rejectReasons = zeroReasons();
    this.capacityBlocked = 0;
    this.unreachable = 0;
    this.ridesCompleted = 0;
    this.evacuated = 0;
    this.rideStats = new Map();
    this.serviceStats = new Map();
    this.guestsLeft = 0;
    this.staySum = 0;
    this.earlyLeaves = 0;
    this.profileStats = zeroProfileStats();
    this.abnormalLeaves = 0;
    this.satisfactionSum = 0;
    this.lost = new Map();
    this.reputation.restore(s.reputation);
    this.officialCap = s.capacity;
    this.legacyCapacity = s.capacityLegacy;
    this.applyCapacity();
    this.dayAttraction = this.reputation.attraction;
    this.reports.length = 0;
    this.reports.push(...s.reports.map((r) => structuredCloneReport(r)));
    this.guests.setSpawning(false);
    this.guests.staff.setOnDuty(false);
    this.guests.staff.setManageable(true);
    this.guests.setTicketPrice(s.ticketPrice);
    this.state.setDay(s.day);
    this.emit();
  }

  // —— 時間推進 ——

  /** 每個影格呼叫：現實秒數 × 速度倍率，以固定步長推進（影格過長時只推進上限，不追趕） */
  advance(realDt: number): void {
    const speed = this.clock.speed;
    if (speed === 0) return;
    const step = this.guests.config.fixedStep;
    this.acc += Math.max(0, Math.min(realDt, this.config.maxFrameSeconds)) * speed;
    while (this.acc >= step) {
      this.step(step);
      this.acc -= step;
    }
  }

  /** 直接推進指定模擬秒數（測試用；與 advance 相同的固定步長，忽略速度倍率） */
  simulate(seconds: number): void {
    const step = this.guests.config.fixedStep;
    for (let t = 0; t < seconds - 1e-9; t += step) this.step(step);
  }

  /** 推進到指定階段或超過秒數上限（測試用）；回傳實際模擬秒數 */
  simulateUntil(phase: ParkPhase, maxSeconds: number): number {
    const step = this.guests.config.fixedStep;
    let t = 0;
    while (this.phase !== phase && t < maxSeconds) {
      this.step(step);
      t += step;
    }
    return t;
  }

  step(dt: number): void {
    const c = this.config;
    const phase = this.clock.phase;
    if (phase === 'settlement') return;
    if (phase === 'open') {
      this.openTime += dt;
      this.clock.minute = Math.min(c.closeMinute, c.openMinute + this.openTime * minutesPerSecond(c));
      if (this.openTime >= c.dayRealSeconds - 1e-6) this.startClosing();
    }
    this.guests.step(dt);
    // M11：熱力圖取樣（固定模擬時間；只讀資料）
    if (phase === 'open' && this.heat) {
      const g = this.guests;
      this.heat.step(dt, { guests: g.all, rides: g.rides.all, queueCapacity: (r) => g.rides.queueCapacity(r), litter: g.cleaning.litter });
    }
    // M07-B：營業中故障或保養／維修中的設施累計停機時間
    if (phase === 'open') {
      for (const r of this.guests.rides.all) if (r.broken || r.service) this.statsFor(r.id, r.placement.def.id, r.placement.def.name).downtime += dt;
    }
    // M07：營業中每模擬秒取樣園區清潔度（每日平均）
    if (phase === 'open') {
      this.cleanSamples.timer += dt;
      if (this.cleanSamples.timer >= 1 - 1e-9) {
        this.cleanSamples.timer -= 1;
        this.cleanSamples.sum += this.guests.cleanliness;
        this.cleanSamples.n++;
      }
    }
    if (this.clock.phase === 'closing') {
      this.closingTime += dt;
      if (this.closingTime >= c.closingTimeout && this.guests.count > 0) this.evacuated += this.guests.evacuate();
      if (this.guests.count === 0 && this.ridesStopped()) this.settle();
    }
  }

  private startClosing(): void {
    this.clock.phase = 'closing';
    this.clock.minute = this.config.closeMinute;
    this.closingTime = 0;
    // 停止生成；尚未登乘（未付款）的遊客退出隊伍並離園，已付款者完成本輪後離開
    this.guests.setSpawning(false);
    // M07：員工不再接新工作：取消未完成的工作與占用、離開場景（未清理的環境保留到下一日）
    this.guests.staff.setOnDuty(false);
    this.emit();
  }

  private ridesStopped(): boolean {
    for (const r of this.guests.rides.all) if (r.phase !== 'idle') return false;
    return true;
  }

  /** 結算（每日只執行一次）：扣除維護費與員工薪資 → 產生報表 → 開始新的記帳日 */
  private settle(): void {
    if (this.settledDay === this.clock.day) return;
    this.settledDay = this.clock.day;
    this.finance.charge(this.config.dailyMaintenance, { kind: 'maintenance' });
    // M07：員工薪資（開園時的名單）每日只扣一次；已支付的營業日隨存檔保存，讀檔與跨日不重複扣除
    if (this.wagesPaidDay !== this.clock.day) {
      this.wagesPaidDay = this.clock.day;
      // 清潔人員與維修技師分開記帳（金額 0 不記錄）
      this.finance.charge(this.wageRoster.janitorWages, { kind: 'staff-wage' });
      this.finance.charge(this.wageRoster.mechanicWages, { kind: 'mechanic-wage' });
    }
    const cleaning = this.cleaningReport();
    const upkeep = this.upkeepReport();
    const { totals } = this.finance.closeDay();
    const { wages: _w, upkeep: _u, ...sum } = summarize(totals);
    for (const r of this.guests.rides.all) if (!this.rideStats.has(r.id)) this.rideStats.set(r.id, this.emptyStats(r.id, r.placement.def.id, r.placement.def.name));
    const rating = ratingOf(this.satisfactionSum, this.guestsLeft);
    const demand = this.demandReport();
    // M08-A：聲望每個營業日只更新一次（Reputation 依營業日防重複；settledDay 已保證本函式每日一次）
    const reputation = this.reputation.settle(this.clock.day, rating);
    const report: DayReport = {
      day: this.clock.day,
      admissions: this.admissions,
      rejected: this.rejected,
      rejectReasons: { ...this.rejectReasons },
      ridesCompleted: this.ridesCompleted,
      ticketRevenue: totals.ticket,
      rideRevenue: totals['ride-fare'],
      rideCosts: totals['ride-cost'],
      maintenance: totals.maintenance,
      buildSpend: totals.build,
      refunds: totals.refund,
      upgradeSpend: totals['ride-upgrade'],
      skinSpend: totals['ride-skin'],
      landSpend: totals.land,
      landTotal: this.finance.totalOf('land'),
      ...sum,
      startMoney: this.startMoney,
      endMoney: this.state.money,
      evacuated: this.evacuated,
      rides: [...this.rideStats.values()].map(toRideReport),
      totals: { ...totals },
      foodRevenue: totals['food-sale'],
      foodCost: totals['food-cost'],
      foodNet: totals['food-sale'] - totals['food-cost'],
      guestsLeft: this.guestsLeft,
      earlyLeaves: this.earlyLeaves,
      abnormalLeaves: this.abnormalLeaves,
      rating,
      complaints: topComplaints(this.lost, 3),
      // 現有設施＋今日曾營業但已拆除的設施（與遊樂設施相同，確保逐店加總＝餐飲總額）
      services: [
        ...[...this.guests.services.all].map((sv) => this.serviceToday(sv.id)!),
        ...[...this.serviceStats.values()].filter((x) => !this.guests.services.get(x.id)).map((x) => ({ ...x, net: x.revenue - x.cost })),
      ],
      wages: totals['staff-wage'] + totals['mechanic-wage'],
      staffCount: this.wageRoster.count,
      cleaning,
      mechanicWages: totals['mechanic-wage'],
      mechanicCount: this.wageRoster.mechanicCount,
      upkeep,
      reputation,
      demand,
      profiles: this.profileReport(),
      groups: this.groupReport(),
      stay: { n: this.guestsLeft, avg: this.guestsLeft ? this.staySum / this.guestsLeft : null },
    };
    this.reports.push(report);
    while (this.reports.length > this.config.historyDays) this.reports.shift();
    // 新的記帳日
    this.startMoney = this.state.money;
    this.admissions = 0;
    this.rejected = 0;
    this.rejectReasons = zeroReasons();
    this.capacityBlocked = 0;
    this.unreachable = 0;
    this.ridesCompleted = 0;
    this.evacuated = 0;
    this.rideStats = new Map();
    this.serviceStats = new Map();
    this.guestsLeft = 0;
    this.staySum = 0;
    this.earlyLeaves = 0;
    this.profileStats = zeroProfileStats();
    this.groupStats = zeroGroupStats();
    this.abnormalLeaves = 0;
    this.satisfactionSum = 0;
    this.lost = new Map();
    this.cleaningStats = zeroCleaning();
    this.cleanSamples = { sum: 0, n: 0, timer: 0 };
    this.wageRoster = { wages: 0, count: 0, janitorWages: 0, mechanicWages: 0, mechanicCount: 0 };
    this.clock.phase = 'settlement';
    this.guests.staff.setManageable(true);
    this.emit();
  }

  private onGuestEvent(e: GuestEvent): void {
    switch (e.type) {
      case 'admit': {
        this.admissions++;
        this.profileStats.admitted[e.guest.traits.profile]++;
        const t = this.groupStats.byType[e.guest.groupType];
        t.guests++;
        t.ticket += e.ticket;
        this.groupStats.ages[e.guest.age]++;
        break;
      }
      case 'group-spawn':
        // 正式營運（有入園規則）才計入；單人每人一組
        if (this.guests.admissionRules) this.groupStats.byType[e.groupType].groups++;
        break;
      case 'group-reject':
        this.groupStats.rejectedGroups++;
        break;
      case 'group-turned-away':
        this.groupStats.turnedAwayGroups++;
        break;
      case 'group-leave':
        this.groupStats.groupLeaves[e.reason]++;
        break;
      case 'nausea-rest':
        this.profileStats.nauseaRest++;
        break;
      case 'early-leave':
        if (e.reason === 'nausea') this.profileStats.nauseaLeave++;
        break;
      case 'reject':
        this.rejected++;
        this.rejectReasons[e.reason]++;
        break;
      case 'turned-away':
        if (e.reason === 'capacity') this.capacityBlocked++;
        else this.unreachable++;
        break;
      case 'ride-end':
        this.ridesCompleted++;
        this.profileStats.rides[e.guest.traits.profile]++;
        this.groupStats.byType[e.guest.groupType].rides++;
        break;
      case 'fare': {
        const s = this.statsFor(e.placement.id, e.placement.def.id, e.placement.def.name);
        s.riders++;
        s.revenue += e.amount;
        // M11：排隊時間（加入隊伍到登乘付款）
        s.waitSum += e.guest.queueTime;
        s.waitN++;
        s.waitMax = Math.max(s.waitMax, e.guest.queueTime);
        this.groupStats.byType[e.guest.groupType].ride += e.amount;
        break;
      }
      case 'service': {
        const p = e.placement;
        let st = this.serviceStats.get(p.id);
        if (!st) {
          st = { id: p.id, defId: p.def.id, name: p.def.name, kind: e.kind, uses: 0, revenue: 0, cost: 0 };
          this.serviceStats.set(p.id, st);
        }
        st.uses++;
        st.revenue += e.price;
        st.cost += e.cost;
        this.groupStats.byType[e.guest.groupType].food += e.price;
        break;
      }
      case 'despawn': {
        // 正常離園計入評價；異常清除另計，不重複計入離園統計
        const g = e.guest;
        // M09-B：離開園區（含異常清除）的遊客最高暈眩值
        const ps = this.profileStats;
        ps.peakSum += g.peakNausea;
        ps.peakN++;
        if (g.peakNausea >= NAUSEA_RULES.strongAt) ps.highNausea++;
        if (e.reason === 'left') {
          this.guestsLeft++;
          this.staySum += Math.max(0, this.guests.time - g.enteredAt);
          this.satisfactionSum += g.satisfaction;
          if (g.earlyLeave) this.earlyLeaves++;
          if (g.earlyLeave) this.groupStats.earlyLeave[g.earlyReason ?? 'mood']++;
          const t = this.groupStats.byType[g.groupType];
          t.left++;
          t.satisfactionSum += g.satisfaction;
          if (g.groupType !== 'solo') {
            this.groupStats.waitSum += g.groupWaitTime;
            this.groupStats.waitN++;
          }
        } else this.abnormalLeaves++;
        let top: MoodReason | null = null;
        for (const [k, v] of Object.entries(g.mood.lost) as [MoodReason, number][]) {
          if (v <= 0) continue;
          const t = this.lost.get(k) ?? { points: 0, guests: 0 };
          t.points += v;
          this.lost.set(k, t);
          if (top === null || v > (g.mood.lost[top] ?? 0)) top = k;
        }
        if (top) this.lost.get(top)!.guests++;
        break;
      }
      case 'litter':
        if (e.action === 'generate') this.cleaningStats.litterGenerated++;
        else if (e.action === 'bin') this.cleaningStats.litterBinned++;
        else this.cleaningStats.litterDropped++;
        break;
      case 'staff-job':
        if (e.task === 'litter') this.cleaningStats.litterCleaned++;
        else if (e.task === 'bin') this.cleaningStats.binsEmptied++;
        else this.cleaningStats.restroomsCleaned++;
        break;
      case 'leave-ride':
        // M11：放棄排隊（逾時或遊客自行離開）；設施停止、故障、斷路造成的離開不計
        if (e.reason === 'timeout' || e.reason === 'leave') this.statsFor(e.placement.id, e.placement.def.id, e.placement.def.name).abandons++;
        break;
      case 'ride-breakdown':
        this.statsFor(e.placement.id, e.placement.def.id, e.placement.def.name).breakdowns++;
        break;
      case 'ride-service': {
        const s = this.statsFor(e.placement.id, e.placement.def.id, e.placement.def.name);
        if (e.work === 'repair') s.repairs++;
        else s.maints++;
        s.upkeep += e.cost;
        break;
      }
      case 'ride-run': {
        const s = this.statsFor(e.placement.id, e.placement.def.id, e.placement.def.name);
        s.runs++;
        s.seats += e.capacity;
        s.cost += e.cost;
        break;
      }
      default:
        break;
    }
  }

  private statsFor(id: number, defId: string, name: string): RideDayStats {
    let s = this.rideStats.get(id);
    if (!s) {
      s = this.emptyStats(id, defId, name);
      this.rideStats.set(id, s);
    }
    return s;
  }

  private emptyStats(id: number, defId: string, name: string): RideDayStats {
    return { id, defId, name, riders: 0, runs: 0, seats: 0, revenue: 0, cost: 0, breakdowns: 0, maints: 0, repairs: 0, upkeep: 0, downtime: 0, waitSum: 0, waitN: 0, waitMax: 0, abandons: 0 };
  }

  private emit(): void {
    for (const l of this.listeners) l();
  }
}

/** 可存檔的階段 */
export type SafePhase = 'preparing' | 'settlement';

export interface OpsSnapshot {
  readonly day: number;
  readonly phase: SafePhase;
  readonly minute: number;
  readonly speed: Speed;
  /** 最後一個已結算的營業日（防止重複結算與重複扣維護費） */
  readonly settledDay: number;
  /** M07：最後一個已支付員工薪資的營業日（與 settledDay 相同；讀檔與跨日不重複扣除） */
  readonly wagesPaidDay: number;
  /** 目前記帳日的期初資金 */
  readonly startMoney: number;
  readonly ticketPrice: number;
  readonly reports: DayReport[];
  /** M08-A（v4）：聲望、歷史最高解鎖等級、最後更新聲望的營業日與聲望歷史 */
  readonly reputation: ReputationSnapshot;
  /** M11（v10）：玩家選擇的園區遊客容量（50／100／150） */
  readonly capacity: number;
  /** M11（v10）：由 v9 以前存檔升級、仍維持舊上限 50（顯示可提升提示） */
  readonly capacityLegacy: boolean;
}

/** 報表為純資料（數字、字串、陣列），以 JSON 深拷貝避免共用參照 */
function structuredCloneReport(r: DayReport): DayReport {
  return JSON.parse(JSON.stringify(r)) as DayReport;
}

function toRideReport(s: RideDayStats): RideReport {
  return {
    id: s.id,
    defId: s.defId,
    name: s.name,
    riders: s.riders,
    runs: s.runs,
    revenue: s.revenue,
    cost: s.cost,
    net: s.revenue - s.cost,
    load: loadOf(s),
    breakdowns: s.breakdowns,
    maints: s.maints,
    repairs: s.repairs,
    upkeep: s.upkeep,
    downtime: s.downtime,
    queue: { seats: s.seats, waitAvg: s.waitN ? s.waitSum / s.waitN : null, waitMax: s.waitMax, abandons: s.abandons },
  };
}

function topComplaints(lost: ReadonlyMap<MoodReason, { points: number; guests: number }>, limit: number): ComplaintStat[] {
  return [...lost.entries()]
    .filter(([, v]) => v.points >= 0.5)
    .sort((a, b) => b[1].points - a[1].points)
    .slice(0, limit)
    .map(([reason, v]) => ({ reason, label: MOOD_REASON_LABELS[reason], points: Math.round(v.points), guests: v.guests }));
}

const fmt = (n: number) => `$${n.toLocaleString('en-US')}`;

/** M08-B：升級路線狀態（介面與測試） */
export interface UpgradeInfo {
  readonly track: UpgradeTrack;
  readonly name: string;
  readonly summary: string;
  readonly tier: number;
  readonly maxTier: number;
  /** 目前效果、下一階與其效果（已達最高階時 null） */
  readonly current: string;
  readonly next: number | null;
  readonly nextEffect: string | null;
  readonly cost: number;
  readonly minLevel: number | null;
  /** 是否已達下一階需要的園區等級 */
  readonly unlocked: boolean;
  /** 不能升級的原因；null＝可以升級 */
  readonly reason: string | null;
}

/** M08-B：外觀狀態 */
/** M08-C 土地總覽 */
export interface LandSummary {
  /** M11：各價格區（原有擴建區、大型外圍區）的已購買／可購買塊數與下一塊價格、等級 */
  readonly zones: readonly { key: string; name: string; purchased: number; purchasable: number; nextPrice: number | null; nextLevel: number | null }[];
  readonly ownedArea: number;
  readonly maxArea: number;
  readonly ownedChunks: number;
  readonly totalChunks: number;
  /** 已額外購買／可額外購買的地塊數 */
  readonly purchased: number;
  readonly purchasable: number;
  /** 原有擴建區下一塊的價格與需要等級（已買完為 null；外圍見 zones） */
  readonly nextPrice: number | null;
  readonly nextLevel: number | null;
  /** 歷史最高解鎖等級 */
  readonly level: number;
  /** 累計土地購買支出 */
  readonly spent: number;
  /** 目前階段可購買（準備中或結算） */
  readonly phaseOk: boolean;
}

/** M08-C 單一地塊 */
export interface LandChunkInfo {
  readonly id: number;
  /** M11：所屬價格區名稱 */
  readonly zone: string;
  readonly label: string;
  readonly direction: string;
  readonly status: ChunkStatus;
  /** 地格範圍（含端點） */
  readonly x0: number;
  readonly z0: number;
  readonly x1: number;
  readonly z1: number;
  readonly area: number;
  /** 價格（已擁有或無法再購買為 0） */
  readonly price: number;
  readonly minLevel: number | null;
  readonly level: number;
  readonly money: number;
  readonly moneyAfter: number;
  /** 不能購買的原因（null＝可以購買） */
  readonly reason: string | null;
}

export interface SkinInfo {
  readonly skin: RideSkin;
  readonly name: string;
  readonly summary: string;
  readonly owned: boolean;
  readonly current: boolean;
  readonly unlocked: boolean;
  readonly minLevel: number;
  /** 初次購買費用（已擁有為 0） */
  readonly cost: number;
  /** 不能購買／切換的原因；null＝可以 */
  readonly reason: string | null;
}
