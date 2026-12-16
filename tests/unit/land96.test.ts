import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createInitialPark } from '../../src/map/parkLayout.ts';
import { LAND_RULES, LAND_RULES_M08C, LandOwnership, type LandRules } from '../../src/map/land.ts';
import { GameState } from '../../src/state/GameState.ts';
import { getFacility } from '../../src/build/catalog.ts';
import type { Rotation } from '../../src/build/footprint.ts';
import { ParkBuildings, type Placement } from '../../src/build/ParkBuildings.ts';
import { RoadNetwork } from '../../src/build/RoadNetwork.ts';
import { GuestManager } from '../../src/guests/GuestManager.ts';
import { DEFAULT_GUEST_CONFIG } from '../../src/guests/guestConfig.ts';
import { Finance } from '../../src/economy/Finance.ts';
import { GameClock, ParkOps } from '../../src/economy/ParkOps.ts';
import { applyPark, capturePark } from '../../src/save/parkSave.ts';
import { LAND_MAP_VERSION, migrate, parseSave, SAVE_FORMAT, SAVE_VERSION, SaveError, type ParkSave, type SaveFile } from '../../src/save/saveFormat.ts';
import { landOutline } from '../../src/world/landOutline.ts';

/**
 * M11：最大地圖 96×96（6×6 地塊，地格 x −32..63、z −64..31）。
 * 原 64×64 的 16 個地塊編號（0–15）、地格範圍、初始地塊 9／10／13／14 與入口完全不變；
 * 外圍 20 塊（16–35）位置固定級距：靠近入口 10 塊 Lv.4 $25,000、其餘 10 塊 Lv.5 $35,000，仍須相鄰。
 */
type XZ = { x: number; z: number };
const STEP = DEFAULT_GUEST_CONFIG.fixedStep;

function world(o: { seed?: number; level?: number; rules?: LandRules } = {}) {
  const layout = createInitialPark(o.rules ?? LAND_RULES);
  const state = new GameState();
  const clock = new GameClock();
  const finance = new Finance(state, clock);
  const buildings = new ParkBuildings(layout.map, layout.entrance, finance);
  const network = new RoadNetwork(layout.map, layout.entrance, buildings);
  const guests = new GuestManager(buildings, network, layout.entrance, DEFAULT_GUEST_CONFIG, o.seed ?? 11);
  buildings.subscribe(() => {
    network.recompute();
    guests.worldChanged();
  });
  const ops = new ParkOps(clock, state, finance, guests);
  ops.attachLand(layout.land);
  const path = getFacility('stone-path');
  const road = (a: XZ, b: XZ) => {
    const r = buildings.buildPath(path, a, b);
    assert.ok(r.ok, `road ${a.x},${a.z}→${b.x},${b.z}: ${r.ok ? '' : r.reason}`);
  };
  const put = (id: string, x: number, z: number, rot: Rotation = 0): Placement => {
    const r = buildings.place(getFacility(id), x, z, rot);
    assert.ok(r.ok, `place ${id} at ${x},${z}: ${r.ok ? '' : r.reason}`);
    return r.ok ? r.placement : (null as never);
  };
  road({ x: 15, z: 29 }, { x: 15, z: 18 });
  road({ x: 8, z: 18 }, { x: 24, z: 18 });
  const env = { map: layout.map, entrance: layout.entrance, landRules: layout.land.rules };
  const w = { layout, env, state, clock, finance, buildings, network, guests, ops, road, put, land: layout.land, map: layout.map };
  setLevel(ops, o.level ?? 1);
  return w;
}
type World = ReturnType<typeof world>;

function setLevel(ops: ParkOps, level: number) {
  const r = ops.reputation;
  r.restore({ value: [50, 65, 80, 90, 96][level - 1]!, maxLevel: level, lastDay: r.lastDay, history: [...r.history] });
}

