import { QUEUE_PATH_RULES, queueLineIssue } from '../rides/queuePath';
import type { TileCoord } from '../map/GridMap';
import { CAPACITY_RULES, isCapacity } from '../guests/capacity';
import { FACILITIES, type FacilityDef } from '../build/catalog';
import { ParkBuildings, type Wallet } from '../build/ParkBuildings';
import { RoadNetwork } from '../build/RoadNetwork';
import type { Rotation } from '../build/footprint';
import { ECONOMY, type Speed } from '../economy/economyConfig';
import { FINANCE_KINDS, isIncomeKind, type FinanceKind, type FinanceRecord, type KindTotals } from '../economy/Finance';
import type { DayReport, DemandReport, GroupReport, GroupTypeStats, ProfileReport, SafePhase } from '../economy/ParkOps';
import { AGE_CLASSES, GROUP_TYPES, type AgeClass, type GroupLeaveReason, type GroupType } from '../guests/groups';
import { PROFILE_KEYS, type ProfileKey } from '../guests/guestProfiles';
import { levelFor, MAX_LEVEL, REPUTATION_RULES, type ReputationDay, type ReputationSnapshot } from '../economy/reputation';
import { GridMap } from '../map/GridMap';
import { LAND_RULES, LAND_RULES_V1, LandOwnership, type LandPurchase, type LandRules } from '../map/land';
import type { EntranceArea } from '../map/parkLayout';
import { DISPATCH_RULES, DURABILITY_RULES, isRideDef, type DispatchSettings } from '../rides/rideConfig';
import { BLUEPRINTS, isCoasterModel } from '../rides/coaster/blueprints';
import { DEFAULT_SKIN, isSkin, MAX_TIER, SKIN_IDS, UPGRADE_TRACKS, type RideSkin, type RideUpgrades } from '../rides/rideUpgrades';
import { isServiceDef, SERVICE_SPECS } from '../services/serviceConfig';
import { STARTING_MONEY } from '../state/GameState';
import { CLEANING_RULES, STAFF_KINDS, STAFF_RULES, type StaffKind } from '../staff/staffConfig';
import { GAME_VERSION } from '../version';

/**
 * 存檔格式（純資料 JSON，不含任何 Three.js 物件、DOM、快取或監聽器）。
 *  - 只在安全時點（準備中、結算）保存：沒有遊客、隊伍與運轉中的設施。
 *  - 讀檔前完整驗證；驗證失敗時不變更遊戲狀態。
 *  - `version` 為存檔格式版本；舊版本經由 MIGRATIONS 逐版升級，較新的版本拒絕讀取。
 *    v1：MVP v0.1.0（M06）。v2：M07-A 員工、垃圾、垃圾桶、廁所清潔度、員工薪資。
 *    v3：M07-B（v0.2.0）設施耐久度、故障、玩家安排的保養、維修技師、保養與維修費用及統計。
 *    v4：M08-A 園區聲望、歷史最高解鎖等級、最後更新聲望的營業日、聲望歷史；報表加上聲望與客源。
 *    v5：M08-B 遊樂設施三條升級路線的階級、已擁有與使用中的外觀、升級／外觀投資；財務新增設施升級支出與外觀購買支出。
 *    v6：M08-C 地圖設定版本與最大範圍、已擁有地塊、土地購買紀錄；財務新增土地購買支出；報表加上土地購買支出。
 *    v7：M09-B 報表遊客類型統計。v8：M09-C 報表群組統計。
 *    v9：M10 遊樂設施的雲霄飛車資料（藍圖 id 與是否已通過測試；其他設施為 null）。不保存軌道網格、列車位置或測試數據（由藍圖重新計算）。
 */
export const SAVE_FORMAT = 'tiny-park-tycoon-save';
export const SAVE_VERSION = 10;

/** M08-C：地圖設定版本（最大範圍／地塊大小改變時遞增） */
export const LAND_MAP_VERSION = 2;
/** 匯入檔案大小上限（位元組） */
export const MAX_SAVE_BYTES = 2 * 1024 * 1024;

export interface PlacementSave {
  readonly id: number;
  /** 設施類型（catalog id） */
  readonly type: string;
  readonly x: number;
  readonly z: number;
  readonly rot: Rotation;
  /** 原始建造費（退款依此計算） */
  readonly paid: number;
}

export interface RideSave {
  readonly id: number;
  readonly open: boolean;
  readonly price: number;
  /** 累計搭乘人次、票價收入、運轉次數、營運成本 */
  readonly served: number;
  readonly revenue: number;
  readonly runs: number;
  readonly cost: number;
  /** v3：耐久度（0–100）、故障、玩家安排保養、累計故障／保養／維修次數與費用 */
  readonly durability: number;
  readonly broken: boolean;
  readonly maintRequested: boolean;
  readonly breakdowns: number;
  readonly maints: number;
  readonly repairs: number;
  readonly upkeep: number;
  /** v5：升級階級（各 0–2）、使用中外觀、已擁有外觀（一定含經典原版）、累計升級與外觀支出 */
  readonly upgrades: RideUpgrades;
  readonly skin: RideSkin;
  readonly skins: RideSkin[];
  readonly upgradeSpent: number;
  readonly skinSpent: number;
  /** v9：雲霄飛車（藍圖 id、是否已通過測試運轉）；其他遊樂設施為 null */
  readonly coaster: CoasterSave | null;
  /** v10（M11）：專用排隊道地格（由設施入口外側向外；空陣列＝簡易排隊） */
  readonly queueLine: TileCoord[];
  /** v10（M11）：發車設定（舊設施 100％／5 秒＝原本行為） */
  readonly dispatch: DispatchSettings;
}

export interface CoasterSave {
  readonly blueprint: string;
  readonly tested: boolean;
}

export interface ServiceSave {
  readonly id: number;
  readonly open: boolean;
  readonly price: number;
  /** 累計使用次數、收入、商品成本 */
  readonly uses: number;
  readonly revenue: number;
  readonly cost: number;
  /** v2：清潔度（公共廁所 0–100；其他設施固定 100） */
  readonly clean: number;
}

/** v2：垃圾桶填充量 */
export interface BinSave {
  readonly id: number;
  readonly fill: number;
}

/** v2：道路垃圾（位於可行走道路格） */
export interface LitterSave {
  readonly nextId: number;
  readonly items: { readonly id: number; readonly x: number; readonly z: number }[];
}

/** v2：員工名單（不含即時位置、路線與任務占用） */
export interface StaffSaveData {
  readonly nextId: number;
  readonly members: { readonly id: number; readonly kind: StaffKind; readonly roomId: number; readonly jobsToday: number; readonly jobsTotal: number }[];
}

export interface FinanceSave {
  readonly nextId: number;
  readonly lifetime: KindTotals;
  readonly lifetimeCount: KindTotals;
  readonly today: KindTotals;
  readonly todayCount: KindTotals;
  readonly recent: FinanceRecord[];
}

export interface OpsSave {
  readonly day: number;
  readonly phase: SafePhase;
  readonly minute: number;
  readonly speed: Speed;
  readonly settledDay: number;
  /** v2：已支付員工薪資的營業日（與 settledDay 相同） */
  readonly wagesPaidDay: number;
  readonly startMoney: number;
  readonly ticketPrice: number;
  readonly reports: DayReport[];
  /** v4：聲望（0–100）、歷史最高解鎖等級、最後更新聲望的營業日（＝settledDay）與聲望歷史 */
  readonly reputation: ReputationSnapshot;
  /** v10（M11）：園區遊客容量（50／100／150；壓力測試 200 不存檔） */
  readonly capacity: number;
  /** v10（M11）：由 v9 以前升級、仍維持舊上限 50（介面提示可以提升） */
  readonly capacityLegacy: boolean;
}

/** v6：地圖設定與土地擁有狀態 */
export interface LandSave {
  /** 地圖設定版本（LAND_MAP_VERSION） */
  readonly mapVersion: number;
  /** 最大地圖範圍（西北角地格座標與格數）與地塊邊長 */
  readonly x0: number;
  readonly z0: number;
  readonly width: number;
  readonly depth: number;
  readonly chunkSize: number;
  /** 已擁有的地塊編號（含初始地塊，遞增） */
  readonly owned: number[];
  /** 購買紀錄（依時間順序） */
  readonly purchases: LandPurchase[];
}

export interface ParkSave {
  readonly land: LandSave;
  readonly startingMoney: number;
  readonly money: number;
  readonly nextFacilityId: number;
  readonly placements: PlacementSave[];
  readonly rides: RideSave[];
  readonly services: ServiceSave[];
  readonly bins: BinSave[];
  readonly litter: LitterSave;
  readonly staff: StaffSaveData;
  readonly finance: FinanceSave;
  readonly ops: OpsSave;
  readonly guests: { readonly rngState: number; readonly nextGuestId: number; readonly simTime: number };
}

export interface SaveFile {
  readonly format: typeof SAVE_FORMAT;
  readonly version: number;
  readonly gameVersion: string;
  /** ISO 8601 */
  readonly savedAt: string;
  /** 遞增的修訂編號與唯一識別（多分頁衝突偵測） */
  readonly revision: number;
  readonly saveId: string;
  readonly park: ParkSave;
}

export interface SaveSummary {
  readonly day: number;
  readonly phase: SafePhase;
  readonly money: number;
  readonly savedAt: string;
  readonly gameVersion: string;
  readonly version: number;
  readonly revision: number;
  readonly facilities: number;
  readonly roads: number;
}

