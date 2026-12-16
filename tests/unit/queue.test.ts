import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createInitialPark } from '../../src/map/parkLayout.ts';
import { GameState } from '../../src/state/GameState.ts';
import { Finance } from '../../src/economy/Finance.ts';
import { FACILITIES, getFacility } from '../../src/build/catalog.ts';
import { ParkBuildings, type Placement } from '../../src/build/ParkBuildings.ts';
import { RoadNetwork } from '../../src/build/RoadNetwork.ts';
import { accessTiles } from '../../src/build/footprint.ts';
import { QUEUE_RULES, queueCapacity, traceQueue } from '../../src/build/queuePaths.ts';
import { GuestManager, type GuestEvent } from '../../src/guests/GuestManager.ts';
import { DEFAULT_GUEST_CONFIG } from '../../src/guests/guestConfig.ts';
import type { Guest } from '../../src/guests/Guest.ts';

/**
 * M11 專用排隊道路：路線規則、容量、FIFO、15 種遊樂設施的入口／出口、
 * 路線失效停止接收新遊客、占用格不得拆除、停止營運／故障的終止條件。
 */

const QUEUE = getFacility('queue-path');
const ROAD = getFacility('stone-path');
const H = 1 / 30;

/** 道路：入口 (15,29) → (15,23)，z=23 東西向道路 x 0..31 */
function base(opts: { seed?: number; maxGuests?: number } = {}) {
  const layout = createInitialPark();
  const state = new GameState();
  state.credit(800_000);
  const fin = new Finance(state, { ledgerDay: 1, minute: 540 });
  const b = new ParkBuildings(layout.map, layout.entrance, fin);
  const net = new RoadNetwork(layout.map, layout.entrance, b);
  const m = new GuestManager(b, net, layout.entrance, { ...DEFAULT_GUEST_CONFIG, spawnInterval: 1.2, maxGuests: opts.maxGuests ?? 50 }, opts.seed ?? 5);
  b.subscribe(() => {
    net.recompute();
    m.worldChanged();
  });
  const events: GuestEvent[] = [];
  m.subscribe((e) => events.push(e));
  assert.ok(b.buildPath(ROAD, { x: 15, z: 29 }, { x: 15, z: 23 }).ok);
  assert.ok(b.buildPath(ROAD, { x: 0, z: 23 }, { x: 31, z: 23 }).ok);
  return { b, net, m, state, fin, events, map: layout.map };
}

type World = ReturnType<typeof base>;

/**
 * 在 x0 放置遊樂設施（入口朝南、最下排 z=19），隊首 (x0,20)，直線排隊道路到 z=22（尾端接 z=23 公共道路）；
 * 出口外側以公共道路接到 z=23。
 */
function rideWithQueue(w: World, id: string, x0 = 2, queue: 'straight' | 'serpentine' = 'straight'): Placement {
  const def = getFacility(id);
  const r = w.b.place(def, x0, 20 - def.size.d, 0);
  assert.ok(r.ok, `${id}: ${!r.ok && r.reason}`);
  const p = r.placement;
  const head = w.b.queueHead(p.id)!;
  assert.equal(head.z, 20);
  const hx = head.x;
  if (queue === 'straight') {
    const q = w.b.buildPath(QUEUE, { x: hx, z: 20 }, { x: hx, z: 22 });
    assert.ok(q.ok && q.built === 3, `${id} queue ${q.reason}`);
  } else {
    // 蛇形（向西再折返）：(hx,20)→(hx-2,20)→(hx-2,22)→(hx,22)，尾端接公共道路
    const cells = [
      [hx, 20], [hx - 1, 20], [hx - 2, 20], [hx - 2, 21], [hx - 2, 22], [hx - 1, 22], [hx, 22],
    ];
    for (const [x, z] of cells) {
      const q = w.b.place(QUEUE, x!, z!, 0);
      assert.ok(q.ok, `${id} serpentine ${x},${z}: ${!q.ok && q.reason}`);
    }
  }
  // 出口道路（出口外側接到 z=23 公共道路）
  const ex = exitOf(p);
  assert.ok(w.b.buildPath(ROAD, { x: ex.x, z: 20 }, { x: ex.x, z: 22 }).ok);
  return p;
}

function exitOf(p: Placement): { x: number; z: number } {
  return accessTiles(p.def, p.x, p.z, p.rot).find((a) => a.kind === 'exit')!.tile;
}

function run(w: World, seconds: number, each?: () => void): void {
  for (let t = 0; t < seconds - 1e-9; t += H) {
    w.m.step(H);
    each?.();
  }
}

