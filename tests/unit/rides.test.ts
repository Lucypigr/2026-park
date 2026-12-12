import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createInitialPark } from '../../src/map/parkLayout.ts';
import { GameState } from '../../src/state/GameState.ts';
import { Finance } from '../../src/economy/Finance.ts';
import { getFacility } from '../../src/build/catalog.ts';
import type { Rotation } from '../../src/build/footprint.ts';
import { ParkBuildings, type Placement } from '../../src/build/ParkBuildings.ts';
import { RoadNetwork } from '../../src/build/RoadNetwork.ts';
import { GuestManager, type GuestEvent } from '../../src/guests/GuestManager.ts';
import { DEFAULT_GUEST_CONFIG, type GuestConfig } from '../../src/guests/guestConfig.ts';
import type { Guest } from '../../src/guests/Guest.ts';
import { DEFAULT_RIDE_RULES, RIDE_SPECS, type RideRules } from '../../src/rides/rideConfig.ts';
import type { Ride } from '../../src/rides/RideSystem.ts';
import { loadingCabin } from '../../src/rides/rideGeometry.ts';

type XZ = { x: number; z: number };
type RideId = 'carousel' | 'ferris-wheel' | 'pirate-ship';

/**
 * 測試園區：入口主幹道 (15,29)→(15,18)，橫向道路 (8,18)→(24,18)。
 *  旋轉木馬 (16,14)：入口道路 (17,18)、出口 (18,18)
 *  摩天輪 (8,15)：入口 (9,18)、出口 (11,18)
 *  海盜船 (20,15)：入口 (21,18)、出口 (23,18)
 */
function park(rides: RideId[], cfg: Partial<GuestConfig> = {}, rules: Partial<RideRules> = {}, seed = 11) {
  const layout = createInitialPark();
  const state = new GameState();
  state.credit(500_000);
  // 統一財務（M05）：所有資金變動都記帳
  const fin = new Finance(state, { ledgerDay: 1, minute: 540 });
  const b = new ParkBuildings(layout.map, layout.entrance, fin);
  const net = new RoadNetwork(layout.map, layout.entrance, b);
  const m = new GuestManager(b, net, layout.entrance, { ...DEFAULT_GUEST_CONFIG, ...cfg }, seed, { ...DEFAULT_RIDE_RULES, ...rules });
  b.subscribe(() => {
    net.recompute();
    m.worldChanged();
  });
  const events: GuestEvent[] = [];
  m.subscribe((e) => events.push(e));
  // 建造／拆除造成的資金變化（與設施收入分開計算）
  const flow = { build: 0 };
  b.subscribe((e) => {
    if (e.type === 'add') flow.build -= e.placement.paid;
    else if (e.type === 'remove') flow.build += e.refund;
  });
  const path = getFacility('stone-path');
  const road = (a: XZ, c: XZ) => assert.ok(b.buildPath(path, a, c).ok);
  const unroad = (x: number, z: number) => {
    const p = b.occupantAt(x, z);
    assert.ok(p?.def.isPath, `no road at ${x},${z}`);
    assert.ok(b.remove(p!.id).ok);
  };
  const put = (id: string, x: number, z: number, rot: Rotation = 0): Placement => {
    const r = b.place(getFacility(id), x, z, rot);
    assert.ok(r.ok, `place ${id}`);
    return r.ok ? r.placement : (null as never);
  };
  road({ x: 15, z: 29 }, { x: 15, z: 18 });
  road({ x: 8, z: 18 }, { x: 24, z: 18 });
  const placed: Partial<Record<RideId, Placement>> = {};
  if (rides.includes('carousel')) placed.carousel = put('carousel', 16, 14);
  if (rides.includes('ferris-wheel')) placed['ferris-wheel'] = put('ferris-wheel', 8, 15);
  if (rides.includes('pirate-ship')) placed['pirate-ship'] = put('pirate-ship', 20, 15);
  const ride = (id: RideId): Ride => m.rides.get(placed[id]!.id)!;
  flow.build = 0;
  return { b, net, m, state, fin, events, road, unroad, put, placed, ride, flow, money0: state.money };
}