export function summarize(f: SaveFile): SaveSummary {
  const roads = f.park.placements.filter((p) => defOf(p.type)?.isPath).length;
  return {
    day: f.park.ops.day,
    phase: f.park.ops.phase,
    money: f.park.money,
    savedAt: f.savedAt,
    gameVersion: f.gameVersion,
    version: f.version,
    revision: f.revision,
    facilities: f.park.placements.length - roads,
    roads,
  };
}

/** 存檔錯誤：corrupt＝無法解析、unsupported＝版本不支援、invalid＝內容不合法 */
export class SaveError extends Error {
  readonly code: 'corrupt' | 'unsupported' | 'invalid';
  constructor(code: 'corrupt' | 'unsupported' | 'invalid', message: string) {
    super(message);
    this.code = code;
    this.name = 'SaveError';
  }
}

/** 版本遷移：MIGRATIONS[n] 將版本 n 的資料升級為 n + 1 */
export type Migration = (raw: Record<string, unknown>) => Record<string, unknown>;
export const MIGRATIONS: Readonly<Record<number, Migration>> = {
  // v1（MVP v0.1.0）→ v2（M07-A）：補上新資料的安全預設值；原有建築、資金、價格、報表與進度完全保留
  1: migrateV1toV2,
  // v2（M07-A）→ v3（M07-B）：遊樂設施耐久度 100、沒有故障、沒有維修技師、維修統計 0；員工、垃圾、清潔度等完全保留
  2: migrateV2toV3,
  // v3（M07-B／v0.2.0）→ v4（M08-A）：聲望 50、Lv.1、沒有聲望歷史；舊報表沒有聲望與客源資料（null）。其餘資料完全保留
  3: migrateV3toV4,
  // v4（M08-A）→ v5（M08-B）：設施沒有升級、擁有並使用經典原版外觀；財務新增兩個投資類型（0）；舊報表投資欄位以建造支出補齊。其餘資料完全保留
  4: migrateV4toV5,
  // v5（M08-B）→ v6（M08-C）：土地為原有 32×32（四個初始地塊）、沒有購買紀錄；財務新增土地購買支出（0）；舊報表土地支出 0。座標、建築與其餘資料完全保留
  5: migrateV5toV6,
  // v6（M08-C／v0.3.0）→ v7（M09-B）：舊報表沒有遊客類型與暈眩統計（profiles＝null，介面顯示「無資料」）；
  // 拒絕原因新增「刺激度不合」——舊版沒有這項檢查，因此舊報表的此項拒絕確實為 0。遊客為當日執行期資料，不新增遊客存檔。其餘資料完全保留
  6: migrateV6toV7,
  // v7（M09-B）→ v8（M09-C）：舊報表沒有群組遊客統計（groups＝null，介面顯示「無資料」）。群組為當日執行期資料，不新增存檔。其餘資料完全保留
  7: migrateV7toV8,
  // v8（M09-C／v0.4.0）→ v9（M10）：舊版沒有雲霄飛車，每座遊樂設施補上 coaster＝null。其餘資料完全保留
  8: migrateV8toV9,
  // v9（M10／v0.5.0）→ v10（M11）：園區容量維持當時的 50 人（顯示可提升提示）；地圖範圍擴大為 96×96（地塊編號與座標不變）；
  // 設施為簡易排隊（沒有排隊道）、發車設定 100％／5 秒（原本行為）。其餘資料完全保留
  9: migrateV9toV10,
};

function migrateV9toV10(raw: Record<string, unknown>): Record<string, unknown> {
  if (!isObj(raw.park)) return raw;
  const park: Record<string, unknown> = { ...raw.park };
  if (isObj(park.ops)) park.ops = { capacity: CAPACITY_RULES.legacy, capacityLegacy: true, ...park.ops };
  // 舊設施：簡易排隊、原本的發車行為
  if (Array.isArray(park.rides)) park.rides = park.rides.map((r) => (isObj(r) ? { queueLine: [], dispatch: { ...DISPATCH_RULES.defaults }, ...r } : r));
  // 舊報表沒有發車／排隊與停留時間資料：null（介面顯示「無資料」，不以 0 代替）
  if (isObj(park.ops) && Array.isArray(park.ops.reports)) {
    const ops = park.ops as Record<string, unknown>;
    park.ops = {
      ...ops,
      reports: (ops.reports as unknown[]).map((r) =>
        isObj(r) ? { stay: null, ...r, rides: Array.isArray(r.rides) ? r.rides.map((x) => (isObj(x) ? { queue: null, ...x } : x)) : r.rides } : r,
      ),
    };
  }
  // 地圖版本 1（64×64，地格 x −16..47、z −32..31）→ 版本 2（96×96，x −32..63、z −64..31）：
  // 原有 16 塊的編號、所有地格座標、建築、道路與入口完全不變，只擴大最大範圍。其他範圍保留原值，由驗證拒絕
  const l = park.land;
  if (isObj(l) && l.mapVersion === 1 && l.x0 === LAND_RULES_V1.x0 && l.z0 === LAND_RULES_V1.z0 && l.width === 64 && l.depth === 64) {
    const v2 = legacyLand(LAND_RULES);
    park.land = { ...l, mapVersion: v2.mapVersion, x0: v2.x0, z0: v2.z0, width: v2.width, depth: v2.depth };
  }
  return { ...raw, park };
}

function migrateV8toV9(raw: Record<string, unknown>): Record<string, unknown> {
  if (!isObj(raw.park)) return raw;
  const park: Record<string, unknown> = { ...raw.park };
  if (Array.isArray(park.rides)) park.rides = park.rides.map((r) => (isObj(r) ? { coaster: null, ...r } : r));
  return { ...raw, park };
}

function migrateV7toV8(raw: Record<string, unknown>): Record<string, unknown> {
  if (!isObj(raw.park)) return raw;
  const park: Record<string, unknown> = { ...raw.park };
  if (isObj(park.ops)) {
    const ops = park.ops;
    park.ops = { ...ops, reports: Array.isArray(ops.reports) ? ops.reports.map((r) => (isObj(r) ? { groups: null, ...r } : r)) : ops.reports };
  }
  return { ...raw, park };
}

function migrateV6toV7(raw: Record<string, unknown>): Record<string, unknown> {
  if (!isObj(raw.park)) return raw;
  const park: Record<string, unknown> = { ...raw.park };
  if (isObj(park.ops)) {
    const ops = park.ops;
    park.ops = {
      ...ops,
      reports: Array.isArray(ops.reports)
        ? ops.reports.map((r) =>
            isObj(r) ? { profiles: null, ...r, rejectReasons: isObj(r.rejectReasons) ? { intensity: 0, ...r.rejectReasons } : r.rejectReasons } : r,
          )
        : ops.reports,
    };
  }
  return { ...raw, park };
}

/** 只擁有初始地塊的土地資料（新遊戲；rules＝LAND_RULES_V1 時為 M08-C 地圖版本 1，供舊存檔遷移） */
export function legacyLand(rules: LandRules = LAND_RULES): LandSave {
  return {
    mapVersion: rules === LAND_RULES_V1 ? 1 : LAND_MAP_VERSION,
    x0: rules.x0,
    z0: rules.z0,
    width: rules.cols * rules.chunkSize,
    depth: rules.rows * rules.chunkSize,
    chunkSize: rules.chunkSize,
    owned: rules.initial.map(([cx, cz]) => rules.cells.findIndex((c) => c.cx === cx && c.cz === cz)).sort((a, b) => a - b),
    purchases: [],
  };
}

function migrateV5toV6(raw: Record<string, unknown>): Record<string, unknown> {
  if (!isObj(raw.park)) return raw;
  const park: Record<string, unknown> = { ...raw.park };
  // 舊土地必須是原有的 32×32；其他大小保留原值，由驗證拒絕
  if (isObj(park.land) && park.land.width === 32 && park.land.depth === 32 && park.land.owned === undefined) park.land = legacyLand(LAND_RULES_V1);
  const addKinds = (t: unknown) => (isObj(t) ? { ...t, land: t.land ?? 0 } : t);
  if (isObj(park.finance)) {
    const f = park.finance;
    park.finance = { ...f, lifetime: addKinds(f.lifetime), lifetimeCount: addKinds(f.lifetimeCount), today: addKinds(f.today), todayCount: addKinds(f.todayCount) };
  }
  if (isObj(park.ops)) {
    const ops = park.ops;
    park.ops = {
      ...ops,
      reports: Array.isArray(ops.reports) ? ops.reports.map((r) => (isObj(r) ? { landSpend: 0, landTotal: 0, ...r, totals: addKinds(r.totals) } : r)) : ops.reports,
    };
  }
  return { ...raw, park };
}

/** v4 存檔沒有的財務類型：補 0（不覆寫已存在的值） */
const V5_KINDS = ['ride-upgrade', 'ride-skin'] as const;

