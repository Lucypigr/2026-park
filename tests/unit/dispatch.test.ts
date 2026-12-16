import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createInitialPark } from '../../src/map/parkLayout.ts';
import { GameState } from '../../src/state/GameState.ts';
import { Finance } from '../../src/economy/Finance.ts';
import { getFacility } from '../../src/build/catalog.ts';
import { ParkBuildings, type Placement } from '../../src/build/ParkBuildings.ts';
import { RoadNetwork } from '../../src/build/RoadNetwork.ts';
import { GuestManager } from '../../src/guests/GuestManager.ts';
import { DEFAULT_GUEST_CONFIG } from '../../src/guests/guestConfig.ts';
import { DEFAULT_RIDE_RULES, DISPATCH_RULES, isDispatchSetting, type DispatchSetting } from '../../src/rides/rideConfig.ts';
import type { Ride } from '../../src/rides/RideSystem.ts';

/**
 * M11 出發條件：標準（null）沿用原有行為；最低載客率 25／50／75／100%、最長等待 5／10／15 模擬秒。
 * 等待達到上限且有 1 位以上乘客時必定出發（低人流不會卡住）；付款、營運成本不變。
 */

const H = 1 / 30;

function park(opts: { spawnInterval: number; seed?: number; id?: string }) {
  const layout = createInitialPark();
  const state = new GameState();
  state.credit(500_000);
  const fin = new Finance(state, { ledgerDay: 1, minute: 540 });
  const b = new ParkBuildings(layout.map, layout.entrance, fin);
  const net = new RoadNetwork(layout.map, layout.entrance, b);
  const m = new GuestManager(b, net, layout.entrance, { ...DEFAULT_GUEST_CONFIG, spawnInterval: opts.spawnInterval, maxGuests: 50 }, opts.seed ?? 3);
  b.subscribe(() => {
    net.recompute();
    m.worldChanged();
  });
  const path = getFacility('stone-path');
  assert.ok(b.buildPath(path, { x: 15, z: 29 }, { x: 15, z: 18 }).ok);
  assert.ok(b.buildPath(path, { x: 0, z: 18 }, { x: 31, z: 18 }).ok);
  const def = getFacility(opts.id ?? 'swing-chairs');
  const r = b.place(def, 4, 18 - def.size.d, 0);
  assert.ok(r.ok);
  m.setSpawning(true);
  return { b, m, fin, state, p: r.placement as Placement, ride: m.rides.get(r.placement.id)! };
}

/** 逐步模擬並記錄每輪「停止收客」時的等待秒數與已登乘人數 */
function observe(w: ReturnType<typeof park>, seconds: number) {
  const r: Ride = w.ride;
  const closes: { timer: number; admitted: number; full: boolean }[] = [];
  let wasClosed = false;
  for (let t = 0; t < seconds; t += H) {
    w.m.step(H);
    const closed = r.phase === 'boarding' && r.admissionClosed;
    if (closed && !wasClosed) closes.push({ timer: r.timer, admitted: w.m.rides.admitted(r), full: w.m.rides.admitted(r) >= r.spec.capacity });
    wasClosed = r.phase === 'boarding' && r.admissionClosed;
  }
  return closes;
}

test('設定：集中在 DISPATCH_RULES；驗證只接受列出的組合', () => {
  assert.deepEqual([...DISPATCH_RULES.minLoads], [0.25, 0.5, 0.75, 1]);
  assert.deepEqual([...DISPATCH_RULES.maxWaits], [5, 10, 15]);
  assert.ok(isDispatchSetting({ minLoad: 0.5, maxWait: 10 }));
  assert.ok(!isDispatchSetting({ minLoad: 0.4, maxWait: 10 }));
  assert.ok(!isDispatchSetting({ minLoad: 0.5, maxWait: 7 }));
  assert.ok(!isDispatchSetting(null));
  const w = park({ spawnInterval: 1.2 });
  assert.equal(w.ride.dispatch, null, '新設施預設為標準（原有行為）');
  assert.equal(w.m.rides.boardLimit(w.ride), DEFAULT_RIDE_RULES.boardWindow);
  assert.equal(w.m.rides.setDispatch(w.p.id, { minLoad: 0.3, maxWait: 10 } as unknown as DispatchSetting), false);
  assert.equal(w.ride.dispatch, null);
});