/** 設施與遊客資料的一致性（每個模擬步檢查） */
function invariants(m: GuestManager) {
  const where = new Map<Guest, string>();
  const mark = (g: Guest, tag: string) => {
    assert.ok(!where.has(g), `guest ${g.id} in ${where.get(g)} and ${tag}`);
    where.set(g, tag);
  };
  for (const r of m.rides.all) {
    assert.ok(r.queue.length <= r.spec.queueMax, 'queue over limit');
    assert.ok(m.rides.admitted(r) <= r.spec.capacity, 'over capacity');
    for (const g of r.queue) {
      mark(g, `queue ${r.id}`);
      assert.equal(g.state, 'queuing');
      assert.equal(g.rideId, r.id);
    }
    for (const g of r.boarders) {
      mark(g, `board ${r.id}`);
      assert.equal(g.state, 'boarding');
    }
    r.seats.forEach((g, i) => {
      if (!g) return;
      if (g.state === 'boarding') return; // 整批登乘：付款時已保留座位
      mark(g, `seat ${r.id}`);
      assert.equal(g.state, 'riding');
      assert.equal(g.seat, i);
    });
    for (const g of r.exiting) {
      mark(g, `exit ${r.id}`);
      assert.equal(g.state, 'exiting-ride');
    }
    if (r.phase === 'running') assert.equal(r.boarders.length, 0, 'no boarding while running');
  }
  for (const g of m.all) {
    assert.ok(g.money >= 0, 'negative money');
    if (g.state === 'riding' || g.state === 'boarding' || g.state === 'queuing' || g.state === 'exiting-ride') assert.ok(where.has(g), `guest ${g.id} ${g.state} not tracked`);
  }
}

function run(m: GuestManager, seconds: number, each?: () => void) {
  const step = m.config.fixedStep;
  for (let t = 0; t < seconds - 1e-9; t += step) {
    m.step(step);
    invariants(m);
    each?.();
  }
}

function runUntil(m: GuestManager, cond: () => boolean, maxSeconds = 120, each?: () => void) {
  const step = m.config.fixedStep;
  for (let t = 0; t < maxSeconds; t += step) {
    if (cond()) return true;
    m.step(step);
    invariants(m);
    each?.();
  }
  return cond();
}

/** 交易一致性：園區資金變化 = 遊客付款總額 − 營運成本；收入紀錄 = 各設施收入；營運成本 = 運轉次數 × 每輪成本 */
function assertLedger(w: ReturnType<typeof park>, spentByGone = 0) {
  const { m, state, money0, events, flow, fin } = w;
  const fares = events.filter((e) => e.type === 'fare').reduce((s, e) => s + (e.type === 'fare' ? e.amount : 0), 0);
  const revenue = [...m.rides.all].reduce((s, r) => s + r.revenue, 0);
  const served = [...m.rides.all].reduce((s, r) => s + r.served, 0);
  const spent = [...m.all].reduce((s, g) => s + g.spent, 0) + spentByGone;
  const costs = [...m.rides.all].reduce((s, r) => s + r.runs * r.spec.runCost, 0);
  assert.equal(fin.totalOf('ride-cost'), costs, 'run costs = runs × cost');
  assert.equal(state.money - money0 - flow.build, fares - costs, 'wallet delta == fares − run costs');
  assert.equal(fin.totalOf('ride-fare'), fares, 'ledger total');
  assert.equal(revenue, fares, 'ride revenue');
  assert.equal(spent, fares, 'guest payments');
  assert.equal(fin.countOf('ride-fare'), served, 'one transaction per served guest');
  return fares;
}

const spentGone = (events: GuestEvent[]) => events.reduce((s, e) => s + (e.type === 'despawn' ? e.guest.spent : 0), 0);

// ═══════════ 設施營運 ═══════════

test('營運資料：三種設施的容量、時間、排隊上限、價格、每輪營運成本集中設定（M09-A 起含體驗評分設計值）', () => {
  assert.deepEqual(RIDE_SPECS.carousel, { capacity: 12, duration: 15, queueMax: 24, price: 15, runCost: 12, wear: 2.5, maintCost: 25, repairCost: 80, ratings: { excitement: 45, intensity: 15, nausea: 10 } });
  assert.deepEqual(RIDE_SPECS['ferris-wheel'], { capacity: 16, duration: 25, queueMax: 32, price: 25, runCost: 20, wear: 3, maintCost: 40, repairCost: 120, ratings: { excitement: 55, intensity: 20, nausea: 8 } });
  assert.deepEqual(RIDE_SPECS['pirate-ship'], { capacity: 12, duration: 20, queueMax: 24, price: 20, runCost: 15, wear: 3, maintCost: 35, repairCost: 100, ratings: { excitement: 70, intensity: 65, nausea: 50 } });
  const w = park(['carousel', 'ferris-wheel', 'pirate-ship']);
  assert.equal([...w.m.rides.all].length, 3, 'only rides get operation records');
  w.put('burger-shop', 12, 19, 2);
  assert.equal([...w.m.rides.all].length, 3, 'food stalls do not operate');
  for (const r of w.m.rides.all) {
    assert.equal(r.open, true);
    assert.equal(r.connected, true);
    assert.equal(w.m.rides.status(r), 'idle');
  }
});