const save = (w: World) => capturePark({ ...w } as never) as ParkSave;
const file = (park: ParkSave, version = SAVE_VERSION): SaveFile => ({ format: SAVE_FORMAT, version, gameVersion: 'test', savedAt: '2026-12-16T12:00:00.000Z', revision: 1, saveId: 'land96-test', park });

/** 測試注入資金（與 land.test 相同：第一個準備中經存檔往返調整起始資金） */
function setMoney(w: World, money: number) {
  const park = save(w);
  const delta = money - park.money;
  const next = { ...park, startingMoney: park.startingMoney + delta, money, ops: { ...park.ops, startMoney: park.ops.startMoney + delta } };
  applyPark(w as never, parseSave(JSON.stringify(file(next)), w.env).park);
  assert.equal(w.state.money, money);
}

const idAt = (l: LandOwnership, cx: number, cz: number) => l.id(cx, cz);

test('96×96：36 塊、最大 9,216 格、可購買 32 塊；原 64×64 的地塊編號、地格範圍、初始地塊與入口完全不變', () => {
  const w = world();
  const l = w.land;
  const old = new LandOwnership(null, LAND_RULES_M08C);
  assert.equal(LAND_MAP_VERSION, 2);
  assert.equal(l.count, 36);
  assert.equal(l.maxArea, 96 * 96);
  assert.equal(l.purchasable, 32);
  assert.equal(l.remaining, 32);
  assert.deepEqual(l.ownedIds(), [9, 10, 13, 14]);
  assert.equal(l.ownedArea, 32 * 32);
  // 地圖範圍：x −32..63、z −64..31；地格 0 的世界座標不變
  assert.deepEqual([w.map.x0, w.map.z0, w.map.width, w.map.depth, w.map.originX, w.map.originZ], [-32, -64, 96, 96, -16, -16]);
  for (let id = 0; id < 16; id++) assert.deepEqual(l.rect(id), old.rect(id), `地塊 ${id} 範圍不變`);
  for (let id = 16; id < 36; id++) {
    const r = l.rect(id);
    // 外圍地塊不與原 64×64 重疊
    assert.ok(r.x1 < -16 || r.x0 > 47 || r.z1 < -32, `外圍地塊 ${id}`);
  }
  assert.equal(l.chunkAt(0, 0), 9);
  assert.equal(l.chunkAt(-32, -64), idAt(l, 0, 0));
  assert.equal(l.chunkAt(63, 31), idAt(l, 5, 5));
  assert.equal(l.chunkAt(64, 0), -1);
  assert.equal(l.chunkAt(0, 32), -1);
  // 入口仍在最大地圖南緣
  assert.equal(w.layout.entrance.z1, w.map.z1 - 1);
  // 位置級距：10 塊 Lv.4、10 塊 Lv.5；原範圍不屬於任何級距
  assert.equal([...Array(36).keys()].filter((id) => l.zoneName(id) && l.tierFor(id)!.minLevel === 4).length, 10);
  assert.equal([...Array(36).keys()].filter((id) => l.zoneName(id) && l.tierFor(id)!.minLevel === 5).length, 10);
  for (let id = 0; id < 16; id++) assert.equal(l.zoneName(id), null);
  // 名稱唯一
  assert.equal(new Set([...Array(36).keys()].map((id) => l.label(id))).size, 36);
  // 地格擁有旗標與地塊一致
  let owned = 0;
  w.map.forEach((t) => {
    assert.equal(t.owned, l.isOwned(l.chunkAt(t.x, t.z)));
    if (t.owned) owned++;
  });
  assert.equal(owned, 1024);
});

