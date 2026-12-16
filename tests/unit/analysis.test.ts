import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createInitialPark } from '../../src/map/parkLayout.ts';
import { GameState } from '../../src/state/GameState.ts';
import { getFacility } from '../../src/build/catalog.ts';
import type { Rotation } from '../../src/build/footprint.ts';
import { ParkBuildings } from '../../src/build/ParkBuildings.ts';
import { RoadNetwork } from '../../src/build/RoadNetwork.ts';
import { GuestManager } from '../../src/guests/GuestManager.ts';
import { DEFAULT_GUEST_CONFIG } from '../../src/guests/guestConfig.ts';
import { GROUP_RULES } from '../../src/guests/groups.ts';
import { Finance } from '../../src/economy/Finance.ts';
import { GameClock, ParkOps, type DayReport } from '../../src/economy/ParkOps.ts';
import { ANALYSIS_RULES, analyzeDay, estimatePayback, netInvestment } from '../../src/economy/analysis.ts';

/**
 * M11 經營分析：只讀實際報表與財務累計（數值與報表一致、不改變報表）；
 * 回收期為估算：樣本不足或平均營業利潤 ≤ 0 時無法估算；建議依數據的固定規則。
 */

function runDay(seed: number) {
  const layout = createInitialPark();
  const state = new GameState();
  const clock = new GameClock();
  const finance = new Finance(state, clock);
  const b = new ParkBuildings(layout.map, layout.entrance, finance);
  const net = new RoadNetwork(layout.map, layout.entrance, b);
  const guests = new GuestManager(b, net, layout.entrance, DEFAULT_GUEST_CONFIG, seed);
  guests.setGroupRules(GROUP_RULES);
  b.subscribe(() => {
    net.recompute();
    guests.worldChanged();
  });
  const ops = new ParkOps(clock, state, finance, guests);
  ops.attachLand(layout.land);
  const path = getFacility('stone-path');
  assert.ok(b.buildPath(path, { x: 15, z: 29 }, { x: 15, z: 12 }).ok);
  assert.ok(b.buildPath(path, { x: 0, z: 12 }, { x: 27, z: 12 }).ok);
  const put = (id: string, x: number, z: number, rot: Rotation = 0) => assert.ok(b.place(getFacility(id), x, z, rot).ok, id);
  put('coffee-cups', 16, 13, 0);
  assert.ok(b.buildPath(path, { x: 16, z: 16 }, { x: 19, z: 16 }).ok);
  put('bumper-cars', 10, 13, 2);
  put('carousel', 3, 8, 0);
  put('burger-shop', 13, 19, 3);
  put('restroom', 16, 22, 1);
  assert.ok(ops.open());
  const h = guests.config.fixedStep;
  for (let n = 0; ops.phase !== 'settlement' && n < 4000 / h; n++) ops.step(h);
  assert.equal(ops.phase, 'settlement');
  return { ops, finance, state, rep: ops.lastReport! };
}

const clone = (r: DayReport, day: number, profit: number): DayReport => ({ ...r, day, operatingProfit: profit });