test('沒有遊客時不空轉；每座設施獨立', () => {
  const w = park(['carousel', 'ferris-wheel', 'pirate-ship']);
  run(w.m, 30);
  for (const r of w.m.rides.all) {
    assert.equal(r.phase, 'idle');
    assert.equal(r.anim, 0);
    assert.equal(r.served, 0);
  }
  w.m.setRideOpen(w.ride('carousel').id, false);
  assert.equal(w.m.rides.status(w.ride('carousel')), 'closed');
  assert.equal(w.m.rides.status(w.ride('pirate-ship')), 'idle');
});

test('未滿員仍開始營運：第一位登乘後最多等 5 秒，運轉完成後下乘並回到等待', () => {
  const w = park(['carousel']);
  const r = w.ride('carousel');
  w.m.setSpawning(true);
  assert.ok(w.m.spawnNow());
  w.m.setSpawning(false);
  w.m.setSpawning(true); // 重設生成計時器，但不讓第二位遊客在 5 秒內出現
  const g = [...w.m.all][0];
  let boardAt = -1;
  let closedAt = -1;
  assert.ok(
    runUntil(w.m, () => r.phase === 'running', 60, () => {
      if (boardAt < 0 && r.phase === 'boarding') boardAt = w.m.time;
      if (closedAt < 0 && r.phase === 'boarding' && r.admissionClosed) closedAt = w.m.time;
    }),
  );
  assert.ok(boardAt >= 0);
  const riders = w.m.rides.riders(r);
  assert.ok(riders >= 1 && riders < r.spec.capacity, `riders ${riders}`);
  // 第一位登乘後最多收集 5 秒；之後等已付款者走到座位即開始
  assert.ok(closedAt - boardAt <= 5 + w.m.config.fixedStep + 1e-6, `collect window ${closedAt - boardAt}`);
  assert.equal(g.state, 'riding');
  assert.ok(g.seat >= 0 && r.seats[g.seat] === g, 'guest in its seat');
  run(w.m, r.spec.duration - 0.2);
  assert.equal(r.phase, 'running');
  run(w.m, 0.5);
  assert.equal(r.phase, 'unloading');
  assert.ok(runUntil(w.m, () => r.phase === 'idle', 20));
  assert.notEqual(g.state, 'riding');
  assert.equal(g.ridesTaken, 1);
  assert.ok(g.visited.includes(r.id));
  assert.ok(r.served >= 1);
  assert.equal(g.spent, 15);
  assertLedger(w);
});

test('滿員提前開始；超過容量者繼續排隊，等下一輪（營運期間不新增搭乘者）', () => {
  const w = park(['carousel'], { spawnInterval: 1000 });
  const r = w.ride('carousel');
  w.m.setSpawning(true);
  for (let i = 0; i < 20; i++) {
    assert.ok(w.m.spawnNow());
    run(w.m, 0.25);
  }
  let servedAtStart = -1;
  let fullStartWait = -1;
  assert.ok(
    runUntil(w.m, () => r.phase === 'running', 60, () => {
      if (r.phase === 'boarding' && w.m.rides.admitted(r) === r.spec.capacity && fullStartWait < 0) fullStartWait = r.timer;
    }),
  );
  servedAtStart = r.served;
  assert.equal(w.m.rides.riders(r), r.spec.capacity, 'full ride');
  assert.ok(fullStartWait >= 0 && fullStartWait < 5, 'admission closed early because seats are full');
  assert.ok(r.queue.length >= 1, 'overflow keeps queuing');
  run(w.m, 10, () => {
    assert.equal(r.served, servedAtStart, 'no new riders while running');
    for (const g of r.queue) assert.equal(g.state, 'queuing');
  });
  // 下一輪：本輪運轉與下乘結束後才登乘
  assert.ok(runUntil(w.m, () => r.phase === 'unloading', 10));
  assert.ok(runUntil(w.m, () => r.phase === 'boarding', 20, () => {
    if (r.phase === 'unloading') assert.equal(r.served, servedAtStart);
  }));
  assert.ok(runUntil(w.m, () => r.phase === 'running', 20));
  assert.ok(r.served > servedAtStart, 'second batch');
  assertLedger(w);
});