test('標準（null）：與原有行為相同，第一位登乘後最多收客 5 秒', () => {
  const w = park({ spawnInterval: 1.2 });
  const closes = observe(w, 300);
  assert.ok(closes.length >= 5);
  for (const c of closes) assert.ok(c.full || c.timer <= DEFAULT_RIDE_RULES.boardWindow + H + 1e-9, `timer ${c.timer}`);
});

test('低人流＋最低載客 100%：等待達到上限且有乘客時必定出發，不會卡住；付款與營運成本一致', () => {
  for (const maxWait of DISPATCH_RULES.maxWaits) {
    const w = park({ spawnInterval: 25, seed: 5 });
    assert.ok(w.m.rides.setDispatch(w.p.id, { minLoad: 1, maxWait }));
    const closes = observe(w, 600);
    assert.ok(closes.length >= 3, `maxWait ${maxWait}: ${closes.length} 輪`);
    for (const c of closes) {
      assert.ok(c.admitted >= 1);
      assert.ok(c.full || c.timer <= maxWait + H + 1e-9, `maxWait ${maxWait}: 停止收客於 ${c.timer}`);
      // 低人流時不滿座：等到上限才出發
      if (!c.full) assert.ok(c.timer >= maxWait - 1e-9, `maxWait ${maxWait}: ${c.timer}`);
    }
    const r = w.ride;
    assert.ok(r.runs >= 3);
    assert.equal(r.cost, r.runs * r.spec.runCost, '每輪扣一次營運成本');
    assert.equal(w.fin.totalOf('ride-cost'), r.cost);
    assert.equal(w.fin.countOf('ride-fare'), r.served, '每位乘客付款一次');
  }
});

test('最低載客 25%：達到門檻且沒有可立即登乘的遊客時提早出發；最低載客較高時每輪平均載客較多', () => {
  const load = (minLoad: 0.25 | 1) => {
    const w = park({ spawnInterval: 2.5, seed: 9 });
    assert.ok(w.m.rides.setDispatch(w.p.id, { minLoad, maxWait: 15 }));
    const closes = observe(w, 900);
    for (const c of closes) {
      assert.ok(c.full || c.timer <= 15 + H + 1e-9);
      // 提早停止收客（未滿座、未到上限）時必定已達最低載客
      if (!c.full && c.timer < 15 - 1e-9) assert.ok(c.admitted >= Math.ceil(minLoad * w.ride.spec.capacity), `${minLoad}: ${c.admitted}`);
    }
    const early = closes.filter((c) => !c.full && c.timer < 15 - 1e-9).length;
    return { avg: closes.reduce((s, c) => s + c.admitted, 0) / closes.length, runs: closes.length, early };
  };
  const lo = load(0.25);
  const hi = load(1);
  assert.ok(lo.early > 0, '25% 會提早出發');
  assert.equal(hi.early, 0, '100% 不會在未滿座且未到上限時出發');
  assert.ok(hi.avg > lo.avg, `平均載客 100%=${hi.avg.toFixed(2)} > 25%=${lo.avg.toFixed(2)}`);
  assert.ok(lo.runs > hi.runs, '低門檻運轉次數較多');
});

test('摩天輪（逐廂登乘）與雲霄飛車在自訂出發條件下仍會出發，不會卡住', () => {
  for (const id of ['ferris-wheel', 'family-coaster']) {
    const w = park({ spawnInterval: 20, seed: 13, id });
    if (w.ride.coaster) {
      assert.ok(w.m.testCoaster(w.p.id).ok);
      for (let t = 0; t < 60; t += H) w.m.step(H);
    }
    assert.ok(w.m.rides.setDispatch(w.p.id, { minLoad: 1, maxWait: 5 }));
    observe(w, 500);
    assert.ok(w.ride.runs >= 2, `${id} 運轉 ${w.ride.runs}`);
  }
});
