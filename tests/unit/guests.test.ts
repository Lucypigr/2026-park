import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createInitialPark } from '../../src/map/parkLayout.ts';
import { GameState } from '../../src/state/GameState.ts';
import { getFacility } from '../../src/build/catalog.ts';
import { accessTiles, type Rotation } from '../../src/build/footprint.ts';
import { ParkBuildings } from '../../src/build/ParkBuildings.ts';
import { RoadNetwork } from '../../src/build/RoadNetwork.ts';
import { GuestManager, type GuestEvent } from '../../src/guests/GuestManager.ts';
import { DEFAULT_GUEST_CONFIG, type GuestConfig } from '../../src/guests/guestConfig.ts';
import type { Guest } from '../../src/guests/Guest.ts';

type XZ = { x: number; z: number };

function world(cfg: Partial<GuestConfig> = {}, seed = 7) {
  const park = createInitialPark();
  const state = new GameState();
  state.credit(500_000);
  const b = new ParkBuildings(park.map, park.entrance, state);
  const net = new RoadNetwork(park.map, park.entrance, b);
  const m = new GuestManager(b, net, park.entrance, { ...DEFAULT_GUEST_CONFIG, ...cfg }, seed);
  b.subscribe(() => {
    net.recompute();
    m.worldChanged();
  });
  const events: GuestEvent[] = [];
  m.subscribe((e) => events.push(e));
  const path = getFacility('stone-path');
  const road = (a: XZ, c: XZ) => assert.ok(b.buildPath(path, a, c).ok, `road ${JSON.stringify(a)}→${JSON.stringify(c)}`);
  const put = (id: string, x: number, z: number, rot: Rotation = 0) => {
    const r = b.place(getFacility(id), x, z, rot);
    assert.ok(r.ok, `place ${id}`);
    return r.ok ? r.placement : (null as never);
  };
  const unroad = (x: number, z: number) => {
    const p = b.occupantAt(x, z);
    assert.ok(p?.def.isPath, `no road at ${x},${z}`);
    b.remove(p!.id);
  };
  return { park, b, net, m, events, road, put, unroad, pf: m.pathfinder };
}

/** 標準測試園區：入口主幹道 + 橫向道路 + 三個設施（皆連通） */
function standardPark(cfg: Partial<GuestConfig> = {}, seed = 7) {
  const w = world(cfg, seed);
  w.road({ x: 15, z: 29 }, { x: 15, z: 18 });
  w.road({ x: 8, z: 18 }, { x: 18, z: 18 });
  const carousel = w.put('carousel', 16, 14, 0); // 入口道路格 (17,18)
  const burger = w.put('burger-shop', 12, 19, 2); // 入口朝北 → (13,18)
  const wheel = w.put('ferris-wheel', 8, 15, 0); // (9,18)
  return { ...w, carousel, burger, wheel };
}

function assertPathValid(pf: GuestManager['pathfinder'], path: readonly XZ[]) {
  for (let i = 0; i < path.length; i++) {
    assert.ok(pf.isWalkable(path[i].x, path[i].z), `tile ${JSON.stringify(path[i])} not road`);
    if (i > 0) assert.equal(Math.abs(path[i].x - path[i - 1].x) + Math.abs(path[i].z - path[i - 1].z), 1, 'must move 4-directionally one tile at a time');
  }
}