test('排隊先到先搭乘（FIFO）；同一遊客不重複加入、不同時加入兩座設施', () => {
  const w = park(['carousel', 'pirate-ship'], { spawnInterval: 0.4 });
  w.m.setSpawning(true);
  // 每次加入隊伍的序號（同一位遊客離開後再加入會取得新序號）
  let seq = 0;
  const joinSeq = new Map<Guest, number>();
  let fares = 0;
  w.m.subscribe((e) => {
    if (e.type === 'arrive' && w.m.rides.isRide(e.placement)) {
      assert.ok(!e.guest.visited.includes(e.placement.id), 'does not re-join a ride already taken');
      joinSeq.set(e.guest, ++seq);
    }
    if (e.type === 'fare') {
      fares++;
      // 付款者必須比所有仍在排隊的人更早加入
      const r = w.m.rides.get(e.placement.id)!;
      const mine = joinSeq.get(e.guest)!;
      for (const q of r.queue) assert.ok(joinSeq.get(q)! > mine, `guest ${e.guest.id} boarded before earlier guest ${q.id}`);
    }
  });
  run(w.m, 120, () => {
    for (const r of w.m.rides.all) {
      for (let i = 1; i < r.queue.length; i++) assert.ok(joinSeq.get(r.queue[i - 1])! < joinSeq.get(r.queue[i])!, 'queue order = arrival order');
    }
  });
  assert.ok(fares > 20);
});

test('金錢不足：不能選擇該設施、不收費；排隊中金錢不足則取消登乘並重新選擇', () => {
  // 所有遊客只有 $5–10：負擔不起任何設施
  const w = park(['carousel', 'ferris-wheel'], {}, { guestMoneyMin: 5, guestMoneyMax: 10 });
  w.m.setSpawning(true);
  run(w.m, 40);
  assert.ok(w.m.stats.spawned > 5);
  assert.equal(w.fin.countOf('ride-fare'), 0);
  assert.ok(!w.events.some((e) => e.type === 'arrive' && w.m.rides.isRide(e.placement)), 'never joins a queue');
  assert.equal(w.state.money, w.money0);

  // 加入隊伍後金錢變得不足（模擬資料錯誤）：登乘確認時拒絕且不扣款
  const v = park(['carousel']);
  v.m.setSpawning(true);
  v.m.subscribe((e) => {
    if (e.type === 'arrive' && v.m.rides.isRide(e.placement)) e.guest.money = 3;
  });
  run(v.m, 30);
  const noMoney = v.events.filter((e) => e.type === 'leave-ride' && e.reason === 'no-money');
  assert.ok(noMoney.length > 0);
  for (const e of noMoney) {
    assert.equal(e.guest.spent, 0);
    assert.equal(e.guest.money, 3);
  }
  assert.equal(v.fin.countOf('ride-fare'), 0);
  assert.equal(v.state.money, v.money0);
});

test('排隊超時：離開隊伍、移除排隊紀錄、不收費，並暫時不再選擇該設施', () => {
  const w = park(['ferris-wheel'], { spawnInterval: 0.5 }, { queueTimeout: 6 });
  const r = w.ride('ferris-wheel');
  w.m.setSpawning(true);
  run(w.m, 60);
  const timeouts = w.events.filter((e) => e.type === 'leave-ride' && e.reason === 'timeout');
  assert.ok(timeouts.length > 0);
  for (const e of timeouts) {
    const g = e.guest;
    assert.ok(!r.queue.includes(g));
    assert.ok(!g.visited.includes(r.id));
    if (w.m.get(g.id)) assert.ok((g.avoid.get(r.id) ?? 0) > 0);
  }
  assertLedger(w, spentGone(w.events));
});

