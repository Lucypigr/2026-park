import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createInitialPark } from '../../src/map/parkLayout.ts';
import { GameState } from '../../src/state/GameState.ts';
import { Finance } from '../../src/economy/Finance.ts';
import { getFacility } from '../../src/build/catalog.ts';
import { ParkBuildings } from '../../src/build/ParkBuildings.ts';
import { RoadNetwork } from '../../src/build/RoadNetwork.ts';
import { GuestManager } from '../../src/guests/GuestManager.ts';
import { DEFAULT_GUEST_CONFIG } from '../../src/guests/guestConfig.ts';
import { HeatmapStats, SAMPLE_INTERVAL, type HeatInput } from '../../src/economy/HeatmapStats.ts';
import { HeatmapView } from '../../src/world/HeatmapView.ts';

/**
 * M11 熱區圖：固定模擬時間取樣（每 2 秒）、只讀（開關不改變模擬、時間或資金）、
 * 視圖只在新取樣或切換模式時重寫貼圖（不逐影格重建）。
 */

const H = 1 / 30;

function park(seed: number) {
  const layout = createInitialPark();
  const state = new GameState();
  state.credit(200_000);
  const fin = new Finance(state, { ledgerDay: 1, minute: 540 });
  const b = new ParkBuildings(layout.map, layout.entrance, fin);
  const net = new RoadNetwork(layout.map, layout.entrance, b);
  const m = new GuestManager(b, net, layout.entrance, { ...DEFAULT_GUEST_CONFIG, spawnInterval: 1.5, maxGuests: 50 }, seed);
  b.subscribe(() => {
    net.recompute();
    m.worldChanged();
  });
  const path = getFacility('stone-path');
  assert.ok(b.buildPath(path, { x: 15, z: 29 }, { x: 15, z: 18 }).ok);
  assert.ok(b.buildPath(path, { x: 0, z: 18 }, { x: 31, z: 18 }).ok);
  const ride = getFacility('swing-chairs');
  assert.ok(b.place(ride, 4, 18 - ride.size.d, 0).ok);
  const cups = getFacility('coffee-cups');
  assert.ok(b.place(cups, 20, 19, 2).ok || b.place(cups, 20, 14, 0).ok);
  assert.ok(b.place(getFacility('burger-shop'), 10, 19, 2).ok);
  m.setSpawning(true);
  return { layout, b, net, m, fin, state };
}

/** 與 Game.heatInput 相同的只讀輸入 */
function input(w: ReturnType<typeof park>): HeatInput {
  const guests = [...w.m.all].map((g) => ({ x: g.x, z: g.z, walking: g.state === 'walking' || g.state === 'leaving', unmet: g.nausea >= 60 }));
  const queues = [...w.m.rides.all].map((r) => ({ tiles: r.qtrace ? r.qtrace.tiles : [], ratio: w.m.rides.queueCap(r) > 0 ? r.queue.length / w.m.rides.queueCap(r) : 0 }));
  const litter: [number, number][] = [...w.m.cleaning.tiles].map(([i, ids]) => [i, ids.length]);
  return { guests, queues, litter };
}

function fingerprint(w: ReturnType<typeof park>) {
  return JSON.stringify({
    money: w.state.money,
    time: w.m.time,
    records: w.fin.count, net: w.fin.net,
    guests: [...w.m.all].map((g) => [g.id, g.state, g.x.toFixed(6), g.z.toFixed(6), g.satisfaction.toFixed(6)]),
    rides: [...w.m.rides.all].map((r) => [r.id, r.phase, r.runs, r.served, r.queue.length]),
  });
}

