import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createInitialPark } from '../../src/map/parkLayout.ts';
import { GameState } from '../../src/state/GameState.ts';
import { getFacility } from '../../src/build/catalog.ts';
import { ParkBuildings } from '../../src/build/ParkBuildings.ts';
import { RoadNetwork } from '../../src/build/RoadNetwork.ts';
import { GuestManager } from '../../src/guests/GuestManager.ts';
import { DEFAULT_GUEST_CONFIG } from '../../src/guests/guestConfig.ts';
import { GROUP_RULES } from '../../src/guests/groups.ts';
import { Finance } from '../../src/economy/Finance.ts';
import { GameClock, ParkOps, type DayReport } from '../../src/economy/ParkOps.ts';
import { Heatmap, HEAT_LAYERS } from '../../src/analysis/heatmap.ts';
import { analyze, ANALYSIS_RULES } from '../../src/analysis/businessAnalysis.ts';

/**
 * M11：熱力圖統計（固定模擬時間取樣、不影響模擬）、每日發車／排隊／停留統計與經營分析（建議依實際數據）。
 */
type XZ = { x: number; z: number };

function world(o: { seed?: number; heat?: boolean; groups?: boolean; food?: boolean } = {}) {
  const layout = createInitialPark();
  const state = new GameState();
  const clock = new GameClock();
  const finance = new Finance(state, clock);
  const buildings = new ParkBuildings(layout.map, layout.entrance, finance);
  const network = new RoadNetwork(layout.map, layout.entrance, buildings);
  const guests = new GuestManager(buildings, network, layout.entrance, DEFAULT_GUEST_CONFIG, o.seed ?? 8);
  if (o.groups) guests.setGroupRules(GROUP_RULES);
  buildings.subscribe(() => {
    network.recompute();
    guests.worldChanged();
  });
  const ops = new ParkOps(clock, state, finance, guests);
  ops.attachLand(layout.land);
  const heat = new Heatmap(layout.map);
  if (o.heat !== false) ops.attachHeatmap(heat);
  const path = getFacility('stone-path');
  const road = (a: XZ, b: XZ) => assert.ok(buildings.buildPath(path, a, b).ok);
  road({ x: 15, z: 29 }, { x: 15, z: 18 });
  road({ x: 8, z: 18 }, { x: 24, z: 18 });
  road({ x: 15, z: 22 }, { x: 22, z: 22 });
  const put = (id: string, x: number, z: number) => {
    const r = buildings.place(getFacility(id), x, z, 0);
    assert.ok(r.ok, id);
    return r.ok ? r.placement.id : -1;
  };
  const ids = { carousel: put('carousel', 16, 14), ferris: put('ferris-wheel', 8, 15), pirate: put('pirate-ship', 20, 15) };
  if (o.food) put('burger-stand', 17, 23);
  return { layout, state, clock, finance, buildings, network, guests, ops, heat, ids, map: layout.map };
}
type World = ReturnType<typeof world>;

function fullDay(w: World): DayReport {
  assert.ok(w.ops.open());
  w.ops.simulateUntil('settlement', 4000);
  return w.ops.lastReport!;
}

test('M11 熱力圖：營業中每模擬秒取樣一次（與倍速、取樣與否無關），不改變遊客、時間或財務', () => {
  const a = world({ seed: 31, heat: true });
  const b = world({ seed: 31, heat: false });
  const ra = fullDay(a);
  const rb = fullDay(b);
  // 有無熱力圖統計，模擬結果完全相同
  assert.deepEqual(JSON.parse(JSON.stringify(ra)), JSON.parse(JSON.stringify(rb)));
  assert.equal(a.state.money, b.state.money);
  // 取樣次數＝營業時間（模擬秒）
  assert.equal(a.heat.sampleCount, Math.round(a.ops.config.dayRealSeconds));
  // 所有圖層：非負；遊客密度只出現在可行走或設施內的地格
  for (const l of HEAT_LAYERS) {
    const { data, max } = a.heat.values(l.key);
    assert.ok(max >= 0, l.key);
    for (const v of data) assert.ok(v >= 0 && Number.isFinite(v));
  }
  assert.ok(a.heat.values('density').max > 0);
  assert.ok(a.heat.values('traffic').max > 0);
  assert.ok(a.heat.values('queue').max > 0 && a.heat.values('queue').max <= 1);
  // 主幹道 (15,25) 有通行量；園區外的草地沒有
  assert.ok(a.heat.valueAt('traffic', 15, 25) > 0);
  assert.equal(a.heat.valueAt('traffic', 2, 2), 0);
  // 隔天開園歸零
  a.ops.nextDay();
  assert.ok(a.ops.open());
  assert.equal(a.heat.sampleCount, 0);
  assert.equal(a.heat.values('density').max, 0);
});