test('路線規則：隊首在設施入口外側、逐格連續、不能分岔／循環／共用；$75／格、拆除退 50%；排隊道路不是公共道路', () => {
  const w = base();
  const def = getFacility('coffee-cups');
  const p = w.b.place(def, 2, 17, 0);
  assert.ok(p.ok);
  const id = p.placement.id;
  assert.deepEqual(w.b.queueHead(id), { x: 2, z: 20 });
  // 不在入口外側、也沒有接在排隊道路上：拒絕
  const lone = w.b.check(QUEUE, 12, 21, 0);
  assert.equal(lone.ok, false);
  assert.match(lone.reason!, /入口外側|排隊道路/);
  const lone2 = w.b.place(QUEUE, 12, 21, 0);
  assert.equal(lone2.ok, false);
  // 第一格必須是隊首
  const money = w.state.money;
  const h = w.b.place(QUEUE, 2, 20, 0);
  assert.ok(h.ok);
  assert.equal(h.placement.link, id, '自動推斷所屬設施');
  assert.equal(w.state.money, money - 75);
  // 繼續延伸（轉彎）
  assert.ok(w.b.place(QUEUE, 2, 21, 0).ok);
  assert.ok(w.b.place(QUEUE, 3, 21, 0).ok);
  // 分岔：(2,22) 與 (3,21) 同時接在 (2,21) → 拒絕
  const branch = w.b.check(QUEUE, 2, 22, 0, { link: id });
  assert.equal(branch.ok, false);
  assert.match(branch.reason!, /分岔/);
  // 回頭形成循環：(3,20) 與隊首 (2,20) 相鄰 → 拒絕
  const loop = w.b.check(QUEUE, 3, 20, 0, { link: id });
  assert.equal(loop.ok, false);
  assert.match(loop.reason!, /循環|分岔/);
  // 不連續：跳格
  const gap = w.b.check(QUEUE, 6, 21, 0, { link: id });
  assert.equal(gap.ok, false);
  assert.match(gap.reason!, /連續|入口外側/);
  assert.ok(w.b.place(QUEUE, 4, 21, 0).ok);
  assert.ok(w.b.place(QUEUE, 4, 20, 0).ok);
  // 不能共用：(5,20) 是第二座設施的隊首，同時與第一座設施的尾端 (4,20) 相鄰 → 沒有指定時無法判斷所屬
  const p2 = w.b.place(getFacility('coffee-cups'), 5, 17, 0);
  assert.ok(p2.ok);
  assert.deepEqual(w.b.queueHead(p2.placement.id), { x: 5, z: 20 });
  assert.equal(w.b.queueOwnerFor(5, 20), null);
  // 接在第一座設施的尾端會碰到第二座設施的入口：不屬於第一座設施的路線（入口格只屬於自己的設施）
  // 指定第二座設施後鋪設：兩條路線各自追蹤，不共用格子
  assert.ok(w.b.place(QUEUE, 5, 20, 0, { link: p2.placement.id }).ok);
  for (const q of w.b.queueTilesOf(id)) assert.equal(q.link, id);
  assert.equal(w.b.queueTilesOf(p2.placement.id).length, 1);
  const t1 = w.b.queueTraceFor(id, () => false)!;
  assert.deepEqual(t1.tiles.map((t) => `${t.x},${t.z}`), ['2,20', '2,21', '3,21', '4,21', '4,20']);
  // 排隊道路不是公共道路：遊客／員工的道路網不包含
  assert.equal(w.net.isWalkable(2, 20), false);
  assert.equal(w.b.isPath(2, 20), false);
  // 不能移動
  const q0 = w.b.queueTilesOf(id)[0]!;
  assert.equal(w.b.move(q0.id, 12, 21, 0).ok, false);
  // 拆除單格退 50%
  const before = w.state.money;
  const last = w.b.queueTilesOf(id).at(-1)!;
  assert.ok(w.b.remove(last.id).ok);
  assert.equal(w.state.money, before + 37, '50% 退款（與其他建築相同，無條件捨去到整數）');
  // 拆除遊樂設施：所屬排隊道路一併拆除並各退 50%
  const tiles = w.b.queueTilesOf(id).length;
  const m2 = w.state.money;
  assert.ok(w.b.remove(id).ok);
  assert.equal(w.b.queueTilesOf(id).length, 0);
  assert.equal(w.state.money, m2 + def.cost * 0.5 + tiles * 37);
  assert.equal(w.b.queueTilesOf(p2.placement.id).length, 1, '其他設施的排隊道路不受影響');
});