/** 遊客只能在道路（或入口閘道外側）上；路線中的下一個道路格必須存在 */
function checkInvariants(m: GuestManager, allowStranded = true) {
  const pf = m.pathfinder;
  for (const g of m.all) {
    // M04／M06：設施內（排隊、登乘、搭乘、離開設施；商店／廁所／長椅的排隊與使用）或剛離開、站在設施邊緣的遊客，
    // 必須位於該設施占地內或入口道路格上（商店排隊位置在入口前的道路格）
    const inside = g.rideId ?? g.svcId ?? g.exitFrom;
    if (inside !== null) {
      const r = m.rides.get(inside) ?? m.services.get(inside);
      assert.ok(r, `guest ${g.id} in unknown facility ${inside}`);
      const p = r!.placement;
      const w = p.rot % 2 === 0 ? p.def.size.w : p.def.size.d;
      const d = p.rot % 2 === 0 ? p.def.size.d : p.def.size.w;
      const e = m.services.get(inside) ? 1.01 : 0.51; // 入口道路格中心 → 設施邊緣的進出段（服務設施含入口前的排隊道路格）
      assert.ok(g.x >= p.x - e && g.x <= p.x + w + e && g.z >= p.z - e && g.z <= p.z + d + e, `guest ${g.id} (${g.state}) outside ride ${p.def.id} at ${g.x.toFixed(2)},${g.z.toFixed(2)}`);
      continue;
    }
    const wp = g.route[g.routeIndex];
    if (wp && wp.tile >= 0 && g.state !== 'waiting') {
      assert.ok(pf.isWalkableIndex(wp.tile), `guest ${g.id} heading into removed road`);
    }
    if (allowStranded && g.state === 'waiting' && g.waitReason === 'stranded') continue;
    const tx = Math.floor(g.x);
    const tz = Math.floor(g.z);
    if (!pf.inBounds(tx, tz)) continue; // 入口閘道外側
    const onRoad = pf.isWalkable(tx, tz);
    // 拆除道路後退回前一格時，可能仍在被拆除格的邊緣
    const backingOut = wp && wp.tile >= 0 && Math.abs(tx + 0.5 - wp.x) + Math.abs(tz + 0.5 - wp.z) <= 1.0001;
    assert.ok(onRoad || backingOut, `guest ${g.id} (${g.state}) off road at ${g.x.toFixed(2)},${g.z.toFixed(2)}`);
  }
}

function run(m: GuestManager, seconds: number, check = true) {
  const step = m.config.fixedStep;
  for (let t = 0; t < seconds - 1e-9; t += step) {
    m.step(step);
    if (check) checkInvariants(m);
  }
}

function runUntil(m: GuestManager, cond: () => boolean, maxSeconds = 120) {
  const step = m.config.fixedStep;
  for (let t = 0; t < maxSeconds; t += step) {
    if (cond()) return true;
    m.step(step);
    checkInvariants(m);
  }
  return cond();
}

const first = (m: GuestManager) => m.all.next().value as Guest;

// ═══════════ A. 尋路 ═══════════

test('A* 直線道路：沿道路逐格前進', () => {
  const { road, pf } = world();
  road({ x: 15, z: 29 }, { x: 15, z: 20 });
  const p = pf.find({ x: 15, z: 29 }, { x: 15, z: 20 })!;
  assert.equal(p.length, 10);
  assertPathValid(pf, p);
});

test('A* L 型道路：經過轉角、不走對角', () => {
  const { road, pf } = world();
  road({ x: 15, z: 29 }, { x: 15, z: 20 });
  road({ x: 15, z: 20 }, { x: 22, z: 20 });
  const p = pf.find({ x: 15, z: 29 }, { x: 22, z: 20 })!;
  assert.equal(p.length, 9 + 7 + 1);
  assert.ok(p.some((t) => t.x === 15 && t.z === 20), 'passes corner');
  assertPathValid(pf, p);
});

test('A* 多條可選路徑：選最短；最短路被拆除後改走另一條', () => {
  const { road, unroad, pf } = world();
  // 兩條平行路線 x=10（短）與 x=4（長），在 z=20 與 z=10 相接
  road({ x: 10, z: 20 }, { x: 10, z: 10 });
  road({ x: 10, z: 20 }, { x: 4, z: 20 });
  road({ x: 4, z: 20 }, { x: 4, z: 10 });
  road({ x: 4, z: 10 }, { x: 10, z: 10 });
  road({ x: 10, z: 10 }, { x: 14, z: 10 });
  let p = pf.find({ x: 10, z: 20 }, { x: 14, z: 10 })!;
  assert.equal(p.length, 10 + 4 + 1);
  assertPathValid(pf, p);
  unroad(10, 15);
  p = pf.find({ x: 10, z: 20 }, { x: 14, z: 10 })!;
  assert.ok(p, 'detour exists');
  assert.equal(p.length, 6 + 10 + 6 + 4 + 1);
  assert.ok(!p.some((t) => t.x === 10 && t.z === 15));
  assertPathValid(pf, p);
});