test('M11 每日報表：設施的排隊時間、放棄人數與座位，停留時間；與搭乘人次一致', () => {
  const w = world({ seed: 12, groups: true });
  const r = fullDay(w);
  assert.ok(r.stay && r.stay.n === r.guestsLeft && r.stay.avg! > 0);
  for (const x of r.rides) {
    assert.ok(x.queue, x.name);
    const q = x.queue!;
    assert.equal(q.seats >= x.riders, true, `${x.name} 座位 ≥ 人次`);
    if (x.riders) assert.ok(q.waitAvg !== null && q.waitAvg >= 0 && q.waitAvg <= q.waitMax + 1e-9);
    assert.ok(q.abandons >= 0);
  }
  const t = w.ops.rideToday(w.ids.carousel);
  assert.ok(t);
});

test('M11 經營分析：數據來自報表與財務（入園、收益、投資），沒有完成營業日時不提出建議、回收期無法估算', () => {
  const w = world({ seed: 5, groups: true });
  const a0 = w.ops.analysis();
  assert.equal(a0.days, 0);
  assert.equal(a0.suggestions.length, 0);
  assert.equal(a0.payback.days, null);
  const reports: DayReport[] = [];
  for (let d = 0; d < 3; d++) {
    reports.push(fullDay(w));
    w.ops.nextDay();
  }
  const a = w.ops.analysis();
  assert.equal(a.days, 3);
  assert.equal(a.admissions, reports.reduce((s, r) => s + r.admissions, 0));
  assert.equal(a.operatingProfit, reports.reduce((s, r) => s + r.operatingProfit, 0));
  const invest = w.finance.totalOf('build') + w.finance.totalOf('ride-upgrade') + w.finance.totalOf('ride-skin') + w.finance.totalOf('land') - w.finance.totalOf('refund');
  assert.equal(a.investment, invest);
  if (a.avgDailyProfit! > 0) assert.ok(Math.abs(a.payback.days! - invest / a.avgDailyProfit!) < 1e-9);
  else assert.match(a.payback.reason!, /無法估算/);
  // 每個設施的淨額＝收入－成本（營運＋保養維修）
  for (const r of a.rides) assert.equal(r.net, r.revenue - r.cost);
  // 沒有餐飲與廁所：依實際入園人數提出建議（固定門檻）
  assert.ok(a.suggestions.some((s) => s.key === 'food'));
  assert.ok(a.suggestions.some((s) => s.key === 'restroom'));
  // 相同資料重複分析，結果相同（不隨機）
  assert.deepEqual(w.ops.analysis(), a);
});