function migrateV4toV5(raw: Record<string, unknown>): Record<string, unknown> {
  if (!isObj(raw.park)) return raw;
  const park: Record<string, unknown> = { ...raw.park };
  const addKinds = (t: unknown) => {
    if (!isObj(t)) return t;
    const o: Record<string, unknown> = { ...t };
    for (const k of V5_KINDS) o[k] ??= 0;
    return o;
  };
  if (isObj(park.finance)) {
    const f = park.finance;
    park.finance = { ...f, lifetime: addKinds(f.lifetime), lifetimeCount: addKinds(f.lifetimeCount), today: addKinds(f.today), todayCount: addKinds(f.todayCount) };
  }
  if (Array.isArray(park.rides)) {
    park.rides = park.rides.map((x) =>
      isObj(x)
        ? { upgrades: { speed: 0, structure: 0, comfort: 0 }, skin: DEFAULT_SKIN, skins: [DEFAULT_SKIN], upgradeSpent: 0, skinSpent: 0, ...x }
        : x,
    );
  }
  if (isObj(park.ops)) {
    const ops = park.ops;
    park.ops = {
      ...ops,
      reports: Array.isArray(ops.reports)
        ? ops.reports.map((r) =>
            isObj(r) ? { upgradeSpend: 0, skinSpend: 0, investment: typeof r.buildSpend === 'number' ? r.buildSpend : 0, ...r, totals: addKinds(r.totals) } : r,
          )
        : ops.reports,
    };
  }
  return { ...raw, park };
}

function migrateV3toV4(raw: Record<string, unknown>): Record<string, unknown> {
  if (!isObj(raw.park)) return raw;
  const park: Record<string, unknown> = { ...raw.park };
  if (isObj(park.ops)) {
    const ops = park.ops;
    park.ops = {
      ...ops,
      // 舊存檔已結算的營業日不再更新聲望（lastDay＝settledDay），下一次結算才開始累積
      reputation: ops.reputation ?? { value: REPUTATION_RULES.initial, maxLevel: 1, lastDay: ops.settledDay, history: [] },
      reports: Array.isArray(ops.reports) ? ops.reports.map((r) => (isObj(r) ? { reputation: null, demand: null, ...r } : r)) : ops.reports,
    };
  }
  return { ...raw, park };
}

/** v2 存檔沒有的財務類型：補 0（不覆寫已存在的值） */
const V3_KINDS = ['mechanic-wage', 'ride-maint', 'ride-repair'] as const;
const ZERO_UPKEEP_REPORT = { breakdowns: 0, maints: 0, maintCost: 0, repairs: 0, repairCost: 0, downtime: 0, brokenAtClose: 0 };

function migrateV2toV3(raw: Record<string, unknown>): Record<string, unknown> {
  if (!isObj(raw.park)) return raw;
  const park: Record<string, unknown> = { ...raw.park };
  const addKinds = (t: unknown) => {
    if (!isObj(t)) return t;
    const o: Record<string, unknown> = { ...t };
    for (const k of V3_KINDS) o[k] ??= 0;
    return o;
  };
  if (isObj(park.finance)) {
    const f = park.finance;
    park.finance = { ...f, lifetime: addKinds(f.lifetime), lifetimeCount: addKinds(f.lifetimeCount), today: addKinds(f.today), todayCount: addKinds(f.todayCount) };
  }
  if (Array.isArray(park.rides)) {
    park.rides = park.rides.map((x) =>
      isObj(x)
        ? { durability: 100, broken: false, maintRequested: false, breakdowns: 0, maints: 0, repairs: 0, upkeep: 0, ...x }
        : x,
    );
  }
  if (isObj(park.ops)) {
    const ops = park.ops;
    park.ops = {
      ...ops,
      reports: Array.isArray(ops.reports)
        ? ops.reports.map((r) =>
            isObj(r)
              ? {
                  mechanicWages: 0,
                  mechanicCount: 0,
                  upkeep: { ...ZERO_UPKEEP_REPORT },
                  ...r,
                  totals: addKinds(r.totals),
                  rides: Array.isArray(r.rides)
                    ? r.rides.map((x) => (isObj(x) ? { breakdowns: 0, maints: 0, repairs: 0, upkeep: 0, downtime: 0, ...x } : x))
                    : r.rides,
                }
              : r,
          )
        : ops.reports,
    };
  }
  return { ...raw, park };
}

function migrateV1toV2(raw: Record<string, unknown>): Record<string, unknown> {
  if (!isObj(raw.park)) return raw;
  const park: Record<string, unknown> = { ...raw.park };
  const addWage = (t: unknown) => (isObj(t) ? { ...t, 'staff-wage': t['staff-wage'] ?? 0 } : t);
  if (isObj(park.finance)) {
    const f = park.finance;
    park.finance = { ...f, lifetime: addWage(f.lifetime), lifetimeCount: addWage(f.lifetimeCount), today: addWage(f.today), todayCount: addWage(f.todayCount) };
  }
  // 廁所清潔度 100；無垃圾桶、無道路垃圾、無員工
  if (Array.isArray(park.services)) park.services = park.services.map((x) => (isObj(x) ? { ...x, clean: 100 } : x));
  park.bins = [];
  park.litter = { nextId: 1, items: [] };
  park.staff = { nextId: 1, members: [] };
  if (isObj(park.ops)) {
    const ops = park.ops;
    park.ops = {
      ...ops,
      wagesPaidDay: ops.settledDay,
      reports: Array.isArray(ops.reports)
        ? ops.reports.map((r) =>
            isObj(r)
              ? {
                  ...r,
                  totals: addWage(r.totals),
                  wages: 0,
                  staffCount: 0,
                  cleaning: { ...ZERO_CLEANING_REPORT },
                }
              : r,
          )
        : ops.reports,
    };
  }
  return { ...raw, park };
}

/** 舊報表（v1）沒有清潔統計：全部為 0，平均清潔度無資料 */
const ZERO_CLEANING_REPORT = {
  litterGenerated: 0,
  litterBinned: 0,
  litterDropped: 0,
  litterCleaned: 0,
  binsEmptied: 0,
  restroomsCleaned: 0,
  litterAtClose: 0,
  fullBinsAtClose: 0,
  cleanlinessAvg: null,
  cleanlinessEnd: 100,
};

export function migrate(raw: unknown, migrations: Readonly<Record<number, Migration>> = MIGRATIONS, target = SAVE_VERSION): Record<string, unknown> {
  if (!isObj(raw) || raw.format !== SAVE_FORMAT) throw new SaveError('invalid', '不是 Tiny Park Tycoon 的存檔');
  let v = raw.version;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) throw new SaveError('invalid', '存檔版本欄位不正確');
  if (v > target) throw new SaveError('unsupported', `存檔版本 ${v} 較新，目前遊戲只支援到版本 ${target}，請更新遊戲`);
  let data: Record<string, unknown> = raw;
  while (v < target) {
    const m = migrations[v];
    if (!m) throw new SaveError('unsupported', `不支援的舊版存檔（版本 ${v}）`);
    data = m(data);
    v++;
    data = { ...data, version: v };
  }
  return data;
}

export interface SaveEnv {
  readonly map: GridMap;
  readonly entrance: EntranceArea;
  /** M08-C：土地規則（預設 LAND_RULES） */
  readonly landRules?: LandRules;
}

/** 驗證用的獨立地圖：複製地格種類，擁有狀態由存檔決定（不影響目前遊戲） */
function scratchLand(env: SaveEnv): { map: GridMap; land: LandOwnership } {
  const m = env.map;
  const map = new GridMap(m.width, m.depth, m.tileSize, { x0: m.x0, z0: m.z0, originX: m.originX, originZ: m.originZ });
  m.forEach((t) => {
    if (t.kind !== 'grass' || !t.buildable) map.setKind(t.x, t.z, t.kind, t.buildable);
  });
  return { map, land: new LandOwnership(map, env.landRules ?? LAND_RULES) };
}

/** 解析 JSON 字串 → 遷移 → 完整驗證。失敗時丟出 SaveError。 */
export function parseSave(text: string, env: SaveEnv): SaveFile {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SaveError('corrupt', '存檔已損毀（JSON 格式錯誤）');
  }
  return validateSave(migrate(raw), env);
}

// —— 驗證 ——

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const DEFS = new Map(FACILITIES.map((f) => [f.id, f]));
const defOf = (id: string): FacilityDef | undefined => DEFS.get(id);
const NULL_WALLET: Wallet = { money: Infinity, spend: () => true, credit: () => {}, charge: () => {} };
const EPS = 1e-6;

class V {
  private readonly path: string;
  constructor(path: string) {
    this.path = path;
  }

  fail(msg: string): never {
    throw new SaveError('invalid', `存檔內容不正確：${this.path} ${msg}`);
  }

  at(key: string | number): V {
    return new V(typeof key === 'number' ? `${this.path}[${key}]` : `${this.path}.${key}`);
  }

  obj(v: unknown): Record<string, unknown> {
    if (!isObj(v)) this.fail('必須是物件');
    return v;
  }

  arr(v: unknown, max = Infinity): unknown[] {
    if (!Array.isArray(v)) this.fail('必須是陣列');
    if (v.length > max) this.fail(`超過 ${max} 筆`);
    return v;
  }

  num(v: unknown, opts: { int?: boolean; min?: number; max?: number } = {}): number {
    if (typeof v !== 'number' || !Number.isFinite(v)) this.fail('必須是有限數字');
    if (opts.int && !Number.isInteger(v)) this.fail('必須是整數');
    if (opts.min !== undefined && v < opts.min) this.fail(`不可小於 ${opts.min}`);
    if (opts.max !== undefined && v > opts.max) this.fail(`不可大於 ${opts.max}`);
    return v;
  }

  numOrNull(v: unknown): number | null {
    return v === null ? null : this.num(v);
  }

  str(v: unknown, max = 200): string {
    if (typeof v !== 'string') this.fail('必須是字串');
    if (v.length > max) this.fail('過長');
    return v;
  }

  bool(v: unknown): boolean {
    if (typeof v !== 'boolean') this.fail('必須是布林值');
    return v;
  }