test('與報表一致、只讀：潛在／入園／人數上限／拒絕、人均、排隊、設施收支、利潤', () => {
  const { finance, rep } = runDay(42);
  const before = JSON.stringify(rep);
  const inv = netInvestment({ build: finance.totalOf('build'), upgrade: finance.totalOf('ride-upgrade'), skin: finance.totalOf('ride-skin'), land: finance.totalOf('land'), refund: finance.totalOf('refund') });
  assert.equal(inv, finance.totalOf('build'));
  const a = analyzeDay(rep, [rep], inv, 150);
  assert.equal(JSON.stringify(rep), before, '分析不改變報表');
  assert.ok(rep.admissions > 10, `入園 ${rep.admissions}`);
  assert.equal(a.potential, rep.demand!.potential);
  assert.equal(a.admitted, rep.admissions);
  assert.equal(a.capacityBlocked, rep.demand!.capacity);
  const rr = rep.rejectReasons;
  assert.equal(a.priceRejects + a.preferenceRejects, rr['ticket-price'] + rr['ride-price'] + rr['no-money'] + rr.intensity + rr['no-ride']);
  assert.equal(a.priceRejects + a.preferenceRejects, rep.rejected, '拒絕原因合計＝拒絕人數');
  assert.equal(a.ridesPerGuest, rep.ridesCompleted / rep.admissions);
  assert.equal(a.spendPerGuest, (rep.ticketRevenue + rep.rideRevenue + rep.foodRevenue) / rep.admissions);
  assert.equal(a.rideRevenue, rep.rideRevenue);
  assert.equal(a.rideCost, rep.rideCosts);
  assert.equal(a.operatingProfit, rep.operatingProfit);
  assert.equal(a.operatingProfit, a.operatingRevenue - a.operatingCost);
  assert.equal(a.rideRevenue, rep.rides.reduce((s, r) => s + r.revenue, 0));
  // 排隊與停留來自 ParkOps 的實際統計
  assert.ok(rep.ops);
  assert.equal(a.queueAvg, rep.ops!.waitAvg);
  assert.equal(a.abandons, rep.ops!.abandons);
  assert.ok(a.stayAvg !== null && a.stayAvg > 0);
  assert.equal(rep.ops!.waitN, rep.rides.reduce((s, r) => s + r.riders, 0), '每位乘客都有排隊時間樣本');
  // 利用率：Σ搭乘 ÷ Σ座位
  assert.ok(a.utilization !== null && a.utilization > 0 && a.utilization <= 1);
  // 單日：回收期樣本不足
  assert.equal(a.payback.days, null);
  assert.equal(a.payback.reason, 'sample');
  assert.ok(a.suggestions.length >= 1 && a.suggestions.length <= 5);
  // 固定規則：同一份資料結果相同
  assert.deepEqual(analyzeDay(rep, [rep], inv, 150), a);
});

test('回收期估算：樣本不足／虧損無法估算；盈餘時＝ceil(投資 ÷ 近 7 日平均營業利潤)', () => {
  const { rep } = runDay(7);
  const h2 = [clone(rep, 1, 500), clone(rep, 2, 700)];
  assert.deepEqual(
    { d: estimatePayback(h2, 10_000).days, r: estimatePayback(h2, 10_000).reason },
    { d: null, r: 'sample' },
  );
  const loss = [clone(rep, 1, 500), clone(rep, 2, -900), clone(rep, 3, 100)];
  const pl = estimatePayback(loss, 10_000);
  assert.equal(pl.days, null);
  assert.equal(pl.reason, 'loss');
  const zero = [clone(rep, 1, 0), clone(rep, 2, 0), clone(rep, 3, 0)];
  assert.equal(estimatePayback(zero, 10_000).reason, 'loss', '平均利潤 0 也無法估算');
  const ok = [clone(rep, 1, 1000), clone(rep, 2, 2000), clone(rep, 3, 3000)];
  const p = estimatePayback(ok, 10_000);
  assert.equal(p.days, 5);
  assert.equal(p.avgProfit, 2000);
  // 只用最近 7 日
  const long = Array.from({ length: 10 }, (_, i) => clone(rep, i + 1, i < 3 ? -100_000 : 1000));
  assert.equal(estimatePayback(long, 7000).days, 7);
  assert.equal(estimatePayback(long, 7000).sampleDays, ANALYSIS_RULES.paybackDays);
  // analyzeDay 只用該日（含）以前的報表
  const a = analyzeDay(ok[1]!, ok, 10_000, 150);
  assert.equal(a.payback.reason, 'sample');
});

test('建議依數據：人數上限、門票、虧損設施各自對應規則；樣本太少不提供', () => {
  const { rep } = runDay(42);
  const pot = 400;
  const tweak: DayReport = {
    ...rep,
    operatingProfit: -500,
    demand: { ...rep.demand!, potential: pot, capacity: 80, maxGuests: 50 },
    ops: { ...rep.ops!, capacity: 50 },
    rejectReasons: { ...rep.rejectReasons, 'ticket-price': 90 },
    rides: rep.rides.map((r, i) => (i === 0 ? { ...r, net: -300, runs: Math.max(1, r.runs) } : r)),
  };
  const keys = analyzeDay(tweak, [tweak], 0, 150).suggestions.map((s) => s.key);
  assert.ok(keys.includes('loss'), keys.join());
  assert.ok(keys.includes('capacity'), keys.join());
  assert.ok(keys.includes('ticket'), keys.join());
  assert.ok(keys.length <= 5);
  const tiny: DayReport = { ...rep, admissions: 3 };
  assert.deepEqual(analyzeDay(tiny, [tiny], 0, 150).suggestions.map((s) => s.key), ['sample']);
});