test('A* 死路與不連通道路：回傳 null，不穿越草地或對角', () => {
  const { road, pf } = world();
  road({ x: 5, z: 5 }, { x: 5, z: 10 }); // 死路
  road({ x: 6, z: 11 }, { x: 10, z: 11 }); // 只與死路端點 (5,10) 對角相鄰
  assert.ok(pf.find({ x: 5, z: 5 }, { x: 5, z: 10 }), 'can walk into dead end');
  assert.equal(pf.find({ x: 5, z: 5 }, { x: 10, z: 11 }), null);
  assert.equal(pf.canReach({ x: 5, z: 10 }, { x: 6, z: 11 }), false, 'diagonal does not connect');
  assert.equal(pf.find({ x: 5, z: 5 }, { x: 20, z: 20 }), null, 'grass target');
});

test('A* 快取：相同查詢命中快取；道路變更後失效', () => {
  const { road, pf } = world();
  road({ x: 15, z: 29 }, { x: 15, z: 20 });
  pf.find({ x: 15, z: 29 }, { x: 15, z: 20 });
  const s = pf.stats.searches;
  pf.find({ x: 15, z: 29 }, { x: 15, z: 20 });
  assert.equal(pf.stats.searches, s);
  assert.ok(pf.stats.cacheHits >= 1);
  road({ x: 16, z: 20 }, { x: 20, z: 20 });
  pf.find({ x: 15, z: 29 }, { x: 15, z: 20 });
  assert.equal(pf.stats.searches, s + 1);
});

test('設施出入口：目標為設施入口所連接的道路格，遊客抵達該格', () => {
  const { m, carousel, events } = standardPark({ visitCountMin: 1, visitCountMax: 1 });
  const t = m.targetOf(carousel)!;
  const a = accessTiles(carousel.def, carousel.x, carousel.z, carousel.rot).find((x) => x.kind === 'entrance')!;
  assert.deepEqual(t.tile, a.tile);
  assert.deepEqual(t.tile, { x: 17, z: 18 });
  // 抵達當下記錄位置（遊客物件之後會繼續移動）
  const arrivals: { at: XZ; target: XZ }[] = [];
  m.subscribe((e) => {
    if (e.type === 'arrive') arrivals.push({ at: { x: Math.floor(e.guest.x), z: Math.floor(e.guest.z) }, target: m.targetOf(e.placement)!.tile });
  });
  m.setSpawning(true);
  run(m, 30);
  assert.ok(arrivals.length > 0 && events.length > 0);
  for (const a of arrivals) assert.deepEqual(a.at, a.target);
});

// ═══════════ B. 遊客 ═══════════

test('空園區、未連通設施：不生成遊客', () => {
  const w = world();
  w.m.setSpawning(true);
  run(w.m, 20);
  assert.equal(w.m.count, 0);
  w.road({ x: 15, z: 29 }, { x: 15, z: 20 });
  run(w.m, 10);
  assert.equal(w.m.count, 0, 'roads only');
  w.put('carousel', 4, 4, 0); // 入口未接道路
  run(w.m, 10);
  assert.equal(w.m.count, 0, 'facility not connected');
  assert.equal(w.m.canSpawn(), false);
  assert.equal(w.m.stats.spawned, 0);
});

test('測試模式關閉時不生成；開啟後每 2 秒生成一位', () => {
  const { m } = standardPark({ visitMin: 100, visitMax: 100 });
  run(m, 10);
  assert.equal(m.count, 0);
  m.setSpawning(true);
  run(m, 10.01);
  assert.equal(m.stats.spawned, 5);
});

test('正常流程：入園 → 參觀 2–4 個設施（不重複）→ 沿道路返回入口離園並移除', () => {
  const { m, events } = standardPark();
  m.setSpawning(true);
  run(m, 180);
  m.setSpawning(false);
  assert.ok(runUntil(m, () => m.count === 0, 240), 'all guests leave');
  const left = events.filter((e) => e.type === 'despawn' && e.reason === 'left');
  assert.equal(left.length, m.stats.spawned);
  assert.ok(m.stats.spawned >= 25);
  const states = new Set<string>();
  for (const e of events) if (e.type === 'despawn') states.add(e.guest.state);
  assert.deepEqual([...states], ['leaving']);
  for (const e of left) {
    const g = e.guest;
    assert.equal(new Set(g.visited).size, g.visited.length, 'no repeated facility');
    assert.ok(g.visited.length <= g.visitGoal);
    assert.ok(g.visitGoal >= 2 && g.visitGoal <= 4);
  }
  // 測試模式期間完成的遊客應參觀滿 min(目標, 可參觀設施數)
  const full = left.filter((e) => e.guest.visited.length === Math.min(e.guest.visitGoal, 3));
  assert.ok(full.length >= 5, `completed visitors: ${full.length}`);
});