test('容量：格數 × 2，受設施專用排隊上限與園區容量限制；集中在 QUEUE_RULES', () => {
  assert.equal(QUEUE_RULES.perTile, 2);
  assert.deepEqual(queueCapacity(3, 100), { capacity: 6, byLength: 6, rideMax: QUEUE_RULES.maxQueue, parkMax: 100, limit: 'length' });
  assert.equal(queueCapacity(30, 100).capacity, QUEUE_RULES.maxQueue);
  assert.equal(queueCapacity(30, 100).limit, 'ride');
  assert.equal(queueCapacity(30, 12).capacity, 12);
  assert.equal(queueCapacity(30, 12).limit, 'park');
  // 路線分析
  const t = traceQueue(1, { x: 0, z: 0 }, [{ x: 0, z: 0 }, { x: 0, z: 1 }], (x, z) => x === 0 && z === 2);
  assert.ok(t.ok);
  assert.deepEqual(t.road, { x: 0, z: 2 });
  const noRoad = traceQueue(1, { x: 0, z: 0 }, [{ x: 0, z: 0 }], () => false);
  assert.equal(noRoad.ok, false);
  assert.match(noRoad.reason!, /公共道路/);
  // 實際設施：3 格 → 6 人
  const w = base();
  const p = rideWithQueue(w, 'carousel');
  const r = w.m.rides.get(p.id)!;
  assert.ok(r.qtrace?.ok);
  assert.equal(w.m.rides.queueCap(r), 6);
  // 簡易排隊（沒有排隊道路）沿用設施的排隊上限
  const s = w.b.place(getFacility('coffee-cups'), 10, 20, 0);
  assert.ok(s.ok);
  const sr = w.m.rides.get(s.placement.id)!;
  assert.equal(sr.qtrace, null);
  assert.equal(w.m.rides.queueCap(sr), sr.spec.queueMax);
});

test('營運：15 種遊樂設施（含 4 座雲霄飛車）以專用排隊道路 FIFO 排隊、不超過容量、由出口離開到公共道路；排隊中只站在排隊道路或設施內', () => {
  const rides = FACILITIES.filter((f) => f.category === 'ride');
  assert.equal(rides.length, 15);
  for (const def of rides) {
    const w = base({ seed: 7 });
    const p = rideWithQueue(w, def.id);
    const r = w.m.rides.get(p.id)!;
    if (r.coaster) {
      assert.ok(w.m.testCoaster(p.id).ok, def.id);
      run(w, 60);
      assert.equal(r.coaster.tested, true, `${def.id} 測試通過`);
    }
    const cap = w.m.rides.queueCap(r);
    const queueTiles = new Set(w.b.queueTilesOf(p.id).map((q) => `${q.x},${q.z}`));
    const exitTile = exitOf(p);
    const joinOrder: number[] = [];
    const boardOrder: number[] = [];
    const exits: { x: number; z: number }[] = [];
    let maxQ = 0;
    const off = w.m.subscribe((e) => {
      if (e.type === 'ride-end' && e.placement.id === p.id) ended.push(e.guest);
    });
    const known = new Set<Guest>();
    const ended: Guest[] = [];
    w.m.setSpawning(true);
    run(w, 420, () => {
      // 完成搭乘的遊客交回出口外側的道路格
      for (const g of ended.splice(0)) exits.push(w.map.coord(g.tile));
      maxQ = Math.max(maxQ, r.queue.length);
      for (const g of r.queue) {
        if (!known.has(g)) {
          known.add(g);
          joinOrder.push(g.id);
        }
        // 已在隊伍上的遊客只站在排隊道路或設施占地內
        if (g.routeIndex >= g.route.length) {
          const k = `${Math.floor(g.x)},${Math.floor(g.z)}`;
          const inside = g.x >= p.x && g.x < p.x + def.size.w + 1e-9 && g.z >= p.z && g.z <= p.z + def.size.d + 1e-9;
          assert.ok(queueTiles.has(k) || inside, `${def.id} 排隊位置 ${g.x.toFixed(2)},${g.z.toFixed(2)}`);
        }
      }
      for (const g of r.boarders) if (!boardOrder.includes(g.id)) boardOrder.push(g.id);
      for (const g of r.seats) if (g && !boardOrder.includes(g.id)) boardOrder.push(g.id);
    });
    off();
    assert.ok(maxQ <= cap, `${def.id} 隊伍 ${maxQ} ≤ 容量 ${cap}`);
    assert.ok(r.runs >= 2, `${def.id} 運轉 ${r.runs}`);
    assert.ok(exits.length >= 2, `${def.id} 完成搭乘 ${exits.length}`);
    // FIFO：登乘順序是加入隊伍順序的子序列（中途離開者除外）
    const joinedBoarders = boardOrder.filter((id) => joinOrder.includes(id));
    const idx = joinedBoarders.map((id) => joinOrder.indexOf(id));
    for (let i = 1; i < idx.length; i++) assert.ok(idx[i]! > idx[i - 1]!, `${def.id} FIFO`);
    // 完成搭乘後在出口外側的公共道路
    for (const e of exits) assert.deepEqual(e, exitTile, `${def.id} 由出口離開`);
  }
});