test('外圍地塊：等級（Lv.4／Lv.5）、相鄰（不能跳過未購買區域）、價格 $25,000／$35,000；原範圍級距不變；買滿 32 塊共 $752,000', () => {
  const w = world({ level: 3 });
  const { ops, land: l } = w;
  setMoney(w, 2_000_000);
  // 原範圍：仍依購買順序 Lv.2／3／4，$8,000／$12,000／$18,000
  assert.equal(ops.buyLand(8).cost, 8000);
  // 外圍西側 (0,4) 與地塊 8（舊 (0,2) → 新 (1,4)）相鄰：Lv.4 級距，Lv.3 不能買
  const west = idAt(l, 0, 4);
  const info = ops.landInfo(west)!;
  assert.equal(info.price, 25000);
  assert.equal(info.minLevel, 4);
  assert.match(info.zone ?? '', /外圍/);
  assert.match(ops.buyLand(west).reason ?? '', /需要園區 Lv\.4/);
  setLevel(ops, 4);
  // 不相鄰的外圍地塊（西側 (0,2)）不能買
  assert.match(ops.buyLand(idAt(l, 0, 2)).reason ?? '', /相鄰/);
  const m0 = w.state.money;
  assert.equal(ops.buyLand(west).cost, 25000);
  assert.equal(w.state.money, m0 - 25000);
  // 重複點擊防呆
  assert.equal(ops.buyLand(west, l.purchased - 1).ok, false);
  // 北側遠端（Lv.5）即使相鄰也需要 Lv.5
  assert.ok(ops.buyLand(idAt(l, 0, 3)).ok); // Lv.4
  assert.ok(ops.buyLand(idAt(l, 0, 2)).ok); // Lv.4
  const far = idAt(l, 0, 1);
  assert.equal(ops.landInfo(far)!.price, 35000);
  assert.match(ops.buyLand(far).reason ?? '', /需要園區 Lv\.5/);
  setLevel(ops, 5);
  assert.equal(ops.buyLand(far).cost, 35000);
  // 依相鄰順序買完全部：BFS 由已擁有地塊擴張
  let guard = 0;
  while (l.remaining > 0 && guard++ < 100) {
    const next = [...Array(36).keys()].find((id) => !l.isOwned(id) && l.status(id) === 'buyable');
    assert.ok(next !== undefined, '仍有可購買地塊');
    const r = ops.buyLand(next!);
    assert.ok(r.ok, r.reason);
  }
  assert.equal(l.purchased, 32);
  assert.equal(l.ownedArea, 9216);
  assert.equal(l.spent, 152_000 + 10 * 25_000 + 10 * 35_000);
  assert.equal(w.finance.lifetime.land, l.spent);
  assert.match(ops.buyLand(5).reason ?? '', /已擁有/);
  assert.equal(landOutline(l, w.map.originX, w.map.originZ).length, 4);
  const s = ops.landSummary()!;
  assert.equal(s.remaining, 0);
  assert.deepEqual(s.zones.map((z) => [z.minLevel, z.price, z.owned, z.total]), [
    [4, 25000, 10, 10],
    [5, 35000, 10, 10],
  ]);
});