test('遊客數量上限', () => {
  const { m } = standardPark({ maxGuests: 6, visitMin: 1000, visitMax: 1000 });
  m.setSpawning(true);
  run(m, 60, false);
  assert.equal(m.count, 6);
  assert.equal(m.stats.spawned, 6);
});

test('移動速度與影格率無關（固定步長）', () => {
  const a = standardPark({}, 3);
  const b = standardPark({}, 3);
  a.m.setSpawning(true);
  b.m.setSpawning(true);
  for (let i = 0; i < 600; i++) a.m.advance(1 / 60);
  for (let i = 0; i < 100; i++) b.m.advance(0.1);
  assert.ok(Math.abs(a.m.time - b.m.time) < a.m.config.fixedStep * 1.5);
  const ga = [...a.m.all];
  const gb = [...b.m.all];
  assert.equal(ga.length, gb.length);
  for (let i = 0; i < ga.length; i++) assert.ok(Math.hypot(ga[i].x - gb[i].x, ga[i].z - gb[i].z) < 0.1);
  // 速度在 1.2–1.8 格／秒
  for (const g of ga) assert.ok(g.speed >= 1.2 && g.speed <= 1.8);
});

test('返回前景時不瞬間追趕：單次大 dt 只推進有限步數', () => {
  const { m } = standardPark();
  m.setSpawning(true);
  m.advance(3600);
  assert.ok(m.time <= m.config.fixedStep * m.config.maxStepsPerFrame + 1e-9);
  assert.ok(m.count <= 1);
});

test('目標設施被拆除：重新選擇目標，不會抵達已拆除的設施', () => {
  const { m, b, carousel, events } = standardPark({ rideWeight: 1000 });
  m.setSpawning(true);
  assert.ok(runUntil(m, () => [...m.all].some((g) => g.state === 'walking' && g.targetId === carousel.id)));
  const g = [...m.all].find((x) => x.state === 'walking' && x.targetId === carousel.id)!;
  b.remove(carousel.id);
  run(m, 1);
  assert.notEqual(g.targetId, carousel.id);
  run(m, 20);
  assert.ok(!events.some((e) => e.type === 'arrive' && e.placement.id === carousel.id && e.guest.id === g.id));
});

test('目標設施被移動：改走新入口或改選其他設施', () => {
  const { m, b, carousel, road } = standardPark({ rideWeight: 1000 });
  road({ x: 18, z: 18 }, { x: 24, z: 18 });
  m.setSpawning(true);
  assert.ok(runUntil(m, () => [...m.all].some((g) => g.state === 'walking' && g.targetId === carousel.id)));
  const g = [...m.all].find((x) => x.state === 'walking' && x.targetId === carousel.id)!;
  assert.ok(b.move(carousel.id, 20, 14, 0).ok); // 新入口 (21,18)
  run(m, 1);
  if (g.targetId === carousel.id) assert.deepEqual(g.targetTile, { x: 21, z: 18 });
  // M04：遊樂設施改為排隊；排隊位置在新位置的設施內
  assert.ok(runUntil(m, () => g.state === 'queuing' || !m.get(g.id), 30));
  if (g.state === 'queuing') assert.ok(g.rideId === carousel.id && g.x >= 20 && g.x <= 24 && g.z >= 14 && g.z <= 18.5, `${g.x},${g.z}`);
});