  oneOf<T extends string>(v: unknown, list: readonly T[]): T {
    if (typeof v !== 'string' || !(list as readonly string[]).includes(v)) this.fail(`必須是 ${list.join('／')} 之一`);
    return v as T;
  }

  oneOfNum<T extends number>(v: unknown, list: readonly T[]): T {
    if (typeof v !== 'number' || !(list as readonly number[]).includes(v)) this.fail(`必須是 ${list.join('／')} 之一`);
    return v as T;
  }
}

function totals(v: V, raw: unknown, int = false): KindTotals {
  const o = v.obj(raw);
  const out = {} as KindTotals;
  for (const k of FINANCE_KINDS) out[k] = v.at(k).num(o[k], { min: 0, int });
  return out;
}

const signedNet = (t: Readonly<KindTotals>) => FINANCE_KINDS.reduce((s, k) => s + (isIncomeKind(k) ? t[k] : -t[k]), 0);
const priceOpts = { int: true, min: ECONOMY.priceMin, max: ECONOMY.priceMax };

/** 完整驗證並回傳只含已知欄位的乾淨資料（未知欄位丟棄） */
export function validateSave(raw: unknown, env: SaveEnv): SaveFile {
  const root = new V('存檔');
  const o = root.obj(raw);
  if (o.format !== SAVE_FORMAT) root.fail('格式識別不正確');
  const version = root.at('version').num(o.version, { int: true, min: 1 });
  if (version !== SAVE_VERSION) throw new SaveError('unsupported', `不支援的存檔版本 ${version}`);
  const gameVersion = root.at('gameVersion').str(o.gameVersion, 32);
  const savedAt = root.at('savedAt').str(o.savedAt, 40);
  if (!Number.isFinite(Date.parse(savedAt))) root.at('savedAt').fail('不是有效的時間');
  const revision = root.at('revision').num(o.revision, { int: true, min: 1 });
  const saveId = root.at('saveId').str(o.saveId, 64);
  const park = validatePark(root.at('park'), o.park, env);
  return { format: SAVE_FORMAT, version, gameVersion, savedAt, revision, saveId, park };
}

function validatePark(v: V, raw: unknown, env: SaveEnv): ParkSave {
  const p = v.obj(raw);
  // 土地
  const lv = v.at('land');
  const lo0 = lv.obj(p.land);
  const rules = env.landRules ?? LAND_RULES;
  const mapVersion = lv.at('mapVersion').num(lo0.mapVersion, { int: true, min: 1 });
  if (mapVersion !== LAND_MAP_VERSION) lv.at('mapVersion').fail(`不支援的地圖設定版本 ${mapVersion}`);
  const lx0 = lv.at('x0').num(lo0.x0, { int: true });
  const lz0 = lv.at('z0').num(lo0.z0, { int: true });
  const width = lv.at('width').num(lo0.width, { int: true });
  const depth = lv.at('depth').num(lo0.depth, { int: true });
  const chunkSize = lv.at('chunkSize').num(lo0.chunkSize, { int: true });
  if (width !== env.map.width || depth !== env.map.depth || lx0 !== env.map.x0 || lz0 !== env.map.z0 || chunkSize !== rules.chunkSize)
    lv.fail(`地圖範圍 ${width}×${depth}（${lx0}, ${lz0}）與遊戲（${env.map.width}×${env.map.depth}（${env.map.x0}, ${env.map.z0}））不符`);
  const sc = scratchLand(env);
  const ov = lv.at('owned');
  const owned = ov.arr(lo0.owned, sc.land.count).map((x, i) => ov.at(i).num(x, { int: true, min: 0, max: sc.land.count - 1 }));
  for (let i = 1; i < owned.length; i++) if (owned[i] <= owned[i - 1]) ov.fail('地塊編號必須遞增且不重複');
  const landOk = sc.land.restore(owned);
  if (!landOk.ok) ov.fail(landOk.reason);
  const pcv = lv.at('purchases');
  const bought = new Set<number>();
  const purchases: LandPurchase[] = pcv.arr(lo0.purchases, sc.land.count).map((r, i) => {
    const e = pcv.at(i);
    const o = e.obj(r);
    const id = e.at('id').num(o.id, { int: true, min: 0, max: sc.land.count - 1 });
    if (!owned.includes(id) || sc.land.isInitial(id)) e.at('id').fail(`地塊 ${id} 不是已購買的地塊`);
    if (bought.has(id)) e.at('id').fail(`地塊 ${id} 重複購買`);
    bought.add(id);
    return { id, day: e.at('day').num(o.day, { int: true, min: 1 }), price: e.at('price').num(o.price, { min: 0, max: 1e9 }) };
  });
  if (purchases.length !== sc.land.purchased) pcv.fail(`購買紀錄 ${purchases.length} 筆與已購買地塊 ${sc.land.purchased} 塊不一致`);
  sc.land.restore(owned, purchases);
  const land: LandSave = { mapVersion, x0: lx0, z0: lz0, width, depth, chunkSize, owned, purchases };
  const startingMoney = v.at('startingMoney').num(p.startingMoney);
  const money = v.at('money').num(p.money);
  const nextFacilityId = v.at('nextFacilityId').num(p.nextFacilityId, { int: true, min: 1 });

  // 建築與道路：以與建造相同的規則在獨立的暫存資料上驗證（範圍、入口、重疊、入口通道、編號唯一）
  const pv = v.at('placements');
  const placements: PlacementSave[] = pv.arr(p.placements, env.map.size).map((r, i) => {
    const e = pv.at(i);
    const o = e.obj(r);
    const type = e.at('type').str(o.type, 40);
    if (!defOf(type)) e.at('type').fail(`未知的設施類型「${type}」`);
    return {
      id: e.at('id').num(o.id, { int: true, min: 1 }),
      type,
      x: e.at('x').num(o.x, { int: true, min: env.map.x0, max: env.map.x1 - 1 }),
      z: e.at('z').num(o.z, { int: true, min: env.map.z0, max: env.map.z1 - 1 }),
      rot: e.at('rot').num(o.rot, { int: true, min: 0, max: 3 }) as Rotation,
      paid: e.at('paid').num(o.paid, { min: 0, max: 1e9 }),
    };
  });
  // 以存檔的土地擁有狀態驗證：所有建築的完整占地必須在已擁有的土地上
  const scratch = new ParkBuildings(sc.map, env.entrance, NULL_WALLET);
  const placed = scratch.restore(
    placements.map((d) => ({ ...d, def: defOf(d.type)! })),
    nextFacilityId,
  );
  if (!placed.ok) pv.fail(placed.reason);
  const byId = new Map(placements.map((d) => [d.id, d]));

  // 遊樂設施設定：每座遊樂設施恰好一筆
  const rv = v.at('rides');
  const rides: RideSave[] = rv.arr(p.rides, placements.length).map((r, i) => {
    const e = rv.at(i);
    const o = e.obj(r);
    const id = e.at('id').num(o.id, { int: true, min: 1 });
    const pl = byId.get(id);
    if (!pl || !isRideDef(pl.type)) e.at('id').fail(`#${id} 不是遊樂設施`);
    return {
      id,
      open: e.at('open').bool(o.open),
      price: e.at('price').num(o.price, priceOpts),
      served: e.at('served').num(o.served, { int: true, min: 0 }),
      revenue: e.at('revenue').num(o.revenue, { min: 0 }),
      runs: e.at('runs').num(o.runs, { int: true, min: 0 }),
      cost: e.at('cost').num(o.cost, { min: 0 }),
      ...rideCondition(e, o),
      ...rideUpgradeSave(e, o),
      coaster: rideCoasterSave(e, o, pl?.type ?? ''),
      queueLine: rideQueueLine(e, o, byId, env),
      dispatch: rideDispatch(e, o),
    };
  });
  // M11：每一格排隊道路恰好屬於一座設施的排隊道
  {
    const owned = new Set<string>();
    for (const r of rides) for (const c of r.queueLine) {
      const k = `${c.x},${c.z}`;
      if (owned.has(k)) rv.fail(`排隊道地格 (${c.x}, ${c.z}) 屬於多座設施`);
      owned.add(k);
    }
    const qs = placements.filter((pl) => pl.type === QUEUE_PATH_RULES.defId);
    for (const q of qs) if (!owned.has(`${q.x},${q.z}`)) pv.fail(`排隊道路 #${q.id} 不屬於任何設施`);
  }
  const sv = v.at('services');
  const services: ServiceSave[] = sv.arr(p.services, placements.length).map((r, i) => {
    const e = sv.at(i);
    const o = e.obj(r);
    const id = e.at('id').num(o.id, { int: true, min: 1 });
    const pl = byId.get(id);
    if (!pl || !isServiceDef(pl.type)) return e.at('id').fail(`#${id} 不是商店或服務設施`);
    const food = SERVICE_SPECS[pl.type]!.kind === 'food';
    const price = e.at('price').num(o.price, food ? priceOpts : { min: 0, max: 0 });
    return {
      id,
      open: e.at('open').bool(o.open),
      price,
      uses: e.at('uses').num(o.uses, { int: true, min: 0 }),
      revenue: e.at('revenue').num(o.revenue, { min: 0 }),
      cost: e.at('cost').num(o.cost, { min: 0 }),
      clean: e.at('clean').num(o.clean, SERVICE_SPECS[pl.type]!.kind === 'restroom' ? { min: 0, max: 100 } : { min: 100, max: 100 }),
    };
  });
  const expectSettings = (list: { id: number }[], pred: (t: string) => boolean, e: V) => {
    const ids = new Set<number>();
    for (const s of list) {
      if (ids.has(s.id)) e.fail(`設施 #${s.id} 重複`);
      ids.add(s.id);
    }
    for (const d of placements) if (pred(d.type) && !ids.has(d.id)) e.fail(`缺少設施 #${d.id} 的設定`);
  };
  expectSettings(rides, isRideDef, rv);
  expectSettings(services, isServiceDef, sv);

  // v2：垃圾桶（每座恰好一筆）、道路垃圾（只能在可行走道路上）、員工（休息室容量與上限）
  const bv = v.at('bins');
  const bins: BinSave[] = bv.arr(p.bins, placements.length).map((r, i) => {
    const e = bv.at(i);
    const o = e.obj(r);
    const id = e.at('id').num(o.id, { int: true, min: 1 });
    if (defOf(byId.get(id)?.type ?? '')?.role !== 'trash-bin') e.at('id').fail(`#${id} 不是垃圾桶`);
    return { id, fill: e.at('fill').num(o.fill, { int: true, min: 0, max: CLEANING_RULES.binCapacity }) };
  });
  expectSettings(bins, (t) => defOf(t)?.role === 'trash-bin', bv);
  const roads = new RoadNetwork(env.map, env.entrance, scratch);
  const lv2 = v.at('litter');
  const lo = lv2.obj(p.litter);
  const litterNext = lv2.at('nextId').num(lo.nextId, { int: true, min: 1 });
  const lit = lv2.at('items');
  const litterIds = new Set<number>();
  const items = lit.arr(lo.items, CLEANING_RULES.maxLitter).map((r, i) => {
    const e = lit.at(i);
    const o = e.obj(r);
    const id = e.at('id').num(o.id, { int: true, min: 1, max: litterNext - 1 });
    if (litterIds.has(id)) e.at('id').fail('重複');
    litterIds.add(id);
    const x = e.at('x').num(o.x, { int: true, min: env.map.x0, max: env.map.x1 - 1 });
    const z = e.at('z').num(o.z, { int: true, min: env.map.z0, max: env.map.z1 - 1 });
    if (!roads.isWalkable(x, z)) e.fail(`垃圾位置 (${x}, ${z}) 不是道路`);
    return { id, x, z };
  });
  const stv = v.at('staff');
  const so = stv.obj(p.staff);
  const staffNext = stv.at('nextId').num(so.nextId, { int: true, min: 1 });
  const mv = stv.at('members');
  const staffIds = new Set<number>();
  const perRoom = new Map<number, number>();
  const members = mv.arr(so.members, STAFF_RULES.maxStaff).map((r, i) => {
    const e = mv.at(i);
    const o = e.obj(r);
    const id = e.at('id').num(o.id, { int: true, min: 1, max: staffNext - 1 });
    if (staffIds.has(id)) e.at('id').fail('員工編號重複');
    staffIds.add(id);
    const kind = e.at('kind').oneOf(o.kind, Object.keys(STAFF_KINDS) as StaffKind[]);
    const roomId = e.at('roomId').num(o.roomId, { int: true, min: 1 });
    if (defOf(byId.get(roomId)?.type ?? '')?.role !== 'staff-room') e.at('roomId').fail(`#${roomId} 不是員工休息室`);
    const n = (perRoom.get(roomId) ?? 0) + 1;
    if (n > STAFF_RULES.roomCapacity) e.at('roomId').fail(`休息室 #${roomId} 超過 ${STAFF_RULES.roomCapacity} 人`);
    perRoom.set(roomId, n);
    const jobsTotal = e.at('jobsTotal').num(o.jobsTotal, { int: true, min: 0 });
    const jobsToday = e.at('jobsToday').num(o.jobsToday, { int: true, min: 0, max: jobsTotal });
    return { id, kind, roomId, jobsToday, jobsTotal };
  });

  const ops = validateOps(v.at('ops'), p.ops);
  const finance = validateFinance(v.at('finance'), p.finance, ops);

  // 亂數與編號
  const gv = v.at('guests');
  const g = gv.obj(p.guests);
  const guests = {
    rngState: gv.at('rngState').num(g.rngState, { int: true, min: 0, max: 0xffffffff }),
    nextGuestId: gv.at('nextGuestId').num(g.nextGuestId, { int: true, min: 1 }),
    simTime: gv.at('simTime').num(g.simTime, { min: 0 }),
  };

  // 對帳：期初資金 + 所有交易淨額＝目前資金；記帳日期初資金 + 今日淨額＝目前資金
  if (Math.abs(startingMoney + signedNet(finance.lifetime) - money) > EPS) v.at('money').fail('與財務紀錄不一致');
  if (Math.abs(ops.startMoney + signedNet(finance.today) - money) > EPS) v.at('ops.startMoney').fail('與今日財務紀錄不一致');
  const last = ops.reports[ops.reports.length - 1];
  if (last && Math.abs(last.endMoney - ops.startMoney) > EPS) v.at('ops.reports').fail('最後一日的期末資金與目前記帳日期初資金不一致');
  // v5：現有設施的升級／外觀支出不可超過財務累計（已拆除設施的支出仍留在累計中）
  const spentUp = rides.reduce((a, r) => a + r.upgradeSpent, 0);
  const spentSkin = rides.reduce((a, r) => a + r.skinSpent, 0);
  if (spentUp > finance.lifetime['ride-upgrade'] + EPS) v.at('rides').fail('升級支出超過財務紀錄');
  if (spentSkin > finance.lifetime['ride-skin'] + EPS) v.at('rides').fail('外觀支出超過財務紀錄');
  // v6：土地購買紀錄總額＝財務累計土地購買支出（所有權永久保留，因此兩者必須完全一致）
  const landSpent = purchases.reduce((a, x) => a + x.price, 0);
  if (Math.abs(landSpent - finance.lifetime.land) > EPS) v.at('land.purchases').fail('土地購買金額與財務紀錄不一致');
  if (purchases.length !== finance.lifetimeCount.land) v.at('land.purchases').fail('土地購買次數與財務紀錄不一致');

  return {
    land,
    startingMoney,
    money,
    nextFacilityId,
    placements,
    rides,
    services,
    bins,
    litter: { nextId: litterNext, items },
    staff: { nextId: staffNext, members },
    finance,
    ops,
    guests,
  };
}