test('外圍土地的道路、設施、A* 與遊客：新區設施有遊客搭乘、遊客只走擁有土地；存檔往返保留外圍地塊與購買紀錄', () => {
  const w = world({ level: 4, seed: 5 });
  const { ops, land: l } = w;
  setMoney(w, 400_000);
  assert.ok(ops.buyLand(12).ok); // 舊 (0,3)：x −16..−1、z 16..31
  const west = idAt(l, 0, 5); // x −32..−17、z 16..31
  assert.ok(ops.buyLand(west).ok);
  // 建造占地檢查：外圍地塊購買前後
  assert.ok(w.buildings.check(getFacility('carousel'), -30, 14, 0).ok === false);
  w.road({ x: 7, z: 18 }, { x: -28, z: 18 });
  const c = w.put('carousel', -30, 19, 2);
  const ride = w.guests.rides.get(c.id)!;
  w.map.forEach((t) => {
    if (w.network.isWalkable(t.x, t.z)) assert.ok(t.owned, `walkable ${t.x},${t.z}`);
  });
  assert.ok(ops.open());
  let offLand = 0;
  for (let i = 0; i < 6000 && ops.phase === 'open'; i++) {
    ops.advance(STEP);
    for (const g of w.guests.all) {
      const x = Math.floor(g.x);
      const z = Math.floor(g.z);
      if (w.map.inBounds(x, z) && !w.map.isOwned(x, z)) offLand++;
    }
  }
  ops.simulateUntil('settlement', 4000);
  const stats = ops.lastReport!.rides.find((r) => r.id === c.id)!;
  assert.ok(stats.riders > 0, `外圍設施有搭乘（${stats.riders}）`);
  assert.equal(offLand, 0);
  assert.ok(ride);
  // 存檔往返
  const park = save(w);
  assert.equal(park.land.mapVersion, 2);
  assert.deepEqual(park.land.owned, [9, 10, 12, 13, 14, west].sort((a, b) => a - b));
  const w2 = world({ level: 4 });
  applyPark(w2 as never, parseSave(JSON.stringify(file(park)), w2.env).park);
  assert.deepEqual(w2.land.ownedIds(), park.land.owned);
  assert.deepEqual(w2.land.purchases, park.land.purchases);
  assert.ok(w2.buildings.get(c.id));
  // 驗證：外圍地塊不相連／購買紀錄金額與財務不符都拒絕
  const bad1 = structuredClone(park);
  (bad1.land as { owned: number[] }).owned = [9, 10, 13, 14, idAt(l, 0, 0)].sort((a, b) => a - b);
  assert.throws(() => parseSave(JSON.stringify(file(bad1)), w2.env), SaveError);
  const bad2 = structuredClone(park);
  (bad2.land as { purchases: { price: number }[] }).purchases[1]!.price = 1;
  assert.throws(() => parseSave(JSON.stringify(file(bad2)), w2.env), SaveError);
});