test('蛇形排隊：轉彎路線的遊客沿路線前進；遊客與員工不會把排隊道路當捷徑', () => {
  const w = base({ seed: 3 });
  const p = rideWithQueue(w, 'carousel', 2, 'serpentine');
  const r = w.m.rides.get(p.id)!;
  assert.ok(r.qtrace?.ok);
  assert.equal(r.qtrace!.tiles.length, 7);
  assert.equal(w.m.rides.queueCap(r), 14);
  const queueTiles = new Set(w.b.queueTilesOf(p.id).map((q) => `${q.x},${q.z}`));
  w.m.setSpawning(true);
  run(w, 300, () => {
    for (const g of w.m.all) {
      if (g.rideId !== null) continue;
      // 不在設施內的遊客絕不站在排隊道路上
      assert.ok(!queueTiles.has(`${Math.floor(g.x)},${Math.floor(g.z)}`) || g.state === 'exiting-ride', `guest ${g.id} ${g.state} on queue`);
    }
  });
  assert.ok(r.runs >= 2);
});

test('路線失效：尾端道路被拆除 → 停止接收新遊客並顯示原因，不會自動改回簡易排隊；已排隊者照常登乘；修復後恢復', () => {
  const w = base({ seed: 11 });
  const p = rideWithQueue(w, 'coffee-cups');
  const r = w.m.rides.get(p.id)!;
  w.m.setSpawning(true);
  run(w, 200);
  assert.ok(r.served > 0);
  // 拆除尾端 (2,22) 下方 (2,23) 的公共道路 → 尾端不再接公共道路（出口道路在 x=4，仍連通）
  const road = w.b.occupantAt(2, 23)!;
  const queued = r.queue.length;
  assert.ok(w.b.remove(road.id).ok);
  assert.equal(w.m.rides.hasQueuePath(p.id), true, '仍是專用排隊模式');
  assert.equal(r.qtrace!.ok, false);
  assert.match(r.qtrace!.reason!, /公共道路/);
  const fake = [...w.m.all][0];
  if (fake) assert.equal(w.m.rides.unavailable(p.id, fake), 'disconnected');
  assert.equal(w.m.targetOf(p), null, '遊客無法前往');
  // 已排隊者沒有被趕走（出口仍連通）
  assert.equal(r.queue.length, queued);
  const served = r.served;
  run(w, 120);
  assert.ok(r.served >= served);
  // 修復道路
  assert.ok(w.b.buildPath(ROAD, { x: 2, z: 23 }, { x: 2, z: 23 }).ok);
  assert.ok(r.qtrace!.ok);
  assert.deepEqual(w.m.targetOf(p)?.tile, { x: 2, z: 23 });
});

test('占用的排隊格不得拆除；隊伍清空後可以拆除；拆除後若沒有任何排隊道路才回到簡易排隊（玩家明確操作）', () => {
  const w = base({ seed: 13 });
  const p = rideWithQueue(w, 'carousel');
  const r = w.m.rides.get(p.id)!;
  w.m.setSpawning(true);
  let blocked = false;
  run(w, 300, () => {
    if (blocked || r.queue.length < 2) return;
    const tail = w.b.queueTilesOf(p.id).find((q) => q.z === 22)!;
    const res = w.b.remove(tail.id);
    assert.equal(res.ok, false);
    assert.match(res.reason!, /排隊道路上仍有/);
    blocked = true;
  });
  assert.ok(blocked, '曾出現隊伍');
  w.m.setSpawning(false);
  w.m.setRideOpen(p.id, false);
  run(w, 120);
  assert.equal(w.m.rides.occupancy(p.id), 0);
  for (const q of [...w.b.queueTilesOf(p.id)].reverse()) assert.ok(w.b.remove(q.id).ok);
  assert.equal(w.m.rides.hasQueuePath(p.id), false);
});