/** v5：升級階級 0–2；外觀清單只含已知外觀、不重複、一定含經典原版，使用中的外觀必須已擁有 */
function rideUpgradeSave(e: V, o: Record<string, unknown>) {
  const uv = e.at('upgrades');
  const uo = uv.obj(o.upgrades);
  const upgrades = {} as RideUpgrades;
  for (const k of UPGRADE_TRACKS) upgrades[k] = uv.at(k).num(uo[k], { int: true, min: 0, max: MAX_TIER });
  const kv = e.at('skins');
  const owned = kv.arr(o.skins, SKIN_IDS.length).map((x, i) => (isSkin(x) ? x : kv.at(i).fail('不是可用的外觀')));
  if (new Set(owned).size !== owned.length) kv.fail('外觀重複');
  if (!owned.includes(DEFAULT_SKIN)) kv.fail('缺少經典原版');
  const skin = isSkin(o.skin) ? o.skin : e.at('skin').fail('不是可用的外觀');
  if (!owned.includes(skin)) e.at('skin').fail('使用中的外觀尚未擁有');
  return {
    upgrades,
    skin,
    skins: SKIN_IDS.filter((k) => owned.includes(k)),
    upgradeSpent: e.at('upgradeSpent').num(o.upgradeSpent, { min: 0 }),
    skinSpent: e.at('skinSpent').num(o.skinSpent, { min: 0 }),
  };
}

/** v9：雲霄飛車只能使用該類型的固定藍圖；其他遊樂設施必須為 null */
function rideCoasterSave(e: V, o: Record<string, unknown>, type: string): CoasterSave | null {
  const cv = e.at('coaster');
  if (!isCoasterModel(type)) {
    if (o.coaster !== null) cv.fail('不是雲霄飛車，必須為 null');
    return null;
  }
  const co = cv.obj(o.coaster);
  const blueprint = cv.at('blueprint').str(co.blueprint, 64);
  if (blueprint !== BLUEPRINTS[type].id) cv.at('blueprint').fail(`不是 ${type} 可用的軌道藍圖`);
  return { blueprint, tested: cv.at('tested').bool(co.tested) };
}

/** v3：耐久度與故障（故障只在完成一輪後降到門檻以下時發生，因此兩者必須一致） */
function rideQueueLine(e: V, o: Record<string, unknown>, byId: Map<number, PlacementSave>, env: SaveEnv): TileCoord[] {
  const qv = e.at('queueLine');
  const at = new Map<string, PlacementSave>();
  for (const pl of byId.values()) at.set(`${pl.x},${pl.z}`, pl);
  const line = qv.arr(o.queueLine, QUEUE_PATH_RULES.maxTiles).map((c, i) => {
    const cv = qv.at(i);
    const co = cv.obj(c);
    const x = cv.at('x').num(co.x, { int: true, min: env.map.x0, max: env.map.x1 - 1 });
    const z = cv.at('z').num(co.z, { int: true, min: env.map.z0, max: env.map.z1 - 1 });
    if (at.get(`${x},${z}`)?.type !== QUEUE_PATH_RULES.defId) cv.fail(`(${x}, ${z}) 不是排隊道路`);
    return { x, z };
  });
  const issue = queueLineIssue(line);
  if (issue) qv.fail(issue);
  return line;
}

