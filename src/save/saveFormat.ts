import { FACILITIES, type FacilityDef } from '../build/catalog';
import { ParkBuildings, type Wallet } from '../build/ParkBuildings';
import type { Rotation } from '../build/footprint';
import { ECONOMY, type Speed } from '../economy/economyConfig';
import { FINANCE_KINDS, isIncomeKind, type FinanceKind, type FinanceRecord, type KindTotals } from '../economy/Finance';
import type { DayReport, SafePhase } from '../economy/ParkOps';
import type { GridMap } from '../map/GridMap';
import type { EntranceArea } from '../map/parkLayout';
import { isRideDef } from '../rides/rideConfig';
import { isServiceDef, SERVICE_SPECS } from '../services/serviceConfig';
import { STARTING_MONEY } from '../state/GameState';
import { GAME_VERSION } from '../version';

/**
 * 存檔格式（純資料 JSON，不含任何 Three.js 物件、DOM、快取或監聽器）。
 *  - 只在安全時點（準備中、結算）保存：沒有遊客、隊伍與運轉中的設施。
 *  - 讀檔前完整驗證；驗證失敗時不變更遊戲狀態。
 *  - `version` 為存檔格式版本；舊版本經由 MIGRATIONS 逐版升級，較新的版本拒絕讀取。
 */
export const SAVE_FORMAT = 'tiny-park-tycoon-save';
export const SAVE_VERSION = 1;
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
}

export interface ServiceSave {
  readonly id: number;
  readonly open: boolean;
  readonly price: number;
  /** 累計使用次數、收入、商品成本 */
  readonly uses: number;
  readonly revenue: number;
  readonly cost: number;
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
  readonly startMoney: number;
  readonly ticketPrice: number;
  readonly reports: DayReport[];
}

export interface ParkSave {
  readonly land: { readonly width: number; readonly depth: number };
  readonly startingMoney: number;
  readonly money: number;
  readonly nextFacilityId: number;
  readonly placements: PlacementSave[];
  readonly rides: RideSave[];
  readonly services: ServiceSave[];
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
export const MIGRATIONS: Readonly<Record<number, Migration>> = {};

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
  const land = lv.obj(p.land);
  const width = lv.at('width').num(land.width, { int: true });
  const depth = lv.at('depth').num(land.depth, { int: true });
  if (width !== env.map.width || depth !== env.map.depth) lv.fail(`土地大小 ${width}×${depth} 與遊戲（${env.map.width}×${env.map.depth}）不符`);
  const startingMoney = v.at('startingMoney').num(p.startingMoney);
  const money = v.at('money').num(p.money);
  const nextFacilityId = v.at('nextFacilityId').num(p.nextFacilityId, { int: true, min: 1 });

  // 建築與道路：以與建造相同的規則在獨立的暫存資料上驗證（範圍、入口、重疊、入口通道、編號唯一）
  const pv = v.at('placements');
  const placements: PlacementSave[] = pv.arr(p.placements, env.map.width * env.map.depth).map((r, i) => {
    const e = pv.at(i);
    const o = e.obj(r);
    const type = e.at('type').str(o.type, 40);
    if (!defOf(type)) e.at('type').fail(`未知的設施類型「${type}」`);
    return {
      id: e.at('id').num(o.id, { int: true, min: 1 }),
      type,
      x: e.at('x').num(o.x, { int: true, min: 0, max: env.map.width - 1 }),
      z: e.at('z').num(o.z, { int: true, min: 0, max: env.map.depth - 1 }),
      rot: e.at('rot').num(o.rot, { int: true, min: 0, max: 3 }) as Rotation,
      paid: e.at('paid').num(o.paid, { min: 0, max: 1e9 }),
    };
  });
  const scratch = new ParkBuildings(env.map, env.entrance, NULL_WALLET);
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
    };
  });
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

  return { land: { width, depth }, startingMoney, money, nextFacilityId, placements, rides, services, finance, ops, guests };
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
  const startMoney = v.at('startMoney').num(o.startMoney);
  const ticketPrice = v.at('ticketPrice').num(o.ticketPrice, priceOpts);
  const rv = v.at('reports');
  const reports = rv.arr(o.reports, ECONOMY.historyDays).map((r, i) => validateReport(rv.at(i), r));
  for (let i = 1; i < reports.length; i++) if (reports[i]!.day !== reports[i - 1]!.day + 1) rv.fail('營業日不連續');
  const last = reports[reports.length - 1];
  if (settledDay > 0 && last?.day !== settledDay) rv.fail('最後一份報表與已結算營業日不一致');
  if (settledDay === 0 && reports.length) rv.fail('尚未結算卻有報表');
  if (settledDay > 0 && reports.length < Math.min(settledDay, ECONOMY.historyDays)) rv.fail('報表數量不足');
  return { day, phase, minute, speed, settledDay, startMoney, ticketPrice, reports };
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
  return {
    day: v.at('day').num(o.day, { int: true, min: 1 }),
    ...nums,
    rejectReasons,
    rides,
    services,
    complaints,
    rating,
    totals: totals(v.at('totals'), o.totals),
  };
}

/** 新遊戲的初始資料（$50,000、空地、Day 1 準備中） */
export function newPark(env: SaveEnv, seed: number): ParkSave {
  const zero = () => Object.fromEntries(FINANCE_KINDS.map((k) => [k, 0])) as KindTotals;
  return {
    land: { width: env.map.width, depth: env.map.depth },
    startingMoney: STARTING_MONEY,
    money: STARTING_MONEY,
    nextFacilityId: 1,
    placements: [],
    rides: [],
    services: [],
    finance: { nextId: 1, lifetime: zero(), lifetimeCount: zero(), today: zero(), todayCount: zero(), recent: [] },
    ops: { day: 1, phase: 'preparing', minute: ECONOMY.openMinute, speed: 1, settledDay: 0, startMoney: STARTING_MONEY, ticketPrice: ECONOMY.ticketPrice, reports: [] },
    guests: { rngState: seed >>> 0, nextGuestId: 1, simTime: 0 },
  };
}

export { GAME_VERSION };