test('舊存檔遷移到 v10（九個真實存檔，含 v0.5.0）：容量 50、地圖設定 1 → 2，地塊編號、地格座標、建築、雲霄飛車與其餘資料完全不變', () => {
  const FIX = ['save-v0.1.0-day3.json', 'save-v0.1.0-browser-day1.json', 'save-m07a-day3.json', 'save-v0.2.0-day4.json', 'save-m08a-day4.json', 'save-m08b-day4.json', 'save-v0.3.0-day4.json', 'save-v0.4.0-day4.json', 'save-v0.5.0-day4.json'];
  for (const name of FIX) {
    const text = readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8');
    const v9 = migrate(JSON.parse(text), undefined, 9) as { park: Record<string, unknown> & { land: Record<string, unknown>; ops: Record<string, unknown> } };
    const v10 = migrate(JSON.parse(text)) as typeof v9 & { version: number };
    assert.equal(v10.version, 10, name);
    assert.equal(v9.park.land.mapVersion, 1, name);
    assert.deepEqual(v10.park.land, { ...v9.park.land, mapVersion: 2, x0: -32, z0: -64, width: 96, depth: 96 }, name);
    // ops：補上容量 50；舊報表補上 ops: null 與每座設施 queue: null（無資料），其餘不變
    const reports9 = (v9.park.ops.reports ?? []) as Record<string, unknown>[];
    const reports10 = (v10.park.ops.reports ?? []) as Record<string, unknown>[];
    assert.equal(reports10.length, reports9.length, name);
    reports10.forEach((r, i) => {
      assert.equal(r.ops, null, name);
      const rides = r.rides as Record<string, unknown>[];
      assert.ok(rides.every((x) => x.queue === null), name);
      const { ops: _o, rides: _r, ...rest } = r;
      const { rides: _r9, ...rest9 } = reports9[i]!;
      assert.deepEqual(rest, rest9, name);
      assert.deepEqual(rides.map(({ queue: _q, ...x }) => x), reports9[i]!.rides, name);
    });
    const { reports: _rp10, ...ops10 } = v10.park.ops;
    const { reports: _rp9, ...ops9 } = v9.park.ops;
    assert.deepEqual(ops10, { ...ops9, capacity: 50 }, name);
    // 設施：補上出發條件 null（標準，原有行為）
    const rides10 = v10.park.rides as Record<string, unknown>[];
    assert.ok(rides10.every((r) => r.dispatch === null), name);
    assert.deepEqual(rides10.map(({ dispatch: _d, ...r }) => r), v9.park.rides, name);
    // 建築：只補上 link: null（舊存檔沒有專用排隊道路），座標與其餘欄位不變
    const pl10 = v10.park.placements as Record<string, unknown>[];
    assert.ok(pl10.every((p) => p.link === null), name);
    assert.deepEqual(pl10.map(({ link: _l, ...p }) => p), v9.park.placements, name);
    const { land: _a, ops: _b, placements: _p9, rides: _r9, ...rest9 } = v9.park;
    const { land: _c, ops: _d, placements: _p10, rides: _r10, ...rest10 } = v10.park;
    assert.deepEqual(rest10, rest9, `${name} 其他資料不變`);
    const w = world();
    const park = parseSave(text, w.env).park;
    applyPark(w as never, park);
    assert.equal(w.ops.capacity, 50, name);
    assert.equal(w.guests.capacity, 50, name);
    assert.deepEqual(w.land.ownedIds(), v9.park.land.owned, name);
    const again = capturePark(w as never);
    assert.deepEqual(again.placements, park.placements, name);
    assert.deepEqual(again.land, park.land, name);
    assert.equal(again.money, park.money, name);
  }
  // v0.5.0：地塊 8 上的雲霄飛車座標與測試狀態保留
  const text = readFileSync(new URL('../fixtures/save-v0.5.0-day4.json', import.meta.url), 'utf8');
  const orig = JSON.parse(text);
  assert.equal(orig.version, 9);
  assert.equal(orig.gameVersion, '0.5.0');
  const w = world();
  const park = parseSave(text, w.env).park;
  applyPark(w as never, park);
  const coaster = park.placements.find((p) => p.type === 'family-coaster')!;
  assert.deepEqual([coaster.x, coaster.z], [-15, 4]);
  assert.equal(park.rides.find((r) => r.id === coaster.id)!.coaster!.tested, true);
  assert.deepEqual(w.land.ownedIds(), [8, 9, 10, 13, 14]);
  // 讀檔後可繼續擴建到外圍
  setLevel(w.ops, 4);
  assert.equal(w.ops.landInfo(idAt(w.land, 0, 4))!.status, 'buyable');
});

test('M08-C 64×64 全部擴建的存檔（地圖設定 1、12 筆購買）遷移後 16 塊與遠端建築不偏移', () => {
  const w = world({ rules: LAND_RULES_M08C, level: 4 });
  setMoney(w, 500_000);
  for (const id of [5, 12, 8, 4, 0, 1, 2, 6, 3, 7, 11, 15]) assert.ok(w.ops.buyLand(id).ok, `buy ${id}`);
  w.road({ x: 8, z: 18 }, { x: -12, z: 18 });
  w.road({ x: -12, z: 17 }, { x: -12, z: -20 });
  const far = w.put('carousel', -11, -24, 0);
  const park = save(w);
  assert.equal(park.land.mapVersion, 1);
  // 模擬 v9 存檔（沒有容量欄位）
  const { capacity: _c, ...ops9 } = park.ops;
  const v9 = { ...file({ ...park, ops: ops9 as never }, 9) };
  const w2 = world();
  const p2 = parseSave(JSON.stringify(v9), w2.env).park;
  applyPark(w2 as never, p2);
  assert.deepEqual(w2.land.ownedIds(), [...Array(16).keys()]);
  assert.equal(w2.land.purchases.length, 12);
  const pl = w2.buildings.get(far.id)!;
  assert.deepEqual([pl.x, pl.z], [-11, -24]);
  assert.equal(w2.ops.capacity, 50);
  assert.equal(landOutline(w2.land, w2.map.originX, w2.map.originZ).length, 4);
});