function rideDispatch(e: V, o: Record<string, unknown>): DispatchSettings {
  const dv = e.at('dispatch');
  const d = dv.obj(o.dispatch);
  return { minLoad: dv.at('minLoad').oneOfNum(d.minLoad, DISPATCH_RULES.minLoads), maxWait: dv.at('maxWait').oneOfNum(d.maxWait, DISPATCH_RULES.maxWaits) };
}

function rideCondition(e: V, o: Record<string, unknown>) {
  const durability = e.at('durability').num(o.durability, { min: 0, max: DURABILITY_RULES.max });
  const broken = e.at('broken').bool(o.broken);
  if (broken !== durability <= DURABILITY_RULES.brokenAt) e.at('broken').fail('與耐久度不一致');
  const maintRequested = e.at('maintRequested').bool(o.maintRequested);
  if (maintRequested && durability >= DURABILITY_RULES.max) e.at('maintRequested').fail('耐久度已滿不需要保養');
  return {
    durability,
    broken,
    maintRequested,
    breakdowns: e.at('breakdowns').num(o.breakdowns, { int: true, min: 0 }),
    maints: e.at('maints').num(o.maints, { int: true, min: 0 }),
    repairs: e.at('repairs').num(o.repairs, { int: true, min: 0 }),
    upkeep: e.at('upkeep').num(o.upkeep, { min: 0 }),
  };
}

function validateOps(v: V, raw: unknown): OpsSave {
  const o = v.obj(raw);
  const day = v.at('day').num(o.day, { int: true, min: 1, max: 1e6 });
  const phase = v.at('phase').oneOf(o.phase, ['preparing', 'settlement'] as const);
  const minute = v.at('minute').num(o.minute);
  if (minute !== (phase === 'preparing' ? ECONOMY.openMinute : ECONOMY.closeMinute)) v.at('minute').fail('與營運階段不一致');
  const speed = v.at('speed').num(o.speed, { int: true }) as Speed;
  if (!ECONOMY.speeds.includes(speed)) v.at('speed').fail('不是可用的速度');
  const settledDay = v.at('settledDay').num(o.settledDay, { int: true, min: 0 });
  // 準備中：前一日已結算；結算：今日已結算（讀檔後不會重複結算或重複扣除維護費）
  if (settledDay !== (phase === 'settlement' ? day : day - 1)) v.at('settledDay').fail('與營業日及階段不一致');
  const wagesPaidDay = v.at('wagesPaidDay').num(o.wagesPaidDay, { int: true, min: 0 });
  if (wagesPaidDay !== settledDay) v.at('wagesPaidDay').fail('與已結算營業日不一致');
  const startMoney = v.at('startMoney').num(o.startMoney);
  const ticketPrice = v.at('ticketPrice').num(o.ticketPrice, priceOpts);
  const rv = v.at('reports');
  const reports = rv.arr(o.reports, ECONOMY.historyDays).map((r, i) => validateReport(rv.at(i), r));
  for (let i = 1; i < reports.length; i++) if (reports[i]!.day !== reports[i - 1]!.day + 1) rv.fail('營業日不連續');
  const last = reports[reports.length - 1];
  if (settledDay > 0 && last?.day !== settledDay) rv.fail('最後一份報表與已結算營業日不一致');
  if (settledDay === 0 && reports.length) rv.fail('尚未結算卻有報表');
  if (settledDay > 0 && reports.length < Math.min(settledDay, ECONOMY.historyDays)) rv.fail('報表數量不足');
  const reputation = validateReputation(v.at('reputation'), o.reputation, settledDay);
  const capacity = v.at('capacity').num(o.capacity, { int: true });
  if (!isCapacity(capacity)) v.at('capacity').fail('不是可用的園區容量（50、100 或 150 人）');
  const capacityLegacy = v.at('capacityLegacy').bool(o.capacityLegacy);
  if (capacityLegacy && capacity !== CAPACITY_RULES.legacy) v.at('capacityLegacy').fail('舊上限提示只能搭配 50 人');
  return { day, phase, minute, speed, settledDay, wagesPaidDay, startMoney, ticketPrice, reports, reputation, capacity, capacityLegacy };
}

const repOpts = { min: REPUTATION_RULES.min, max: REPUTATION_RULES.max };

function validateRepDay(e: V, raw: unknown): ReputationDay {
  const x = e.obj(raw);
  const before = e.at('before').num(x.before, repOpts);
  const after = e.at('after').num(x.after, repOpts);
  const delta = e.at('delta').num(x.delta);
  if (Math.abs(after - before - delta) > EPS) e.at('delta').fail('與前後聲望不一致');
  const rating = x.rating === null ? null : e.at('rating').num(x.rating, { min: 0, max: 100 });
  const weight = e.at('weight').num(x.weight, { min: 0, max: 1 });
  if ((rating === null) !== (weight === 0)) e.at('weight').fail('與當日評價不一致');
  const maxLevel = e.at('maxLevel').num(x.maxLevel, { int: true, min: 1, max: MAX_LEVEL });
  if (maxLevel < levelFor(after)) e.at('maxLevel').fail('低於聲望對應的等級');
  const uv = e.at('unlocked');
  const unlocked = uv.arr(x.unlocked, MAX_LEVEL).map((n, i) => uv.at(i).num(n, { int: true, min: 2, max: maxLevel }));
  return { day: e.at('day').num(x.day, { int: true, min: 1 }), before, after, delta, rating, samples: e.at('samples').num(x.samples, { int: true, min: 0 }), weight, maxLevel, unlocked };
}

function validateReputation(v: V, raw: unknown, settledDay: number): ReputationSnapshot {
  const o = v.obj(raw);
  const value = v.at('value').num(o.value, repOpts);
  const maxLevel = v.at('maxLevel').num(o.maxLevel, { int: true, min: 1, max: MAX_LEVEL });
  if (maxLevel < levelFor(value)) v.at('maxLevel').fail('低於目前聲望對應的等級');
  const lastDay = v.at('lastDay').num(o.lastDay, { int: true, min: 0 });
  // 聲望與結算同步：每個已結算的營業日都已更新（讀檔後不會重複更新）
  if (lastDay !== settledDay) v.at('lastDay').fail('與已結算營業日不一致');
  const hv = v.at('history');
  const history = hv.arr(o.history, REPUTATION_RULES.historyDays).map((r, i) => validateRepDay(hv.at(i), r));
  for (let i = 1; i < history.length; i++) if (history[i]!.day <= history[i - 1]!.day) hv.fail('營業日必須遞增');
  const last = history[history.length - 1];
  if (last && last.day > lastDay) hv.fail('晚於最後更新的營業日');
  if (last && last.day === lastDay && (Math.abs(last.after - value) > EPS || last.maxLevel !== maxLevel)) hv.fail('最後一日與目前聲望不一致');
  return { value, maxLevel, lastDay, history };
}

function validateDemand(v: V, raw: unknown, admissions: number, rejected: number): DemandReport {
  const o = v.obj(raw);
  const cnt = (k: string) => v.at(k).num(o[k], { int: true, min: 0 });
  const d: DemandReport = {
    attraction: v.at('attraction').num(o.attraction, { min: 0.01, max: 10 }),
    interval: v.at('interval').num(o.interval, { min: 0 }),
    potential: cnt('potential'),
    admitted: cnt('admitted'),
    rejected: cnt('rejected'),
    capacity: cnt('capacity'),
    unreachable: cnt('unreachable'),
    maxGuests: cnt('maxGuests'),
  };
  if (d.admitted !== admissions || d.rejected !== rejected) v.fail('與入園／拒絕人數不一致');
  if (d.potential !== d.admitted + d.rejected + d.capacity + d.unreachable) v.at('potential').fail('與各項加總不一致');
  return d;
}

function validateFinance(v: V, raw: unknown, ops: OpsSave): FinanceSave {
  const o = v.obj(raw);
  const nextId = v.at('nextId').num(o.nextId, { int: true, min: 1 });
  const lifetime = totals(v.at('lifetime'), o.lifetime);
  const lifetimeCount = totals(v.at('lifetimeCount'), o.lifetimeCount, true);
  const today = totals(v.at('today'), o.today);
  const todayCount = totals(v.at('todayCount'), o.todayCount, true);
  let count = 0;
  for (const k of FINANCE_KINDS) {
    count += lifetimeCount[k];
    if (today[k] > lifetime[k] + EPS || todayCount[k] > lifetimeCount[k]) v.at('today').fail(`${k} 超過累計`);
    if ((lifetime[k] > 0) !== (lifetimeCount[k] > 0) || (today[k] > 0) !== (todayCount[k] > 0)) v.fail(`${k} 金額與筆數不一致`);
  }
  if (count !== nextId - 1) v.at('nextId').fail('與交易筆數不一致');
  const ledgerDay = ops.phase === 'settlement' ? ops.day + 1 : ops.day;
  const rv = v.at('recent');
  const recentRaw = rv.arr(o.recent, 400);
  if (recentRaw.length > count) rv.fail('多於交易總數');
  const seen = { sum: {} as Record<string, number>, n: {} as Record<string, number> };
  let prevId = 0;
  let prevDay = 0;
  const recent: FinanceRecord[] = recentRaw.map((r, i) => {
    const e = rv.at(i);
    const x = e.obj(r);
    const id = e.at('id').num(x.id, { int: true, min: 1, max: nextId - 1 });
    if (id <= prevId) e.at('id').fail('交易編號必須遞增且不重複');
    prevId = id;
    const day = e.at('day').num(x.day, { int: true, min: 1, max: ledgerDay });
    if (day < prevDay) e.at('day').fail('營業日不可倒退');
    prevDay = day;
    const kind = e.at('kind').oneOf(x.kind, FINANCE_KINDS) as FinanceKind;
    const amount = e.at('amount').num(x.amount);
    if (amount === 0 || amount > 0 !== isIncomeKind(kind)) e.at('amount').fail('正負號與交易類型不一致');
    const rec: FinanceRecord = {
      id,
      day,
      minute: e.at('minute').num(x.minute, { min: 0, max: 24 * 60 }),
      kind,
      amount,
      ...(x.guestId !== undefined ? { guestId: e.at('guestId').num(x.guestId, { int: true, min: 1 }) } : {}),
      ...(x.facilityId !== undefined ? { facilityId: e.at('facilityId').num(x.facilityId, { int: true, min: 1 }) } : {}),
    };
    if (day === ledgerDay) {
      seen.sum[kind] = (seen.sum[kind] ?? 0) + Math.abs(amount);
      seen.n[kind] = (seen.n[kind] ?? 0) + 1;
    }
    return rec;
  });
  if (recent.length && prevId !== nextId - 1) rv.fail('最新交易編號與下一個編號不一致');
  // 最近紀錄中屬於目前記帳日的部分不可超過當日累計（紀錄超過上限被淘汰時，累計仍完整保存）
  for (const k of FINANCE_KINDS) {
    if ((seen.sum[k] ?? 0) > today[k] + EPS || (seen.n[k] ?? 0) > todayCount[k]) v.at('today').fail(`${k} 少於最近紀錄`);
  }
  return { nextId, lifetime, lifetimeCount, today, todayCount, recent };
}

