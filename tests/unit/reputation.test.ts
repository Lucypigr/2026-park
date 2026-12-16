import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createInitialPark } from '../../src/map/parkLayout.ts';
import { GameState } from '../../src/state/GameState.ts';
import { getFacility } from '../../src/build/catalog.ts';
import type { Rotation } from '../../src/build/footprint.ts';
import { ParkBuildings, type Placement } from '../../src/build/ParkBuildings.ts';
import { RoadNetwork } from '../../src/build/RoadNetwork.ts';
import { GuestManager, type GuestEvent } from '../../src/guests/GuestManager.ts';
import { DEFAULT_GUEST_CONFIG, type GuestConfig } from '../../src/guests/guestConfig.ts';
import { Finance, FINANCE_KINDS, isIncomeKind } from '../../src/economy/Finance.ts';
import { GameClock, ParkOps, type DayReport } from '../../src/economy/ParkOps.ts';
import { attractionOf, levelFor, nextReputation, PARK_LEVELS, Reputation, REPUTATION_RULES, sampleWeight } from '../../src/economy/reputation.ts';
import { applyPark, capturePark } from '../../src/save/parkSave.ts';
import { migrate, parseSave, SAVE_FORMAT, SAVE_VERSION, SaveError, type ParkSave, type SaveFile } from '../../src/save/saveFormat.ts';

/** M11：存檔 v10 起建築多了 link（舊存檔遷移後一律 null）；其餘欄位必須與舊存檔完全相同 */
function noLink<T extends { link?: unknown }>(list: readonly T[]): Omit<T, 'link'>[] {
  return list.map(({ link, ...rest }) => {
    assert.equal(link, null);
    return rest;
  });
}


/**
 * M08-A：園區聲望、園區等級與遊客吸引力（固定種子、固定步長）。
 * 測試園區與 maintenance.test 相同：
 *  道路：(15,29)→(15,18)、(8,18)→(24,18)、(15,22)→(22,22)
 *  旋轉木馬 (16,14)、摩天輪 (8,15)、海盜船 (20,15)；員工休息室 (22,20)
 */
const STEP = DEFAULT_GUEST_CONFIG.fixedStep;
type XZ = { x: number; z: number };

interface Opts {
  seed?: number;
  /** 餐飲店（漢堡、飲料） */
  shops?: boolean;
  /** 垃圾桶、廁所、長椅 */
  amenities?: boolean;
  janitors?: number;
  mechanics?: number;
  config?: Partial<GuestConfig>;
}

function world(o: Opts = {}) {
  const layout = createInitialPark();
  const state = new GameState();
  const clock = new GameClock();
  const finance = new Finance(state, clock);
  const buildings = new ParkBuildings(layout.map, layout.entrance, finance);
  const network = new RoadNetwork(layout.map, layout.entrance, buildings);
  const guests = new GuestManager(buildings, network, layout.entrance, { ...DEFAULT_GUEST_CONFIG, ...o.config }, o.seed ?? 11);
  buildings.subscribe(() => {
    network.recompute();
    guests.worldChanged();
  });
  const ops = new ParkOps(clock, state, finance, guests);
  const events: GuestEvent[] = [];
  guests.subscribe((e) => events.push(e));
  const path = getFacility('stone-path');
  const road = (a: XZ, b: XZ) => assert.ok(buildings.buildPath(path, a, b).ok);
  const put = (id: string, x: number, z: number, rot: Rotation = 0): Placement => {
    const r = buildings.place(getFacility(id), x, z, rot);
    assert.ok(r.ok, `place ${id} at ${x},${z}: ${r.ok ? '' : r.reason}`);
    return r.ok ? r.placement : (null as never);
  };
  road({ x: 15, z: 29 }, { x: 15, z: 18 });
  road({ x: 8, z: 18 }, { x: 24, z: 18 });
  road({ x: 15, z: 22 }, { x: 22, z: 22 });
  const ids: Record<string, number> = {};
  ids.carousel = put('carousel', 16, 14).id;
  ids.ferris = put('ferris-wheel', 8, 15).id;
  ids.pirate = put('pirate-ship', 20, 15).id;
  ids.room = put('staff-room', 22, 20, 0).id;
  const addShops = () => {
    ids.burger = put('burger-shop', 12, 19, 2).id;
    ids.drink = put('drink-shop', 17, 19, 2).id;
  };
  const addAmenities = () => {
    ids.restroom = put('restroom', 20, 20, 0).id;
    put('bench', 9, 19, 2);
    put('bench', 17, 23, 2);
    put('trash-bin', 14, 19, 2);
    put('trash-bin', 22, 19, 2);
    put('trash-bin', 16, 21, 0);
  };
  if (o.shops) addShops();
  if (o.amenities) addAmenities();
  for (let i = 0; i < (o.janitors ?? 0); i++) assert.ok(guests.staff.hire('janitor').ok);
  for (let i = 0; i < (o.mechanics ?? 0); i++) assert.ok(guests.staff.hire('mechanic').ok);
  const env = { map: layout.map, entrance: layout.entrance };
  return { layout, env, state, clock, finance, buildings, network, guests, ops, events, put, ids, addShops, addAmenities };
}
type World = ReturnType<typeof world>;