test('M11 經營分析：建議門檻（容量不足、排隊過長、使用率低、持續虧損、家庭設施）只依數據判斷', () => {
  const ride = (id: number, o: Partial<{ riders: number; runs: number; revenue: number; cost: number; seats: number; waitAvg: number | null; waitMax: number; abandons: number }> = {}) => ({
    id,
    defId: 'carousel',
    name: `設施${id}`,
    riders: o.riders ?? 100,
    runs: o.runs ?? 10,
    revenue: o.revenue ?? 1000,
    cost: o.cost ?? 100,
    net: (o.revenue ?? 1000) - (o.cost ?? 100),
    load: null,
    breakdowns: 0,
    maints: 0,
    repairs: 0,
    upkeep: 0,
    downtime: 0,
    queue: { seats: o.seats ?? 120, waitAvg: o.waitAvg === undefined ? 30 : o.waitAvg, waitMax: o.waitMax ?? 60, abandons: o.abandons ?? 0 },
  });
  const day = (d: number, o: { potential?: number; capacity?: number; rides?: ReturnType<typeof ride>[]; family?: number } = {}) =>
    ({
      day: d,
      admissions: 100,
      rejected: 0,
      rejectReasons: { 'ticket-price': 0, 'ride-price': 0, 'no-money': 0, 'no-ride': 0, intensity: 0 },
      ridesCompleted: 200,
      totals: { ticket: 1000, 'ride-fare': 1000, 'food-sale': 0 },
      operatingRevenue: 2000,
      operatingCost: 1500,
      operatingProfit: 500,
      rides: o.rides ?? [ride(1)],
      complaints: [],
      demand: { attraction: 1, interval: 6, potential: o.potential ?? 120, admitted: 100, rejected: 0, capacity: o.capacity ?? 0, unreachable: 0, maxGuests: 50 },
      groups: { byType: { solo: { guests: 100 - (o.family ?? 0) }, couple: { guests: 0 }, friends: { guests: 0 }, family: { guests: o.family ?? 0 } } },
      stay: { n: 100, avg: 200 },
    }) as unknown as DayReport;
  const ctx = { investment: 10000, capacity: 50, maxCapacity: 150, rides: [{ id: 1, name: '設施1', intensity: 60 }], foodShops: 1, restrooms: 1 };
  // 平穩：沒有建議；回收期＝10000 ÷ 500
  const calm = analyze([day(1), day(2), day(3)], ctx);
  assert.deepEqual(calm.suggestions, []);
  assert.equal(calm.payback.days, 20);
  // 容量不足：≥ 5% 且 ≥ 10 人
  assert.deepEqual(analyze([day(1, { capacity: 9 })], ctx).suggestions.map((s) => s.key), []);
  assert.deepEqual(analyze([day(1, { capacity: 10, potential: 150 })], ctx).suggestions.map((s) => s.key), ['capacity']);
  // 排隊過長：平均 > 90 秒或放棄 ≥ 10%（且 ≥ 5 人）
  assert.deepEqual(analyze([day(1, { rides: [ride(1, { waitAvg: 91, waitMax: 200 })] })], ctx).suggestions.map((s) => s.key), ['queue']);
  assert.deepEqual(analyze([day(1, { rides: [ride(1, { abandons: 10 })] })], ctx).suggestions.map((s) => s.key), ['queue']);
  assert.deepEqual(analyze([day(1, { rides: [ride(1, { abandons: 4 })] })], ctx).suggestions.map((s) => s.key), []);
  // 使用率低：< 30% 且 ≥ 5 輪
  assert.deepEqual(analyze([day(1, { rides: [ride(1, { riders: 20, seats: 120 })] })], ctx).suggestions.map((s) => s.key), ['load']);
  // 持續虧損：連續 3 日
  const loss = [1, 2, 3].map((d) => day(d, { rides: [ride(1, { revenue: 50, cost: 100 })] }));
  assert.deepEqual(analyze(loss.slice(0, 2), ctx).suggestions.map((s) => s.key), []);
  assert.deepEqual(analyze(loss, ctx).suggestions.map((s) => s.key), ['loss']);
  // 家庭設施不足：家庭 ≥ 20% 且兒童可搭乘設施 < 2
  assert.deepEqual(analyze([day(1, { family: 25 })], ctx).suggestions.map((s) => s.key), ['family']);
  assert.deepEqual(analyze([day(1, { family: 25 })], { ...ctx, rides: [...ctx.rides, { id: 2, name: 'a', intensity: 15 }, { id: 3, name: 'b', intensity: 20 }] }).suggestions.map((s) => s.key), []);
  // 虧損時無法估算回收期；樣本不足
  assert.match(analyze([day(1)], ctx).payback.reason!, /樣本不足/);
  const neg = [1, 2, 3].map((d) => ({ ...day(d), operatingProfit: -10 }) as DayReport);
  assert.match(analyze(neg, ctx).payback.reason!, /虧損/);
  // 舊報表（無排隊資料）：排隊與滿座率為無資料，不產生排隊建議
  const old = analyze([{ ...day(1), rides: [{ ...ride(1, { waitAvg: 500 }), queue: null }], stay: null } as unknown as DayReport], ctx);
  assert.equal(old.rides[0]!.waitAvg, null);
  assert.equal(old.rides[0]!.load, null);
  assert.equal(old.stayAvg, null);
  assert.deepEqual(old.suggestions, []);
  assert.equal(ANALYSIS_RULES.days, 7);
});