test('停止營運／故障：排隊者經排隊道路回到公共道路（每段等待都有終止）；已付款乘客完成本輪', () => {
  for (const mode of ['closed', 'broken'] as const) {
    const w = base({ seed: 17 });
    const p = rideWithQueue(w, 'pirate-ship');
    const r = w.m.rides.get(p.id)!;
    w.m.setSpawning(true);
    run(w, 400, () => undefined);
    let t = 0;
    while (!(r.phase === 'running' && r.queue.length >= 2) && t < 600) {
      w.m.step(H);
      t += H;
    }
    assert.equal(r.phase, 'running', mode);
    const paid = w.fin.countOf('ride-fare');
    if (mode === 'closed') w.m.setRideOpen(p.id, false);
    else {
      r.broken = true;
      w.m.worldChanged();
    }
    const left: string[] = [];
    const off = w.m.subscribe((e) => {
      if (e.type === 'leave-ride' && e.placement.id === p.id) left.push(e.reason);
    });
    w.m.setSpawning(false);
    run(w, 120);
    off();
    assert.equal(r.queue.length, 0, `${mode} 隊伍清空`);
    assert.ok(left.length >= 1, `${mode} 排隊者離開`);
    assert.equal(w.fin.countOf('ride-fare'), paid, `${mode} 不再收費`);
    assert.equal(r.boarders.length + r.exiting.size, 0, `${mode} 沒有遊客卡在設施內`);
    // 離開的遊客都回到道路
    for (const g of w.m.all) assert.notEqual(g.rideId, p.id);
  }
});

test('排隊中出現迫切需求或嚴重暈眩：離開隊伍（不付款），改去處理需求', () => {
  const w = base({ seed: 19 });
  const p = rideWithQueue(w, 'carousel');
  const r = w.m.rides.get(p.id)!;
  w.m.setSpawning(true);
  let t = 0;
  while (r.queue.filter((g) => g.routeIndex >= g.route.length).length < 2 && t < 400) {
    w.m.step(H);
    t += H;
  }
  const g = r.queue.find((x) => x.routeIndex >= x.route.length)!;
  assert.ok(g);
  const fares = w.fin.countOf('ride-fare');
  const reasons: string[] = [];
  w.m.subscribe((e) => {
    if (e.type === 'leave-ride' && e.guest === g) reasons.push(e.reason);
  });
  g.nausea = 95;
  run(w, 2);
  assert.ok(!r.queue.includes(g), '離開隊伍');
  assert.deepEqual(reasons, ['urgent']);
  assert.ok(w.fin.countOf('ride-fare') >= fares);
  assert.ok(!w.events.some((e) => e.type === 'fare' && e.guest === g));
});

test('存檔：排隊道路保存所屬設施（link），讀檔還原路線；分岔、所屬設施不存在、一般建築帶 link 都拒絕', async () => {
  const w = base();
  const p = rideWithQueue(w, 'carousel');
  const data = [...w.b.all].map((q) => ({ id: q.id, def: q.def, x: q.x, z: q.z, rot: q.rot, paid: q.paid, ...(q.link !== undefined ? { link: q.link } : {}) }));
  const layout = createInitialPark();
  const fin = new Finance(new GameState(), { ledgerDay: 1, minute: 540 });
  const b2 = new ParkBuildings(layout.map, layout.entrance, fin);
  const next = Math.max(...data.map((d) => d.id)) + 1;
  assert.ok(b2.restore(data, next).ok);
  assert.equal(b2.queueTilesOf(p.id).length, 3);
  const tr = b2.queueTraceFor(p.id, (x, z) => b2.isPath(x, z));
  assert.ok(tr?.ok);
  // 分岔
  const branch = [...data, { id: next, def: QUEUE, x: 3, z: 21, rot: 0 as const, paid: 75, link: p.id }];
  const rb = b2.restore(branch, next + 1);
  assert.equal(rb.ok, false);
  // 所屬設施不存在
  const orphan = data.filter((d) => d.id !== p.id && !(d.def.queue === undefined && d.x >= 2 && d.x <= 5 && d.z >= 16 && d.z <= 19));
  assert.equal(b2.restore(orphan, next).ok, false);
  // 一般建築帶 link
  const wrong = data.map((d) => (d.def.id === 'stone-path' ? { ...d, link: p.id } : d));
  assert.equal(b2.restore(wrong, next).ok, false);
  // 排隊道路缺 link
  const missing = data.map((d) => (d.def.queue ? { ...d, link: undefined } : d));
  assert.equal(b2.restore(missing as never, next).ok, false);
});