test('三種設施同時營運；動畫只在運轉中（摩天輪登乘／下乘轉格除外）', () => {
  const w = park(['carousel', 'ferris-wheel', 'pirate-ship'], { spawnInterval: 0.5 });
  w.m.setSpawning(true);
  let together = false;
  const last = new Map<number, number>();
  const lastPhase = new Map<number, string>();
  run(w.m, 150, () => {
    let running = 0;
    for (const r of w.m.rides.all) {
      if (r.phase === 'running') running++;
      const prev = last.get(r.id) ?? 0;
      const wasRunning = lastPhase.get(r.id) === 'running';
      lastPhase.set(r.id, r.phase);
      if (r.anim !== prev && r.phase !== 'running' && !wasRunning) {
        // 摩天輪逐廂轉格；其他設施在運轉以外不得移動
        assert.equal(r.model, 'ferris-wheel', `${r.model} moved while ${r.phase}`);
        assert.ok(r.phase === 'boarding' || r.phase === 'unloading');
      }
      if (r.model === 'pirate-ship' && r.phase !== 'running') assert.equal(r.anim, 0, 'pirate ship rests vertical');
      last.set(r.id, r.anim);
    }
    if (running === 3) together = true;
  });
  assert.ok(together, 'all three rides running at the same time');
  for (const r of w.m.rides.all) assert.ok(r.served > 0, `${r.model} served`);
  assertLedger(w, spentGone(w.events));
});

test('摩天輪逐廂登乘：每位乘客坐進轉到登乘口的空車廂，下乘時逐廂下車', () => {
  const w = park(['ferris-wheel'], { spawnInterval: 0.6 });
  const r = w.ride('ferris-wheel');
  w.m.setSpawning(true);
  const seatedAt = new Map<Guest, number>();
  run(w.m, 80, () => {
    for (let i = 0; i < r.seats.length; i++) {
      const g = r.seats[i];
      if (g && !seatedAt.has(g)) {
        // 剛坐下時，該車廂位於登乘口
        assert.equal(i, loadingCabin(r.anim));
        seatedAt.set(g, i);
      }
    }
  });
  assert.ok(seatedAt.size > 5);
  assertLedger(w, spentGone(w.events));
});

// ═══════════ 收入與交易 ═══════════

test('每次成功搭乘只收費一次；園區資金增加額 = 遊客付款總額 = 交易紀錄', () => {
  const w = park(['carousel', 'ferris-wheel', 'pirate-ship'], { spawnInterval: 0.8 });
  w.m.setSpawning(true);
  run(w.m, 200);
  w.m.setSpawning(false);
  assert.ok(runUntil(w.m, () => w.m.count === 0, 300), 'all leave');
  const total = assertLedger(w, spentGone(w.events));
  assert.ok(total > 0);
  // 每位遊客的付款 = 完成搭乘的設施價格總和（排隊、退出隊伍不收費）
  for (const e of w.events) {
    if (e.type !== 'despawn') continue;
    const g = e.guest;
    const expected = g.visited.reduce((s, id) => {
      const r = w.m.rides.get(id);
      return s + (r ? r.spec.price : 0);
    }, 0);
    assert.equal(g.spent, expected, `guest ${g.id} paid ${g.spent}, rides ${expected}`);
    assert.ok(g.money >= 0);
  }
  // 交易紀錄格式（供 M05 沿用）
  const tx = w.fin.entries.find((e) => e.kind === 'ride-fare')!;
  assert.equal(tx.kind, 'ride-fare');
  assert.ok(tx.amount > 0 && tx.guestId! > 0 && tx.facilityId! > 0 && tx.day === 1);
});

// ═══════════ 例外情況 ═══════════