test('取樣器：同一個 2 秒區間只取樣一次；數值依輸入計算；新的營業日只清除通行量', () => {
  const s = new HeatmapStats({ x0: 0, z0: 0, width: 4, depth: 4 });
  const inp: HeatInput = {
    guests: [
      { x: 1.5, z: 1.5, walking: true, unmet: false },
      { x: 1.2, z: 1.8, walking: false, unmet: true },
      { x: 9, z: 9, walking: true, unmet: true },
    ],
    queues: [{ tiles: [{ x: 2, z: 0 }], ratio: 1.7 }],
    litter: [[3, 2]],
  };
  let calls = 0;
  for (let t = 0; t < 10; t += H) s.tick(t, () => (calls++, inp));
  assert.equal(calls, Math.ceil(10 / SAMPLE_INTERVAL), '10 模擬秒取樣 5 次');
  assert.equal(s.samples, 5);
  assert.equal(s.valueAt('density', 1, 1), 2);
  assert.equal(s.valueAt('needs', 1, 1), 1);
  assert.equal(s.valueAt('traffic', 1, 1), 5, '通行量逐次累計（只算行走中）');
  assert.equal(s.valueAt('queue', 2, 0), 1, '排隊比例限制在 0–1');
  assert.equal(s.valueAt('clean', 3, 0), 2);
  assert.equal(s.valueAt('density', 9, 9), 0, '範圍外忽略');
  assert.equal(s.max('density'), 2);
  assert.equal(s.scaleMax('queue'), 1);
  const rev = s.revision;
  s.resetDay();
  assert.equal(s.valueAt('traffic', 1, 1), 0);
  assert.equal(s.valueAt('density', 1, 1), 2);
  assert.ok(s.revision > rev);
  s.clear();
  assert.equal(s.valueAt('density', 1, 1), 0);
});

test('只讀：同一種子有無熱區取樣，遊客、設施、時間與資金完全相同', () => {
  const a = park(11);
  const b = park(11);
  const stats = new HeatmapStats({ x0: b.layout.map.x0, z0: b.layout.map.z0, width: b.layout.map.width, depth: b.layout.map.depth });
  b.m.observeSteps((t) => stats.tick(t, () => input(b)));
  for (let t = 0; t < 240; t += H) {
    a.m.step(H);
    b.m.step(H);
  }
  assert.ok(stats.samples >= 119 && stats.samples <= 121, `取樣 ${stats.samples}`);
  assert.equal(fingerprint(a), fingerprint(b));
  assert.ok([...a.m.all].length > 5, '有遊客');
  // 通行量只出現在道路格
  const map = b.layout.map;
  const tr = stats.layer('traffic');
  let roads = 0;
  for (let i = 0; i < tr.length; i++) {
    if (tr[i]! <= 0) continue;
    const c = map.coord(i);
    if (b.net.isWalkable(c.x, c.z)) roads++;
  }
  assert.ok(roads > 10, `道路格有通行量 ${roads}`);
});

test('視圖：只有新取樣或切換模式才重寫貼圖；關閉時不顯示', () => {
  const w = park(5);
  const map = w.layout.map;
  const stats = new HeatmapStats({ x0: map.x0, z0: map.z0, width: map.width, depth: map.depth });
  const view = new HeatmapView(map);
  assert.equal(view.mesh.visible, false);
  view.sync(stats);
  assert.equal(view.updates, 0, '關閉時不更新');
  view.setMode('density');
  assert.equal(view.mesh.visible, true);
  let frames = 0;
  for (let t = 0; t < 20; t += H) {
    w.m.step(H);
    stats.tick(w.m.time, () => input(w));
    view.sync(stats);
    frames++;
  }
  assert.ok(frames > 500);
  assert.ok(view.updates <= stats.samples + 1, `更新 ${view.updates} 次 / 取樣 ${stats.samples}`);
  const u = view.updates;
  view.sync(stats);
  view.sync(stats);
  assert.equal(view.updates, u, '沒有新取樣不重寫');
  view.setMode('traffic');
  view.sync(stats);
  assert.equal(view.updates, u + 1, '切換模式重寫一次');
  view.setMode(null);
  assert.equal(view.mesh.visible, false);
  view.dispose();
});