test('行進途中道路被拆除：不走進已拆除的道路，改為返回入口', () => {
  const { m, unroad } = standardPark();
  m.setSpawning(true);
  assert.ok(runUntil(m, () => [...m.all].some((g) => g.state === 'walking' && g.z > 22 && g.z < 24)));
  const g = [...m.all].find((x) => x.state === 'walking' && x.z > 22 && x.z < 24)!;
  unroad(15, 21);
  let minZ = g.z;
  run(m, 0.2);
  assert.equal(g.state, 'leaving', 'no reachable facility → leave');
  assert.ok(runUntil(m, () => ((minZ = Math.min(minZ, g.z)), !m.get(g.id)), 30), 'guest exits');
  assert.ok(minZ >= 21.5, `never entered the removed tile (min z ${minZ.toFixed(2)})`);
});

test('多條路徑：主路被拆除時改走繞道並抵達', () => {
  const { m, road, unroad, carousel, events } = standardPark({ rideWeight: 1000 });
  // 繞道：x=21 從 z=29 經 z=21 回到主幹道
  road({ x: 16, z: 29 }, { x: 21, z: 29 });
  road({ x: 21, z: 29 }, { x: 21, z: 21 });
  road({ x: 21, z: 21 }, { x: 16, z: 21 });
  m.setSpawning(true);
  assert.ok(runUntil(m, () => [...m.all].some((g) => g.state === 'walking' && g.targetId === carousel.id && g.z > 24)));
  const g = [...m.all].find((x) => x.state === 'walking' && x.targetId === carousel.id && x.z > 24)!;
  unroad(15, 23);
  run(m, 0.2);
  assert.equal(g.state, 'walking');
  assert.equal(g.targetId, carousel.id);
  assert.ok(g.route.some((w) => Math.floor(w.x) === 21), 'detour via x=21');
  assert.ok(runUntil(m, () => events.some((e) => e.type === 'arrive' && e.guest.id === g.id), 40));
});

test('無有效路徑：等待（不穿越草地）；道路修復後重新尋路並離園', () => {
  const { m, road, unroad } = standardPark({ visitMin: 1, visitMax: 1 });
  m.setSpawning(true);
  run(m, 16);
  m.setSpawning(false);
  const inside = [...m.all].filter((g) => g.z < 20 && g.state !== 'entering');
  assert.ok(inside.length > 0);
  unroad(15, 25);
  run(m, 3);
  const waiting = inside.filter((g) => m.get(g.id) && g.state === 'waiting');
  assert.ok(waiting.length > 0, 'cut-off guests wait');
  for (const g of waiting) assert.equal(g.waitPurpose, 'leave');
  // 等待期間不重複尋路
  const s = m.pathfinder.stats.searches;
  run(m, 5);
  assert.equal(m.pathfinder.stats.searches, s, 'no repeated path searches while waiting');
  road({ x: 15, z: 25 }, { x: 15, z: 25 });
  assert.ok(runUntil(m, () => m.count === 0, 60), 'all leave after repair');
  assert.equal(m.stats.timedOut, 0);
});

test('長時間無法恢復：超時清除，不永久卡死', () => {
  const { m, unroad } = standardPark({ visitMin: 1, visitMax: 1, waitTimeout: 10 });
  m.setSpawning(true);
  run(m, 16);
  m.setSpawning(false);
  unroad(15, 25);
  run(m, 3);
  const n = [...m.all].filter((g) => g.state === 'waiting').length;
  assert.ok(n > 0);
  assert.ok(runUntil(m, () => m.count === 0, 80));
  assert.ok(m.stats.timedOut >= n, `${m.stats.timedOut} < ${n}`);
});