function fullDay(w: World): DayReport {
  assert.ok(w.ops.open());
  w.ops.simulateUntil('settlement', 4000);
  assert.equal(w.ops.phase, 'settlement');
  return w.ops.lastReport!;
}

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const fileOf = (park: ParkSave): SaveFile => ({ format: SAVE_FORMAT, version: SAVE_VERSION, gameVersion: '0.2.0', savedAt: '2026-12-11T00:00:00.000Z', revision: 1, saveId: 'test', park });
const close = (a: number, b: number, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} ≈ ${b}`);

function reconciles(w: World) {
  let net = 0;
  for (const k of FINANCE_KINDS) net += isIncomeKind(k) ? w.finance.totalOf(k) : -w.finance.totalOf(k);
  assert.ok(Math.abs(50000 + net - w.state.money) < 1e-6, 'money reconciles with ledger');
}

// ———————————————————— 公式與等級 ————————————————————

test('聲望公式：初始 50、範圍 0–100；新聲望＝舊＋(評價−舊)×0.25×min(樣本/10,1)；無有效樣本時不變', () => {
  assert.equal(REPUTATION_RULES.initial, 50);
  assert.equal(new Reputation().value, 50);
  close(nextReputation(50, 80, 20).value, 57.5);
  close(nextReputation(50, 80, 10).value, 57.5);
  close(nextReputation(50, 80, 5).value, 53.75);
  close(nextReputation(50, 20, 10).value, 42.5);
  close(nextReputation(60, 60, 30).value, 60);
  assert.deepEqual(nextReputation(50, null, 0), { value: 50, weight: 0 });
  assert.deepEqual(nextReputation(50, 90, 0), { value: 50, weight: 0 });
  close(sampleWeight(3), 0.3);
  assert.equal(sampleWeight(25), 1);
  // 範圍
  close(nextReputation(99, 100, 10).value, 99.25);
  assert.ok(nextReputation(0.5, 0, 10).value >= 0);
  assert.ok(nextReputation(100, 100, 10).value <= 100);
});

test('園區等級：Lv.1 0、Lv.2 60、Lv.3 75、Lv.4 85、Lv.5 95；吸引力倍率＝0.5＋聲望/100', () => {
  assert.deepEqual(
    PARK_LEVELS.map((l) => [l.level, l.name, l.threshold]),
    [
      [1, '新興遊樂園', 0],
      [2, '地方遊樂園', 60],
      [3, '知名遊樂園', 75],
      [4, '區域級主題樂園', 85],
      [5, '頂級主題樂園', 95],
    ],
  );
  assert.equal(levelFor(0), 1);
  assert.equal(levelFor(59.99), 1);
  assert.equal(levelFor(60), 2);
  assert.equal(levelFor(74.9), 2);
  assert.equal(levelFor(75), 3);
  assert.equal(levelFor(85), 4);
  assert.equal(levelFor(95), 5);
  assert.equal(levelFor(100), 5);
  close(attractionOf(0), 0.5);
  close(attractionOf(50), 1);
  close(attractionOf(100), 1.5);
});

test('Reputation：每個營業日只更新一次；等級解鎖記錄歷史最高、聲望下降不收回；下一級進度；歷史上限', () => {
  const r = new Reputation();
  let p = r.progress();
  assert.equal(p.level, 1);
  assert.equal(p.next?.level, 2);
  close(p.progress, 50 / 60);
  close(p.remaining, 10);
  // 高評價逐日上升
  const unlocked: number[] = [];
  let day = 0;
  while (r.value < 76) {
    const rec = r.settle(++day, { score: 100, samples: 20 })!;
    unlocked.push(...rec.unlocked);
    assert.ok(day < 50);
  }
  assert.deepEqual(unlocked, [2, 3]);
  assert.equal(r.maxLevel, 3);
  // 重複結算同一日：不變
  const v = r.value;
  assert.equal(r.settle(day, { score: 0, samples: 50 }), null);
  assert.equal(r.settle(day - 1, { score: 0, samples: 50 }), null);
  assert.equal(r.value, v);
  // 低評價：聲望下降，已解鎖等級保留
  for (let i = 0; i < 10; i++) r.settle(++day, { score: 20, samples: 20 });
  assert.ok(r.value < 40);
  assert.equal(levelFor(r.value), 1);
  assert.equal(r.maxLevel, 3);
  p = r.progress();
  assert.equal(p.level, 3);
  assert.equal(p.currentLevel, 1);
  assert.equal(p.next?.level, 4);
  assert.equal(p.progress, 0);
  // 無樣本：不變（仍記錄當日，以防重複）
  const before = r.value;
  const rec = r.settle(++day, { score: null, samples: 0 })!;
  assert.equal(rec.delta, 0);
  assert.equal(rec.rating, null);
  assert.equal(r.value, before);
  assert.ok(r.history.length <= REPUTATION_RULES.historyDays);
  // 快照還原
  const s = r.snapshot();
  const r2 = new Reputation();
  r2.restore(s);
  assert.deepEqual(r2.snapshot(), s);
  // 最高等級
  const top = new Reputation();
  top.restore({ value: 96, maxLevel: 5, lastDay: 0, history: [] });
  assert.equal(top.progress().next, null);
  assert.equal(top.progress().progress, 1);
});

// ———————————————————— 生成頻率與上限 ————————————————————

test('生成嘗試頻率符合吸引力倍率：間隔＝基準 2 秒 ÷ 倍率（0.5／1.0／1.5）；不改變入園檢查', () => {
  for (const rate of [0.5, 1, 1.25, 1.5]) {
    const w = world({ config: { maxGuests: 1000 } });
    w.guests.setSpawnRate(rate);
    w.guests.setSpawning(true);
    const T = 600;
    const n = Math.round(T / STEP);
    for (let i = 0; i < n; i++) w.guests.step(STEP);
    const expected = (T * rate) / DEFAULT_GUEST_CONFIG.spawnInterval;
    assert.ok(Math.abs(w.guests.stats.spawnAttempts - expected) <= 1, `rate ${rate}: ${w.guests.stats.spawnAttempts} ≈ ${expected}`);
    close(w.guests.spawnInterval, DEFAULT_GUEST_CONFIG.spawnInterval / rate);
  }
});

test('ParkOps：開園時依聲望確定當日倍率（營業中不變）；潛在客源＝入園＋拒絕＋人數上限＋未連接；同時在園不超過上限', () => {
  const w = world({ shops: true, amenities: true, mechanics: 1, config: { maxGuests: 12 } });
  w.ops.reputation.restore({ value: 90, maxLevel: 4, lastDay: 0, history: [] });
  assert.deepEqual(w.ops.attractionToday, { value: 1.4, fixed: false });
  assert.ok(w.ops.open());
  assert.deepEqual(w.ops.attractionToday, { value: 1.4, fixed: true });
  close(w.guests.spawnInterval, 2 / 1.4);
  let peak = 0;
  while (w.ops.phase !== 'settlement') {
    w.ops.step(STEP);
    peak = Math.max(peak, w.guests.count);
    assert.ok(w.guests.count <= 12, 'never exceeds max guests');
    // 營業中聲望與倍率不變
    if (w.ops.phase === 'open') assert.equal(w.ops.reputation.value, 90);
  }
  assert.equal(peak, 12);
  const r = w.ops.lastReport!;
  const d = r.demand!;
  close(d.attraction, 1.4);
  assert.equal(d.maxGuests, 12);
  assert.equal(d.admitted, r.admissions);
  assert.equal(d.rejected, r.rejected);
  assert.ok(d.capacity > 0, 'capacity blocked some potential guests');
  assert.equal(d.potential, d.admitted + d.rejected + d.capacity + d.unreachable);
  // 潛在客源≈營業秒數 × 倍率 ÷ 基準間隔
  const expected = (w.ops.config.dayRealSeconds * 1.4) / 2;
  assert.ok(Math.abs(d.potential - expected) <= 1, `${d.potential} ≈ ${expected}`);
  assert.equal(w.guests.stats.spawnAttempts, d.potential);
  assert.equal(w.guests.stats.capacityBlocked, d.capacity);
});

test('未連接道路：潛在遊客計入「道路未連接」，不計入拒絕；聲望不直接增加資金', () => {
  const w = world({});
  // 拆除入口道路的一格：入口與設施不連通
  const cut = w.buildings.occupantAt(15, 25);
  assert.ok(cut);
  assert.ok(w.buildings.remove(cut.id).ok);
  w.ops.reputation.restore({ value: 100, maxLevel: 5, lastDay: 0, history: [] });
  const money = w.state.money;
  const r = fullDay(w);
  assert.equal(r.admissions, 0);
  assert.ok(r.demand!.unreachable > 0);
  assert.equal(r.demand!.potential, r.demand!.unreachable + r.rejected);
  assert.equal(r.reputation!.delta, 0, 'no samples → unchanged');
  // 只有維護費（聲望沒有產生任何收入）
  assert.equal(w.state.money, money - w.ops.config.dailyMaintenance);
  assert.equal(r.operatingRevenue, 0);
});

// ———————————————————— 結算、存檔與讀檔 ————————————————————

test('結算只更新一次：重複讀取報表、讀檔（結算畫面）、下一日都不重複；聲望隨存檔保存', () => {
  const w = world({ shops: true, amenities: true, janitors: 1, mechanics: 1 });
  const r1 = fullDay(w);
  const rep1 = r1.reputation!;
  assert.equal(rep1.day, 1);
  assert.equal(rep1.before, 50);
  close(rep1.after, nextReputation(50, r1.rating.score, r1.rating.samples).value);
  close(w.ops.reputation.value, rep1.after);
  for (let i = 0; i < 5; i++) {
    void w.ops.lastReport;
    void w.ops.demandToday;
    void w.ops.attractionToday;
    w.ops.step(STEP);
  }
  close(w.ops.reputation.value, rep1.after);
  // 結算畫面存檔 → 讀檔：不重複結算、不重複更新
  const park = capturePark(w);
  assert.equal(park.ops.reputation.lastDay, 1);
  const b = world({ shops: true, amenities: true });
  applyPark(b, parseSave(JSON.stringify(fileOf(park)), b.env).park);
  assert.deepEqual(capturePark(b), park);
  for (let i = 0; i < 30; i++) b.ops.step(STEP);
  close(b.ops.reputation.value, rep1.after);
  assert.equal(b.ops.history.length, 1);
  // 下一日（準備中）：倍率依新聲望預估
  assert.ok(b.ops.nextDay());
  close(b.ops.reputation.value, rep1.after);
  close(b.ops.attractionToday.value, attractionOf(rep1.after));
  assert.equal(b.ops.attractionToday.fixed, false);
  // 第 2 日只更新一次
  const r2 = fullDay(b);
  assert.equal(r2.reputation!.day, 2);
  close(r2.reputation!.before, rep1.after);
  close(r2.demand!.attraction, attractionOf(rep1.after));
  assert.equal(b.ops.reputation.history.length, 2);
  reconciles(b);
});

test('存檔 v4：聲望、最高等級、歷史與報表聲望／客源完整還原；驗證拒絕不一致資料', () => {
  const w = world({ shops: true, amenities: true, janitors: 1, mechanics: 1 });
  fullDay(w);
  w.ops.nextDay();
  fullDay(w);
  w.ops.nextDay();
  const park = capturePark(w);
  assert.equal(park.ops.reputation.history.length, 2);
  const b = world({ shops: true, amenities: true });
  applyPark(b, parseSave(JSON.stringify(fileOf(park)), b.env).park);
  assert.deepEqual(capturePark(b), park);
  assert.equal(b.ops.reputation.value, w.ops.reputation.value);
  assert.equal(b.ops.reputation.maxLevel, w.ops.reputation.maxLevel);
  const bad = (mut: (p: ParkSave) => void, msg?: RegExp) => {
    const x = clone(park);
    mut(x);
    assert.throws(() => parseSave(JSON.stringify(fileOf(x)), w.env), (e: unknown) => e instanceof SaveError && (!msg || msg.test(e.message)));
  };
  type Rep = { value: number; maxLevel: number; lastDay: number; history: Record<string, unknown>[] };
  const rep = (x: ParkSave) => x.ops.reputation as unknown as Rep;
  bad((x) => (rep(x).value = 101));
  bad((x) => (rep(x).value = -1));
  bad((x) => (rep(x).value = Number.NaN));
  bad((x) => delete (x.ops as unknown as Record<string, unknown>).reputation);
  bad((x) => (rep(x).maxLevel = 6));
  bad((x) => (rep(x).maxLevel = 1.5));
  bad((x) => {
    rep(x).value = 80;
    rep(x).maxLevel = 1;
  }, /等級/);
  bad((x) => (rep(x).lastDay = 1), /已結算營業日/);
  bad((x) => (rep(x).history[1]!.after = 99), /一致/);
  bad((x) => (rep(x).history[0]!.day = 5));
  bad((x) => ((x.ops.reports[0] as unknown as { demand: { potential: number } }).demand.potential += 1), /加總/);
  bad((x) => ((x.ops.reports[0] as unknown as { demand: { admitted: number } }).demand.admitted += 1));
  bad((x) => ((x.ops.reports[0] as unknown as { reputation: { delta: number } }).reputation.delta += 1));
});

test('舊存檔遷移到 v4（v0.1.0、v0.1.0 瀏覽器、M07-A、v0.2.0 真實存檔）：聲望 50、Lv.1、無歷史；原有資料完整保留；下一次結算才開始更新', () => {
  const files: [string, number][] = [
    ['save-v0.1.0-day3.json', 1],
    ['save-v0.1.0-browser-day1.json', 1],
    ['save-m07a-day3.json', 2],
    ['save-v0.2.0-day4.json', 3],
  ];
  for (const [f, ver] of files) {
    const raw = readFileSync(new URL(`../fixtures/${f}`, import.meta.url), 'utf8');
    const old = JSON.parse(raw);
    assert.equal(old.version, ver, f);
    const w = world({});
    const file = parseSave(raw, w.env);
    assert.equal(file.version, SAVE_VERSION);
    const p = file.park;
    // 原有資料完整保留
    assert.equal(p.money, old.park.money, f);
    assert.deepEqual(noLink(p.placements), old.park.placements, f);
    assert.equal(p.ops.day, old.park.ops.day);
    assert.equal(p.ops.settledDay, old.park.ops.settledDay);
    assert.equal(p.ops.ticketPrice, old.park.ops.ticketPrice);
    assert.deepEqual(p.finance.lifetime.ticket, old.park.finance.lifetime.ticket);
    assert.equal(p.ops.reports.length, old.park.ops.reports.length);
    assert.deepEqual(
      p.ops.reports.map((r) => [r.day, r.admissions, r.operatingProfit, r.rating.score]),
      old.park.ops.reports.map((r: DayReport) => [r.day, r.admissions, r.operatingProfit, r.rating.score]),
    );
    if (ver >= 2) {
      assert.deepEqual(p.staff, old.park.staff, f);
      assert.deepEqual(p.bins, old.park.bins, f);
      assert.deepEqual(p.litter, old.park.litter, f);
    }
    if (ver >= 3) {
      assert.deepEqual(
        p.rides.map((r) => [r.id, r.durability, r.broken, r.maintRequested, r.maints, r.repairs, r.upkeep]),
        old.park.rides.map((r: Record<string, unknown>) => [r.id, r.durability, r.broken, r.maintRequested, r.maints, r.repairs, r.upkeep]),
      );
    }
    // 新資料：預設值
    assert.deepEqual(p.ops.reputation, { value: 50, maxLevel: 1, lastDay: old.park.ops.settledDay, history: [] });
    for (const r of p.ops.reports) {
      assert.equal(r.reputation, null);
      assert.equal(r.demand, null);
    }
    // v4 再次遷移不變
    assert.deepEqual(migrate(clone(file)), clone(file));
    // 讀入並繼續營運：聲望只在下一次結算更新一次
    applyPark(w, p);
    assert.equal(w.ops.reputation.value, 50);
    assert.equal(w.ops.reputation.maxLevel, 1);
    if (w.ops.phase === 'settlement') w.ops.nextDay();
    const r = fullDay(w);
    assert.equal(r.day, old.park.ops.day);
    assert.equal(r.reputation!.before, 50);
    assert.equal(w.ops.reputation.history.length, 1);
    assert.ok(Math.abs(r.startMoney + r.netChange - w.state.money) < 1e-6);
    reconciles(w);
  }
});

// ———————————————————— 暫停、倍速、背景分頁 ————————————————————

test('暫停、倍速與背景分頁：暫停時聲望與生成不推進；不同倍速以相同固定步長得到相同結算；長影格只推進上限', () => {
  const run = (speed: number) => {
    const w = world({ shops: true, amenities: true, janitors: 1, mechanics: 1 });
    w.ops.open();
    w.ops.setSpeed(speed);
    let guard = 0;
    while (w.ops.phase !== 'settlement' && guard++ < 100000) w.ops.advance(1 / 30);
    return w;
  };
  const a = run(1);
  const b = run(4);
  assert.deepEqual(a.ops.lastReport!.reputation, b.ops.lastReport!.reputation);
  assert.deepEqual(a.ops.lastReport!.demand, b.ops.lastReport!.demand);
  assert.equal(a.state.money, b.state.money);
  // 暫停
  const w = world({ shops: true, amenities: true });
  w.ops.open();
  w.ops.simulate(30);
  const attempts = w.guests.stats.spawnAttempts;
  const demand = JSON.stringify(w.ops.demandToday);
  w.ops.setSpeed(0);
  for (let i = 0; i < 300; i++) w.ops.advance(0.1);
  assert.equal(w.guests.stats.spawnAttempts, attempts);
  assert.equal(JSON.stringify(w.ops.demandToday), demand);
  assert.equal(w.ops.reputation.value, 50);
  // 背景分頁返回：一次 60 秒的影格只推進 maxFrameSeconds × 速度
  w.ops.setSpeed(4);
  const t0 = w.guests.time;
  w.ops.advance(60);
  assert.ok(w.guests.time - t0 <= w.ops.config.maxFrameSeconds * 4 + 1e-6);
});

// ———————————————————— 10 日營運比較 ————————————————————

interface Row {
  day: number;
  rating: number | null;
  samples: number;
  rep: number;
  delta: number;
  level: number;
  attraction: number;
  potential: number;
  admitted: number;
  rejected: number;
  capacity: number;
  profit: number;
}

const rowOf = (r: DayReport): Row => ({
  day: r.day,
  rating: r.rating.score,
  samples: r.rating.samples,
  rep: r.reputation!.after,
  delta: r.reputation!.delta,
  level: r.reputation!.maxLevel,
  attraction: r.demand!.attraction,
  potential: r.demand!.potential,
  admitted: r.admissions,
  rejected: r.rejected,
  capacity: r.demand!.capacity,
  profit: r.operatingProfit,
});

function runDays(w: World, days: number, before?: (day: number) => void): Row[] {
  const rows: Row[] = [];
  for (let d = 1; d <= days; d++) {
    before?.(d);
    rows.push(rowOf(fullDay(w)));
    reconciles(w);
    w.ops.nextDay();
  }
  return rows;
}

function print(name: string, rows: Row[]) {
  const f = (n: number | null, d = 1) => (n === null ? '—' : n.toFixed(d));
  console.log(`\n${name}`);
  console.log('Day | 評價 (人) | 聲望 | 變動 | Lv | 倍率 | 潛在 | 入園 | 拒絕 | 上限 | 營業利潤');
  for (const r of rows)
    console.log(
      `${String(r.day).padStart(3)} | ${f(r.rating)} (${r.samples}) | ${f(r.rep, 2)} | ${r.delta >= 0 ? '+' : ''}${f(r.delta, 2)} | ${r.level} | ${f(r.attraction, 3)} | ${r.potential} | ${r.admitted} | ${r.rejected} | ${r.capacity} | ${r.profit}`,
    );
}

/** B：管理不佳（漢堡／飲料 $20、門票 $20、沒有垃圾桶／廁所／長椅、沒有員工） */
function poor(w: World) {
  w.addShops();
  w.ops.setTicketPrice(20);
  w.ops.setServicePrice(w.ids.burger!, 20);
  w.ops.setServicePrice(w.ids.drink!, 20);
}

test('10 日營運比較（固定種子 11）：A 管理良好、B 管理不佳、C 從低品質逐步改善、D 良好後惡化', () => {
  const DAYS = 10;
  // A：餐飲、垃圾桶、廁所、長椅、1 名清潔人員＋1 名維修技師，預設價格
  const a = runDays(world({ shops: true, amenities: true, janitors: 1, mechanics: 1 }), DAYS);
  // B：管理不佳
  const wb = world({});
  poor(wb);
  const b = runDays(wb, DAYS);
  // C：前 3 日同 B；第 4 日起恢復預設價格、建造垃圾桶／廁所／長椅、聘僱清潔人員與維修技師
  const wc = world({});
  poor(wc);
  const c = runDays(wc, DAYS, (d) => {
    if (d !== 4) return;
    wc.ops.setTicketPrice(10);
    wc.ops.setServicePrice(wc.ids.burger!, 12);
    wc.ops.setServicePrice(wc.ids.drink!, 8);
    wc.addAmenities();
    assert.ok(wc.guests.staff.hire('janitor').ok);
    assert.ok(wc.guests.staff.hire('mechanic').ok);
  });
  // D：前 5 日同 A；第 6 日起解僱員工、停止餐飲、門票 $20（聲望下降驗證）
  const wd = world({ shops: true, amenities: true, janitors: 1, mechanics: 1 });
  const d = runDays(wd, DAYS, (day) => {
    if (day !== 6) return;
    for (const s of [...wd.guests.staff.all]) assert.ok(wd.guests.staff.fire(s.id).ok);
    wd.ops.setTicketPrice(20);
    assert.ok(wd.guests.setServiceOpen(wd.ids.burger!, false));
    assert.ok(wd.guests.setServiceOpen(wd.ids.drink!, false));
  });
  print('A 管理良好', a);
  print('B 管理不佳', b);
  print('C 低品質 → 第 4 日改善', c);
  print('D 良好 → 第 6 日惡化', d);

  const last = (rows: Row[]) => rows[rows.length - 1]!;
  const maxRep = (rows: Row[]) => Math.max(...rows.map((r) => r.rep));
  // 每日公式正確、倍率＝0.5＋前一日聲望/100
  for (const rows of [a, b, c, d]) {
    let prev = 50;
    for (const r of rows) {
      close(r.attraction, attractionOf(prev));
      close(r.rep, nextReputation(prev, r.rating, r.samples).value);
      assert.ok(r.admitted + (r.potential - r.admitted - r.rejected - r.capacity) + r.rejected + r.capacity === r.potential);
      prev = r.rep;
    }
  }
  // A 成長並解鎖 Lv.2、Lv.3
  assert.ok(last(a).rep > 75, `A reputation ${last(a).rep}`);
  assert.ok(last(a).level >= 3);
  // A 優於 B；A 的潛在客源高於 B
  assert.ok(last(a).rep > last(b).rep);
  assert.ok(a.reduce((s, r) => s + r.potential, 0) > b.reduce((s, r) => s + r.potential, 0));
  assert.ok(a.reduce((s, r) => s + r.profit, 0) > b.reduce((s, r) => s + r.profit, 0));
  // C 改善後最終聲望高於 B，且改善後的評價高於改善前
  assert.ok(last(c).rep > last(b).rep);
  const avg = (rows: Row[]) => {
    const v = rows.filter((r) => r.rating !== null).map((r) => r.rating!);
    return v.reduce((s, x) => s + x, 0) / v.length;
  };
  assert.ok(avg(c.slice(4)) > avg(c.slice(0, 3)));
  // D 惡化後聲望下降，已解鎖等級不收回
  assert.ok(d.slice(5).some((r) => r.delta < 0), 'D reputation declines after day 6');
  assert.ok(last(d).rep < maxRep(d));
  for (let i = 1; i < d.length; i++) assert.ok(d[i]!.level >= d[i - 1]!.level, 'level never revoked');
  assert.equal(last(d).level, Math.max(...d.map((r) => r.level)));
});