test('營運期間停止設施：本輪完成後安全下乘；排隊者退出（不收費）；之後不再接受遊客', () => {
  const w = park(['carousel'], { spawnInterval: 0.4 });
  const r = w.ride('carousel');
  w.m.setSpawning(true);
  assert.ok(runUntil(w.m, () => r.phase === 'running' && r.queue.length > 0, 60));
  const riders = r.seats.filter(Boolean) as Guest[];
  const queued = [...r.queue];
  const served = r.served;
  w.m.setRideOpen(r.id, false);
  assert.equal(r.queue.length, 0, 'queue released immediately');
  for (const g of queued) assert.equal(g.state, 'exiting-ride');
  assert.equal(r.phase, 'running', 'keeps running this cycle');
  assert.ok(runUntil(w.m, () => r.phase === 'idle', 40));
  assert.equal(w.m.rides.status(r), 'closed');
  for (const g of riders) assert.ok(g.ridesTaken >= 1 && g.state !== 'riding');
  run(w.m, 30);
  assert.equal(r.served, served, 'no new guests after closing');
  assert.equal(r.queue.length, 0);
  assert.ok(!w.events.some((e) => e.type === 'leave-ride' && e.reason === 'closed' && e.guest.spent > 0 && !e.guest.visited.length));
  assertLedger(w, spentGone(w.events));
  // 重新開放
  w.m.setRideOpen(r.id, true);
  assert.ok(runUntil(w.m, () => r.served > served, 60));
});

test('排隊期間拆除入口道路：停止接收、未登乘者退出隊伍改走出口道路；已搭乘者完成本輪', () => {
  const w = park(['carousel'], { spawnInterval: 0.4 });
  const r = w.ride('carousel');
  w.m.setSpawning(true);
  assert.ok(runUntil(w.m, () => r.phase === 'running' && r.queue.length > 2, 60));
  const queued = [...r.queue];
  const riders = r.seats.filter(Boolean) as Guest[];
  w.unroad(17, 18); // 設施入口道路
  assert.equal(r.connected, false);
  assert.equal(r.queue.length, 0);
  assert.equal(r.phase, 'running');
  // 退出隊伍的遊客走到入口邊緣，入口道路已拆除 → 沿設施前緣走到出口道路 (18,18)
  assert.ok(runUntil(w.m, () => queued.every((g) => !w.m.get(g.id) || (g.rideId === null && g.exitFrom === null)), 40));
  for (const g of queued) if (w.m.get(g.id)) assert.notEqual(g.state, 'queuing');
  assert.ok(runUntil(w.m, () => r.phase === 'idle', 40));
  for (const g of riders) assert.ok(g.ridesTaken >= 1);
  run(w.m, 10);
  assert.equal(r.queue.length, 0, 'no new queue while disconnected');
  // 修復道路後恢復營運
  w.road({ x: 17, z: 18 }, { x: 17, z: 18 });
  assert.equal(r.connected, true);
  const served = r.served;
  assert.ok(runUntil(w.m, () => r.served > served, 80));
  assertLedger(w, spentGone(w.events));
});

test('設施出入口道路都被拆除：下乘遊客停在設施邊緣等待（不穿越草地）；修復後恢復', () => {
  const w = park(['carousel'], { spawnInterval: 0.5 });
  const r = w.ride('carousel');
  w.m.setSpawning(true);
  assert.ok(runUntil(w.m, () => r.phase === 'running', 60));
  const riders = r.seats.filter(Boolean) as Guest[];
  w.unroad(17, 18);
  w.unroad(18, 18);
  assert.ok(runUntil(w.m, () => r.phase === 'idle', 40));
  run(w.m, 2);
  for (const g of riders) {
    assert.equal(g.state, 'waiting');
    assert.equal(g.waitReason, 'stranded');
    assert.equal(g.exitFrom, r.id);
  }
  // 有遊客站在設施內：禁止拆除
  assert.ok(w.b.lockReason(r.id));
  w.road({ x: 18, z: 18 }, { x: 18, z: 18 }); // 只修復出口道路：踏上道路，但與園區入口不連通 → 等待道路
  run(w.m, 3);
  for (const g of riders) {
    assert.equal(g.exitFrom, null, 'stepped onto the exit road');
    assert.equal(g.tile, w.m.pathfinder.index(18, 18));
  }
  assert.equal(w.b.lockReason(r.id), null);
  w.road({ x: 17, z: 18 }, { x: 17, z: 18 });
  run(w.m, 3);
  for (const g of riders) if (w.m.get(g.id)) assert.notEqual(g.state, 'waiting');
});