const REPORT_NUMS = [
  'admissions',
  'rejected',
  'ridesCompleted',
  'ticketRevenue',
  'rideRevenue',
  'rideCosts',
  'maintenance',
  'buildSpend',
  'refunds',
  'operatingRevenue',
  'operatingCost',
  'operatingProfit',
  'netChange',
  'startMoney',
  'endMoney',
  'evacuated',
  'foodRevenue',
  'foodCost',
  'foodNet',
  'guestsLeft',
  'earlyLeaves',
  'abnormalLeaves',
] as const;

function validateReport(v: V, raw: unknown): DayReport {
  const o = v.obj(raw);
  const nums = {} as Record<(typeof REPORT_NUMS)[number], number>;
  for (const k of REPORT_NUMS) nums[k] = v.at(k).num(o[k]);
  const rr = v.at('rejectReasons');
  const rro = rr.obj(o.rejectReasons);
  const rejectReasons = {
    'no-ride': rr.at('no-ride').num(rro['no-ride'], { int: true, min: 0 }),
    'no-money': rr.at('no-money').num(rro['no-money'], { int: true, min: 0 }),
    'ticket-price': rr.at('ticket-price').num(rro['ticket-price'], { int: true, min: 0 }),
    'ride-price': rr.at('ride-price').num(rro['ride-price'], { int: true, min: 0 }),
    intensity: rr.at('intensity').num(rro.intensity, { int: true, min: 0 }),
  };
  const rv = v.at('rides');
  const rides = rv.arr(o.rides, 1024).map((r, i) => {
    const e = rv.at(i);
    const x = e.obj(r);
    return {
      id: e.at('id').num(x.id, { int: true, min: 1 }),
      defId: e.at('defId').str(x.defId, 40),
      name: e.at('name').str(x.name, 40),
      riders: e.at('riders').num(x.riders, { int: true, min: 0 }),
      runs: e.at('runs').num(x.runs, { int: true, min: 0 }),
      revenue: e.at('revenue').num(x.revenue),
      cost: e.at('cost').num(x.cost),
      net: e.at('net').num(x.net),
      load: e.at('load').numOrNull(x.load),
      breakdowns: e.at('breakdowns').num(x.breakdowns, { int: true, min: 0 }),
      maints: e.at('maints').num(x.maints, { int: true, min: 0 }),
      repairs: e.at('repairs').num(x.repairs, { int: true, min: 0 }),
      upkeep: e.at('upkeep').num(x.upkeep, { min: 0 }),
      downtime: e.at('downtime').num(x.downtime, { min: 0 }),
      queue: x.queue === null ? null : validateRideQueue(e.at('queue'), x.queue, x.riders as number),
    };
  });
  const sv = v.at('services');
  const services = sv.arr(o.services, 1024).map((r, i) => {
    const e = sv.at(i);
    const x = e.obj(r);
    return {
      id: e.at('id').num(x.id, { int: true, min: 1 }),
      defId: e.at('defId').str(x.defId, 40),
      name: e.at('name').str(x.name, 40),
      kind: e.at('kind').oneOf(x.kind, ['food', 'restroom', 'bench'] as const),
      uses: e.at('uses').num(x.uses, { int: true, min: 0 }),
      revenue: e.at('revenue').num(x.revenue),
      cost: e.at('cost').num(x.cost),
      net: e.at('net').num(x.net),
    };
  });
  const cv = v.at('complaints');
  const complaints = cv.arr(o.complaints, 16).map((r, i) => {
    const e = cv.at(i);
    const x = e.obj(r);
    return {
      reason: e.at('reason').str(x.reason, 32) as DayReport['complaints'][number]['reason'],
      label: e.at('label').str(x.label, 40),
      points: e.at('points').num(x.points, { min: 0 }),
      guests: e.at('guests').num(x.guests, { int: true, min: 0 }),
    };
  });
  const ra = v.at('rating');
  const rao = ra.obj(o.rating);
  const rating = {
    score: ra.at('score').numOrNull(rao.score),
    stars: ra.at('stars').numOrNull(rao.stars),
    samples: ra.at('samples').num(rao.samples, { int: true, min: 0 }),
  };
  const t = totals(v.at('totals'), o.totals);
  // v5：投資支出（建造＋設施升級＋外觀購買）
  const upgradeSpend = v.at('upgradeSpend').num(o.upgradeSpend, { min: 0 });
  const skinSpend = v.at('skinSpend').num(o.skinSpend, { min: 0 });
  const landSpend = v.at('landSpend').num(o.landSpend, { min: 0 });
  const landTotal = v.at('landTotal').num(o.landTotal, { min: 0 });
  const investment = v.at('investment').num(o.investment, { min: 0 });
  if (Math.abs(upgradeSpend - t['ride-upgrade']) > EPS) v.at('upgradeSpend').fail('與設施升級支出不一致');
  if (Math.abs(skinSpend - t['ride-skin']) > EPS) v.at('skinSpend').fail('與外觀購買支出不一致');
  if (Math.abs(landSpend - t.land) > EPS) v.at('landSpend').fail('與土地購買支出不一致');
  if (landTotal + EPS < landSpend) v.at('landTotal').fail('累計土地支出小於當日土地支出');
  if (Math.abs(investment - t.build - t['ride-upgrade'] - t['ride-skin'] - t.land) > EPS) v.at('investment').fail('與投資支出總額不一致');
  const wages = v.at('wages').num(o.wages, { min: 0 });
  if (Math.abs(wages - t['staff-wage'] - t['mechanic-wage']) > EPS) v.at('wages').fail('與員工薪資總額不一致');
  const mechanicWages = v.at('mechanicWages').num(o.mechanicWages, { min: 0 });
  if (Math.abs(mechanicWages - t['mechanic-wage']) > EPS) v.at('mechanicWages').fail('與維修技師薪資不一致');
  const uv = v.at('upkeep');
  const uo = uv.obj(o.upkeep);
  const ucnt = (k: string) => uv.at(k).num(uo[k], { int: true, min: 0 });
  const upkeep = {
    breakdowns: ucnt('breakdowns'),
    maints: ucnt('maints'),
    maintCost: uv.at('maintCost').num(uo.maintCost, { min: 0 }),
    repairs: ucnt('repairs'),
    repairCost: uv.at('repairCost').num(uo.repairCost, { min: 0 }),
    downtime: uv.at('downtime').num(uo.downtime, { min: 0 }),
    brokenAtClose: ucnt('brokenAtClose'),
  };
  if (Math.abs(upkeep.maintCost - t['ride-maint']) > EPS || Math.abs(upkeep.repairCost - t['ride-repair']) > EPS) uv.fail('與保養／維修費用總額不一致');
  const cv2 = v.at('cleaning');
  const co = cv2.obj(o.cleaning);
  const cnt = (k: string) => cv2.at(k).num(co[k], { int: true, min: 0 });
  const cleaning = {
    litterGenerated: cnt('litterGenerated'),
    litterBinned: cnt('litterBinned'),
    litterDropped: cnt('litterDropped'),
    litterCleaned: cnt('litterCleaned'),
    binsEmptied: cnt('binsEmptied'),
    restroomsCleaned: cnt('restroomsCleaned'),
    litterAtClose: cnt('litterAtClose'),
    fullBinsAtClose: cnt('fullBinsAtClose'),
    cleanlinessAvg: co.cleanlinessAvg === null ? null : cv2.at('cleanlinessAvg').num(co.cleanlinessAvg, { min: 0, max: 100 }),
    cleanlinessEnd: cv2.at('cleanlinessEnd').num(co.cleanlinessEnd, { min: 0, max: 100 }),
  };
  const day = v.at('day').num(o.day, { int: true, min: 1 });
  const reputation = o.reputation === null ? null : validateRepDay(v.at('reputation'), o.reputation);
  if (reputation && reputation.day !== day) v.at('reputation.day').fail('與報表營業日不一致');
  return {
    day,
    ...nums,
    rejectReasons,
    rides,
    services,
    complaints,
    rating,
    totals: t,
    upgradeSpend,
    skinSpend,
    landSpend,
    landTotal,
    investment,
    wages,
    staffCount: v.at('staffCount').num(o.staffCount, { int: true, min: 0, max: STAFF_RULES.maxStaff }),
    cleaning,
    mechanicWages,
    mechanicCount: v.at('mechanicCount').num(o.mechanicCount, { int: true, min: 0, max: STAFF_RULES.maxStaff }),
    upkeep,
    reputation,
    demand: o.demand === null ? null : validateDemand(v.at('demand'), o.demand, nums.admissions, nums.rejected),
    profiles: o.profiles === null ? null : validateProfiles(v.at('profiles'), o.profiles, nums, rejectReasons.intensity),
    groups: o.groups === null ? null : validateGroups(v.at('groups'), o.groups, nums),
    stay: o.stay === null ? null : validateStay(v.at('stay'), o.stay, nums.guestsLeft),
  };
}