test('遊客所在道路被拆除：原地停下等待；修復後恢復；被建築占用則清除', () => {
  // M06：漢堡店為營運中的商店（排隊位置在入口前的道路格）；讓遊客入園時就很餓，遊樂設施停止營運
  const { m, b, road, unroad, put, burger, carousel, wheel } = standardPark();
  m.subscribe((e) => {
    if (e.type === 'spawn') e.guest.needs.hunger = 10;
  });
  m.setRideOpen(carousel.id, false);
  m.setRideOpen(wheel.id, false);
  m.setSpawning(true);
  const atShop = (x: Guest) => x.svcId === burger.id && x.state === 'service-queue';
  assert.ok(runUntil(m, () => [...m.all].some(atShop)));
  const g = [...m.all].find(atShop)!;
  // 排隊位置已站定
  run(m, 1);
  const pos = { x: g.x, z: g.z };
  unroad(13, 18);
  run(m, 1);
  assert.equal(g.state, 'waiting');
  assert.equal(g.waitReason, 'stranded');
  assert.equal(g.svcId, null, 'queue released, no purchase');
  run(m, 2);
  assert.ok(Math.hypot(g.x - pos.x, g.z - pos.z) < 0.15, 'stays in place');
  road({ x: 13, z: 18 }, { x: 13, z: 18 });
  run(m, 1);
  assert.notEqual(g.state, 'waiting');
  // 再次受困後，原地被建造景觀樹 → 清除
  assert.ok(runUntil(m, () => [...m.all].some(atShop)));
  const h = [...m.all].find(atShop)!;
  unroad(13, 18);
  run(m, 1);
  assert.equal(h.state, 'waiting');
  put('park-tree', 13, 18);
  run(m, 1);
  assert.equal(m.get(h.id), undefined);
  assert.ok(m.stats.blocked >= 1);
  void b;
});

test('關閉測試模式：停止生成，園內遊客正常離園', () => {
  const { m } = standardPark();
  m.setSpawning(true);
  run(m, 20);
  const n = m.stats.spawned;
  assert.ok(m.count > 0);
  m.setSpawning(false);
  // 排隊者退出隊伍（離開設施）；已登乘者完成本輪
  for (const g of m.all) assert.ok(['leaving', 'visiting', 'entering', 'waiting', 'exiting-ride', 'boarding', 'riding'].includes(g.state), g.state);
  assert.ok(runUntil(m, () => m.count === 0, 200));
  assert.equal(m.stats.spawned, n, 'no new spawns');
  assert.equal(m.stats.left, n);
});

test('遊客入園離園不影響資金', () => {
  const park = createInitialPark();
  const state = new GameState();
  const b = new ParkBuildings(park.map, park.entrance, state);
  const net = new RoadNetwork(park.map, park.entrance, b);
  const m = new GuestManager(b, net, park.entrance);
  b.subscribe(() => {
    net.recompute();
    m.worldChanged();
  });
  assert.ok(b.buildPath(getFacility('stone-path'), { x: 15, z: 29 }, { x: 15, z: 18 }).ok);
  assert.ok(b.place(getFacility('restroom'), 15, 16, 0).ok); // 入口 (15,18)
  const money = state.money;
  m.setSpawning(true);
  m.simulate(40);
  m.setSpawning(false);
  m.simulate(60);
  assert.equal(state.money, money);
  assert.ok(m.stats.left > 0);
});

test('道路變更時依預算分批檢查，不在單一步驟重算所有遊客', () => {
  const { m, road } = standardPark({ visitMin: 1000, visitMax: 1000, maxGuests: 50, spawnInterval: 0.2 });
  m.setSpawning(true);
  run(m, 15, false);
  assert.ok(m.count >= 40);
  const before = m.stats.rechecks;
  road({ x: 2, z: 2 }, { x: 2, z: 2 });
  m.step(m.config.fixedStep);
  assert.ok(m.stats.rechecks - before <= m.config.recheckBudget);
  for (let i = 0; i < 10; i++) m.step(m.config.fixedStep);
  assert.ok(m.stats.rechecks - before >= m.count);
});

test('50 位遊客長時間模擬：不越界、狀態合法、資料隨離園釋放', () => {
  const { m, road, put } = standardPark({ spawnInterval: 0.3 }, 11);
  road({ x: 18, z: 18 }, { x: 26, z: 18 });
  road({ x: 26, z: 18 }, { x: 26, z: 26 });
  put('pirate-ship', 21, 15, 0); // (22,18)
  put('drink-shop', 27, 22, 1); // 入口朝西 → (26,23)
  m.setSpawning(true);
  run(m, 120);
  assert.ok(m.count <= 50);
  assert.ok(m.stats.spawned > 50);
  m.setSpawning(false);
  assert.ok(runUntil(m, () => m.count === 0, 200));
  assert.equal(m.stats.left + m.stats.timedOut + m.stats.blocked, m.stats.spawned);
  assert.equal(m.stats.timedOut, 0);
});