test('有遊客排隊或搭乘時禁止移動與拆除（顯示原因、不退款）；停止營運並清空後可拆除', () => {
  const w = park(['carousel'], { spawnInterval: 0.5 });
  const r = w.ride('carousel');
  w.m.setSpawning(true);
  assert.ok(runUntil(w.m, () => r.phase === 'running', 60));
  const money = w.state.money;
  const rm = w.b.remove(r.id);
  assert.equal(rm.ok, false);
  assert.match(rm.reason ?? '', /旋轉木馬內仍有 \d+ 位遊客/);
  assert.equal(w.state.money, money, 'no refund');
  const mv = w.b.move(r.id, 20, 14, 0);
  assert.equal(mv.ok, false);
  assert.equal(w.b.get(r.id)!.x, 16);
  // 停止營運 → 等待遊客離開 → 可以拆除
  w.m.setRideOpen(r.id, false);
  assert.ok(runUntil(w.m, () => w.b.lockReason(r.id) === null, 60));
  assert.equal(w.m.rides.occupancy(r.id), 0);
  assertLedger(w, spentGone(w.events));
  const ok = w.b.remove(r.id);
  assert.ok(ok.ok);
  assert.equal(w.m.rides.get(r.id), undefined);
  // 拆除後收入紀錄保留於交易紀錄
  assert.ok(w.fin.totalOf('ride-fare') > 0);
});

test('關閉遊客測試模式：排隊者離園、搭乘者完成本輪後離園，保留已取得的收入', () => {
  const w = park(['carousel', 'pirate-ship'], { spawnInterval: 0.5 });
  w.m.setSpawning(true);
  assert.ok(runUntil(w.m, () => [...w.m.rides.all].some((r) => r.phase === 'running' && r.queue.length > 0), 80));
  const riding = [...w.m.all].filter((g) => g.state === 'riding');
  const queued = [...w.m.all].filter((g) => g.state === 'queuing');
  const revenue = w.fin.totalOf('ride-fare');
  w.m.setSpawning(false);
  for (const g of queued) assert.equal(g.state, 'exiting-ride');
  for (const g of riding) assert.equal(g.state, 'riding');
  assert.ok(runUntil(w.m, () => w.m.count === 0, 200));
  for (const g of riding) assert.ok(g.ridesTaken >= 1, 'riders finished their ride');
  for (const g of queued) assert.ok(g.spent <= revenue);
  assert.ok(w.fin.totalOf('ride-fare') >= revenue, 'revenue kept');
  assert.equal(w.state.money - w.money0 - w.flow.build, w.fin.totalOf('ride-fare') - w.fin.totalOf('ride-cost'));
  assertLedger(w, spentGone(w.events));
});

test('頁面隱藏後恢復：不補算營運與收入（單次大 dt 只推進有限步數）', () => {
  const w = park(['carousel'], { spawnInterval: 0.5 });
  const r = w.ride('carousel');
  w.m.setSpawning(true);
  assert.ok(runUntil(w.m, () => r.phase === 'running', 60));
  const t = r.timer;
  const money = w.state.money;
  const time = w.m.time;
  w.m.advance(600); // 例如頁面在背景 10 分鐘
  assert.ok(w.m.time - time <= DEFAULT_GUEST_CONFIG.fixedStep * DEFAULT_GUEST_CONFIG.maxStepsPerFrame + 1e-9);
  assert.ok(r.timer - t <= 0.14);
  assert.ok(w.state.money - money <= r.spec.price, 'at most one boarding could happen in 4 steps');
});

test('超時清理同時清除設施紀錄；搭乘中的遊客不受受困超時影響', () => {
  const w = park(['ferris-wheel'], { spawnInterval: 0.5, waitTimeout: 5 });
  const r = w.ride('ferris-wheel');
  w.m.setSpawning(true);
  assert.ok(runUntil(w.m, () => r.phase === 'running', 60));
  const riders = r.seats.filter(Boolean) as Guest[];
  // 拆除出入口道路：排隊者退到邊緣受困並在 5 秒後清除；乘客繼續搭乘 25 秒
  w.unroad(9, 18);
  w.unroad(11, 18);
  run(w.m, 12);
  for (const g of riders) {
    assert.ok(w.m.get(g.id), 'riders are not timed out');
    assert.ok(g.state === 'riding' || g.state === 'exiting-ride' || g.state === 'waiting');
  }
  assert.ok(w.m.stats.timedOut > 0, 'stranded queue guests timed out');
  for (const e of w.events) if (e.type === 'despawn') assert.equal(e.guest.rideId, null);
  assert.ok(runUntil(w.m, () => w.m.rides.occupancy(r.id) === 0 && w.b.lockReason(r.id) === null, 120));
  assertLedger(w, spentGone(w.events));
});