/** M11：設施發車與排隊統計（平均 ≤ 最長；沒有登乘者時平均為 null） */
function validateRideQueue(v: V, raw: unknown, riders: number) {
  const o = v.obj(raw);
  const q = {
    seats: v.at('seats').num(o.seats, { int: true, min: 0 }),
    waitAvg: v.at('waitAvg').numOrNull(o.waitAvg),
    waitMax: v.at('waitMax').num(o.waitMax, { min: 0 }),
    abandons: v.at('abandons').num(o.abandons, { int: true, min: 0 }),
  };
  if (q.waitAvg !== null && (q.waitAvg < 0 || q.waitAvg > q.waitMax + 1e-6)) v.at('waitAvg').fail('平均排隊時間必須介於 0 與最長排隊時間之間');
  if (q.waitAvg === null && riders > 0) v.at('waitAvg').fail('有搭乘者時必須有平均排隊時間');
  return q;
}

/** M11：停留時間（人數＝正常離園人數；沒有離園者時平均為 null） */
function validateStay(v: V, raw: unknown, guestsLeft: number) {
  const o = v.obj(raw);
  const n = v.at('n').num(o.n, { int: true, min: 0 });
  const avg = v.at('avg').numOrNull(o.avg);
  if (n !== guestsLeft) v.at('n').fail('與離園人數不一致');
  if ((avg === null) !== (n === 0) || (avg !== null && avg < 0)) v.at('avg').fail('停留時間不正確');
  return { n, avg };
}

/** M09-C：每日群組統計（各類型合計須與報表的入園、搭乘、各項收入、離園、提早離園一致） */
function validateGroups(
  v: V,
  raw: unknown,
  nums: { admissions: number; ridesCompleted: number; earlyLeaves: number; guestsLeft: number; ticketRevenue: number; rideRevenue: number; foodRevenue: number },
): GroupReport {
  const o = v.obj(raw);
  const tv = v.at('byType');
  const to = tv.obj(o.byType);
  const byType = {} as Record<GroupType, GroupTypeStats>;
  for (const k of GROUP_TYPES) {
    const kv = tv.at(k);
    const ko = kv.obj(to[k]);
    const int = (f: string) => kv.at(f).num(ko[f], { int: true, min: 0 });
    const money = (f: string) => kv.at(f).num(ko[f], { min: 0 });
    const st: GroupTypeStats = {
      groups: int('groups'),
      guests: int('guests'),
      left: int('left'),
      satisfactionSum: money('satisfactionSum'),
      ticket: money('ticket'),
      ride: money('ride'),
      food: money('food'),
      rides: int('rides'),
    };
    if (st.groups > st.guests) kv.at('groups').fail('組數超過人數');
    if (st.satisfactionSum > st.left * 100 + EPS) kv.at('satisfactionSum').fail('超過離園人數 × 100');
    byType[k] = st;
  }
  if (byType.solo.groups !== byType.solo.guests) tv.at('solo').fail('單人組數須等於人數');
  const counts = <K extends string>(key: string, keys: readonly K[]): Record<K, number> => {
    const cv = v.at(key);
    const co = cv.obj(o[key]);
    const out = {} as Record<K, number>;
    for (const k of keys) out[k] = cv.at(k).num(co[k], { int: true, min: 0 });
    return out;
  };
  const g: GroupReport = {
    byType,
    ages: counts<AgeClass>('ages', AGE_CLASSES),
    rejectedGroups: v.at('rejectedGroups').num(o.rejectedGroups, { int: true, min: 0 }),
    turnedAwayGroups: v.at('turnedAwayGroups').num(o.turnedAwayGroups, { int: true, min: 0 }),
    earlyLeave: counts<'mood' | 'nausea'>('earlyLeave', ['mood', 'nausea']),
    groupLeaves: counts<GroupLeaveReason>('groupLeaves', ['goal', 'mood', 'nausea', 'closing']),
    waitAvg: o.waitAvg === null ? null : v.at('waitAvg').num(o.waitAvg, { min: 0 }),
  };
  const sum = (f: keyof GroupTypeStats) => GROUP_TYPES.reduce((a, k) => a + byType[k][f], 0);
  if (sum('guests') !== nums.admissions) tv.fail('類型人數合計與入園人數不一致');
  if (sum('rides') !== nums.ridesCompleted) tv.fail('類型搭乘合計與完成搭乘次數不一致');
  if (sum('left') !== nums.guestsLeft) tv.fail('類型離園合計與離園人數不一致');
  if (Math.abs(sum('ticket') - nums.ticketRevenue) > EPS) tv.fail('類型門票合計與門票收入不一致');
  if (Math.abs(sum('ride') - nums.rideRevenue) > EPS) tv.fail('類型設施票價合計與設施收入不一致');
  if (Math.abs(sum('food') - nums.foodRevenue) > EPS) tv.fail('類型餐飲合計與餐飲收入不一致');
  if (AGE_CLASSES.reduce((a, k) => a + g.ages[k], 0) !== nums.admissions) v.at('ages').fail('年齡層合計與入園人數不一致');
  if (g.earlyLeave.mood + g.earlyLeave.nausea !== nums.earlyLeaves) v.at('earlyLeave').fail('與提早離園人數不一致');
  return g;
}

/** M09-B：每日遊客類型與暈眩統計（合計須與報表的入園、搭乘、拒絕、提早離園一致） */
function validateProfiles(
  v: V,
  raw: unknown,
  nums: { admissions: number; ridesCompleted: number; earlyLeaves: number },
  rejectedIntensity: number,
): ProfileReport {
  const o = v.obj(raw);
  const byProfile = (key: 'admitted' | 'rides'): Record<ProfileKey, number> => {
    const bv = v.at(key);
    const bo = bv.obj(o[key]);
    const out = {} as Record<ProfileKey, number>;
    for (const k of PROFILE_KEYS) out[k] = bv.at(k).num(bo[k], { int: true, min: 0 });
    return out;
  };
  const cnt = (k: string) => v.at(k).num(o[k], { int: true, min: 0 });
  const p: ProfileReport = {
    admitted: byProfile('admitted'),
    rides: byProfile('rides'),
    rejectedIntensity: cnt('rejectedIntensity'),
    nauseaRest: cnt('nauseaRest'),
    nauseaLeave: cnt('nauseaLeave'),
    highNausea: cnt('highNausea'),
    peakNauseaAvg: o.peakNauseaAvg === null ? null : v.at('peakNauseaAvg').num(o.peakNauseaAvg, { min: 0, max: 100 }),
  };
  const sum = (r: Record<ProfileKey, number>) => PROFILE_KEYS.reduce((a, k) => a + r[k], 0);
  if (sum(p.admitted) !== nums.admissions) v.at('admitted').fail('與入園人數不一致');
  if (sum(p.rides) !== nums.ridesCompleted) v.at('rides').fail('與完成搭乘次數不一致');
  if (p.rejectedIntensity !== rejectedIntensity) v.at('rejectedIntensity').fail('與拒絕原因不一致');
  if (p.nauseaLeave > nums.earlyLeaves) v.at('nauseaLeave').fail('超過提早離園人數');
  return p;
}

/** 新遊戲的初始資料（$50,000、空地、Day 1 準備中） */
export function newPark(env: SaveEnv, seed: number): ParkSave {
  const zero = () => Object.fromEntries(FINANCE_KINDS.map((k) => [k, 0])) as KindTotals;
  return {
    land: legacyLand(env.landRules),
    startingMoney: STARTING_MONEY,
    money: STARTING_MONEY,
    nextFacilityId: 1,
    placements: [],
    rides: [],
    services: [],
    bins: [],
    litter: { nextId: 1, items: [] },
    staff: { nextId: 1, members: [] },
    finance: { nextId: 1, lifetime: zero(), lifetimeCount: zero(), today: zero(), todayCount: zero(), recent: [] },
    ops: { day: 1, phase: 'preparing', minute: ECONOMY.openMinute, speed: 1, settledDay: 0, wagesPaidDay: 0, startMoney: STARTING_MONEY, ticketPrice: ECONOMY.ticketPrice, reports: [], reputation: { value: REPUTATION_RULES.initial, maxLevel: 1, lastDay: 0, history: [] }, capacity: CAPACITY_RULES.newGame, capacityLegacy: false },
    guests: { rngState: seed >>> 0, nextGuestId: 1, simTime: 0 },
  };
}

export { GAME_VERSION };
