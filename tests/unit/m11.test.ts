import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createInitialPark } from '../../src/map/parkLayout.ts';
import { LAND_RULES } from '../../src/map/land.ts';
import { GameState } from '../../src/state/GameState.ts';
import { getFacility } from '../../src/build/catalog.ts';
import type { Rotation } from '../../src/build/footprint.ts';
import { ParkBuildings, type Placement } from '../../src/build/ParkBuildings.ts';
import { RoadNetwork } from '../../src/build/RoadNetwork.ts';
import { GuestManager } from '../../src/guests/GuestManager.ts';
import { DEFAULT_GUEST_CONFIG } from '../../src/guests/guestConfig.ts';
import { CAPACITY_OPTIONS, CAPACITY_RULES } from '../../src/guests/capacity.ts';
import { Finance } from '../../src/economy/Finance.ts';
import { GameClock, ParkOps, type DayReport } from '../../src/economy/ParkOps.ts';
import { applyPark, capturePark } from '../../src/save/parkSave.ts';
import { migrate, newPark, parseSave, SAVE_FORMAT, SAVE_VERSION, SaveError, type ParkSave, type SaveFile } from '../../src/save/saveFormat.ts';
import { landOutline } from '../../src/world/landOutline.ts';

/**
 * M11：園區容量、96×96 土地（外圍 20 塊）與存檔 v10。
 * 測試園區與 land.test 相同：道路 (15,29)→(15,18)、(8,18)→(24,18)、(15,22)→(22,22)；旋轉木馬 (16,14)、摩天輪 (8,15)、海盜船 (20,15)。
 */
type XZ = { x: number; z: number };
const STEP = DEFAULT_GUEST_CONFIG.fixedStep;

function world(o: { seed?: number; level?: number; maxGuests?: number } = {}) {
  const layout = createInitialPark();
  const state = new GameState();
  const clock = new GameClock();
  const finance = new Finance(state, clock);
  const buildings = new ParkBuildings(layout.map, layout.entrance, finance);
  const network = new RoadNetwork(layout.map, layout.entrance, buildings);
  const cfg = o.maxGuests ? { ...DEFAULT_GUEST_CONFIG, maxGuests: o.maxGuests } : DEFAULT_GUEST_CONFIG;
  const guests = new GuestManager(buildings, network, layout.entrance, cfg, o.seed ?? 11);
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
  road({ x: 15, z: 22 }, { x: 22, z: 22 });
  const ids: Record<string, number> = {};
  ids.carousel = put('carousel', 16, 14).id;
  ids.ferris = put('ferris-wheel', 8, 15).id;
  ids.pirate = put('pirate-ship', 20, 15).id;
  setLevel(ops, o.level ?? 1);
  const env = { map: layout.map, entrance: layout.entrance };
  return { layout, env, state, clock, finance, buildings, network, guests, ops, ids, put, road, land: layout.land, map: layout.map };
}
type World = ReturnType<typeof world>;

function setLevel(ops: ParkOps, level: number) {
  const r = ops.reputation;
  const value = r.history.length ? r.value : [50, 65, 80, 90, 96][level - 1]!;
  r.restore({ value, maxLevel: level, lastDay: r.lastDay, history: [...r.history] });
}

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));
const save = (w: World) => capturePark({ ...w, land: w.land } as never) as ParkSave;
const file = (park: ParkSave): SaveFile => ({ format: SAVE_FORMAT, version: SAVE_VERSION, gameVersion: 'test', savedAt: '2026-12-17T12:00:00.000Z', revision: 1, saveId: 'm11-test', park });
const load = (w: World, park: ParkSave) => applyPark({ ...w, land: w.land } as never, parseSave(JSON.stringify(file(park)), w.env).park);

function setMoney(w: World, money: number) {
  const park = save(w);
  const delta = money - park.money;
  load(w, { ...park, startingMoney: park.startingMoney + delta, money, ops: { ...park.ops, startMoney: park.ops.startMoney + delta } });
  assert.equal(w.state.money, money);
}

function fullDay(w: World): DayReport {
  assert.ok(w.ops.open());
  w.ops.simulateUntil('settlement', 4000);
  assert.equal(w.ops.phase, 'settlement');
  return w.ops.lastReport!;
}

// ———————————————————— 園區容量 ————————————————————

test('M11 容量：正式選項 50／100／150、新遊戲 100、只在準備中或結算調整、200 只供壓力測試且不寫入存檔', () => {
  assert.deepEqual(CAPACITY_OPTIONS.map((o) => o.guests), [50, 100, 150]);
  assert.equal(CAPACITY_RULES.newGame, 100);
  assert.equal(newPark({ map: createInitialPark().map, entrance: createInitialPark().entrance }, 1).ops.capacity, 100);
  const w = world();
  // 獨立場景沿用 GuestManager 設定（50）
  assert.equal(w.ops.capacity, 50);
  for (const bad of [0, 49, 75, 120, 200, 1.5]) assert.equal(w.ops.setCapacity(bad).ok, false, `cap ${bad}`);
  assert.equal(w.ops.capacity, 50);
  assert.ok(w.ops.setCapacity(100).ok);
  assert.equal(w.guests.config.maxGuests, 100);
  assert.ok(w.ops.setCapacity(150).ok);
  // 營業中不能調整
  assert.ok(w.ops.open());
  const r = w.ops.setCapacity(50);
  assert.equal(r.ok, false);
  assert.match(r.reason!, /準備中或每日結算/);
  assert.equal(w.ops.capacity, 150);
  w.ops.simulateUntil('settlement', 4000);
  // 結算時可以調整
  assert.ok(w.ops.setCapacity(100).ok);
  w.ops.nextDay();
  // 壓力測試 200：實際上限 200，存檔仍為玩家選擇的 100
  assert.ok(w.ops.setCapacity(200, { stress: true }).ok);
  assert.equal(w.ops.capacity, 200);
  assert.equal(w.ops.stressCapacity, true);
  assert.equal(save(w).ops.capacity, 100);
  // 存檔往返
  assert.ok(w.ops.setCapacity(150).ok);
  const p = save(w);
  assert.deepEqual([p.ops.capacity, p.ops.capacityLegacy], [150, false]);
  const w2 = world();
  load(w2, p);
  assert.equal(w2.ops.capacity, 150);
  assert.equal(w2.guests.config.maxGuests, 150);
  // 非法容量被拒絕
  const bad = clone(p);
  (bad.ops as { capacity: number }).capacity = 200;
  assert.throws(() => parseSave(JSON.stringify(file(bad)), w.env), SaveError);
  const bad2 = clone(p);
  (bad2.ops as { capacityLegacy: boolean }).capacityLegacy = true;
  assert.throws(() => parseSave(JSON.stringify(file(bad2)), w.env), SaveError);
});

test('M11 容量：提高容量不增加潛在客源（同種子同園區），只減少因人數上限未入園；收入只來自實際入園與搭乘', () => {
  const run = (cap: number) => {
    const w = world({ seed: 7 });
    assert.ok(w.ops.setCapacity(cap).ok);
    // 高聲望使客源大於 50 人容量
    setLevel(w.ops, 5);
    const r = fullDay(w);
    const d = r.demand!;
    return { potential: d.potential, capacity: d.capacity, admissions: r.admissions, ticket: r.totals.ticket, fares: r.totals['ride-fare'], interval: w.guests.spawnInterval };
  };
  const a = run(50);
  const b = run(100);
  const c = run(150);
  assert.equal(a.interval, b.interval, '生成間隔不受容量影響');
  assert.equal(b.interval, c.interval);
  // 潛在客源只依時間與吸引力（每次生成嘗試計一次），不因容量增加
  assert.equal(a.potential, b.potential);
  assert.equal(b.potential, c.potential);
  assert.ok(a.capacity > 0, `50 人時有容量不足：${JSON.stringify(a)}`);
  assert.ok(b.capacity <= a.capacity && c.capacity <= b.capacity, JSON.stringify([a, b, c]));
  for (const x of [a, b, c]) assert.ok(x.admissions + x.capacity <= x.potential);
});

// ———————————————————— 96×96 土地 ————————————————————

test('M11 土地：外圍 20 塊依外圍購買順序計價（前 10 塊 Lv.4 $25,000、其餘 Lv.5 $35,000），與原有範圍的級距獨立；必須相鄰', () => {
  const w = world({ level: 3 });
  setMoney(w, 2_000_000);
  const { ops, land, finance } = w;
  // 西5（20）與原有 A? 不相鄰；先買原有西側 8 → 西5 相鄰，但需要 Lv.4
  assert.ok(ops.buyLand(8).ok);
  const w5 = 20;
  assert.equal(land.label(w5), '西5');
  assert.equal(land.status(w5), 'buyable');
  const i1 = ops.landInfo(w5)!;
  assert.deepEqual([i1.price, i1.minLevel, i1.zone], [25000, 4, '大型外圍區']);
  assert.match(i1.reason!, /需要園區 Lv\.4/);
  setLevel(ops, 4);
  // 外圍第 1 塊：$25,000；原有範圍下一塊仍為第 2 塊 $8,000（級距各自計算）
  assert.deepEqual(ops.buyLand(w5, land.purchased), { ok: true, cost: 25000 });
  assert.equal(ops.landSummary()!.nextPrice, 8000);
  assert.deepEqual(ops.landSummary()!.zones.map((z) => [z.purchased, z.purchasable, z.nextPrice, z.nextLevel]), [
    [1, 12, 8000, 2],
    [1, 20, 25000, 4],
  ]);
  // 角落不相鄰：西1（16）
  assert.match(ops.buyLand(16).reason!, /相鄰/);
  // 西側一欄由南往北、再東側：外圍第 2–10 塊仍 $25,000
  for (const id of [21, 19]) assert.equal(ops.buyLand(id).cost, 25000, land.label(id));
  // 買下原有範圍其餘 11 塊（Lv.4 足夠）
  for (const id of [12, 4, 0, 5, 6, 1, 2, 3, 7, 11, 15]) assert.ok(ops.buyLand(id).ok, `core ${id}`);
  assert.equal(ops.landSummary()!.nextPrice, null);
  for (const id of [18, 17, 16, 28, 29]) assert.equal(ops.buyLand(id).cost, 25000, land.label(id));
  for (const id of [30, 31]) assert.equal(ops.buyLand(id).cost, 25000, land.label(id));
  assert.equal(land.purchasedIn(1), 10);
  // 第 11 塊需要 Lv.5、$35,000
  const i11 = ops.landInfo(32)!;
  assert.deepEqual([i11.price, i11.minLevel], [35000, 5]);
  assert.match(i11.reason!, /Lv\.5/);
  setLevel(ops, 5);
  for (const id of [32, 33, 34, 35, 22, 23, 24, 25, 26, 27]) assert.equal(ops.buyLand(id).cost, 35000, land.label(id));
  assert.equal(land.purchased, 32);
  assert.equal(land.ownedArea, 96 * 96);
  assert.equal(land.anyLeft, false);
  assert.equal(ops.landSummary()!.zones[1]!.nextPrice, null);
  assert.equal(finance.totalOf('land'), 152_000 + 10 * 25_000 + 10 * 35_000);
  assert.equal(finance.countOf('land'), 32);
  for (let id = 0; id < 36; id++) assert.equal(ops.buyLand(id).ok, false);
  // 地圖旗標與地塊一致；外框回到 4 段
  let owned = 0;
  w.map.forEach((t) => {
    assert.equal(t.owned, land.isOwned(land.chunkAt(t.x, t.z)));
    if (t.owned) owned++;
  });
  assert.equal(owned, 96 * 96);
  assert.equal(landOutline(land, w.map.originX, w.map.originZ).length, 4);
});

test('M11 土地：外圍土地上的道路、設施與遊客（A* 只走擁有土地）；跨原有／外圍邊界的設施；存檔往返保留外圍地塊', () => {
  const w = world({ level: 4, seed: 5 });
  setMoney(w, 500_000);
  const { ops, land } = w;
  for (const id of [8, 20]) assert.ok(ops.buyLand(id).ok);
  // 外圍 西5 為 x −32..−17、z 0..15；未擁有的西4 不能建造
  assert.equal(w.buildings.check(getFacility('carousel'), -30, -10, 0).ok, false);
  // 跨地塊：旋轉木馬 (−18,6) 占 x −18..−15（西5＋原有 8）
  const c = w.put('carousel', -18, 6);
  // 道路：原有土地 (8,18)→(0,18)→(0,12)，經原有西側 8（x −16..−1、z 0..15）到外圍 西5
  w.road({ x: 7, z: 18 }, { x: 0, z: 18 });
  w.road({ x: 0, z: 17 }, { x: 0, z: 12 });
  w.road({ x: -1, z: 12 }, { x: -17, z: 12 });
  w.road({ x: -17, z: 10 }, { x: -17, z: 11 });
  w.road({ x: -16, z: 10 }, { x: -14, z: 10 });
  // 未擁有土地（z 18 的西側為地塊 12）不能鋪路
  assert.equal(w.buildings.buildPath(getFacility('stone-path'), { x: -1, z: 18 }, { x: -3, z: 18 }).ok, false);
  const rep = fullDay(w);
  assert.ok(rep.rides.find((r) => r.id === c.id)!.runs > 0, '遊客搭乘外圍土地上的設施');
  const p = save(w);
  assert.deepEqual(p.land.owned, [8, 9, 10, 13, 14, 20]);
  assert.deepEqual([p.land.mapVersion, p.land.x0, p.land.z0, p.land.width, p.land.depth], [2, -32, -64, 96, 96]);
  const w2 = world({ level: 4 });
  load(w2, p);
  assert.deepEqual(w2.land.ownedIds(), [8, 9, 10, 13, 14, 20]);
  assert.ok(w2.buildings.all.some((x) => x.id === c.id && x.x === -18 && x.z === 6));
  // 外圍土地上的建築在未擁有時被拒絕
  const bad = clone(p);
  (bad.land as { owned: number[] }).owned = [8, 9, 10, 13, 14];
  (bad.land as { purchases: unknown[] }).purchases = bad.land.purchases.filter((x) => x.id !== 20);
  assert.throws(() => parseSave(JSON.stringify(file(bad)), w.env), SaveError);
  assert.equal(land.rules, LAND_RULES);
});

// ———————————————————— 存檔 v10 ————————————————————

const FIXTURES = [
  'save-v0.1.0-day3.json',
  'save-v0.1.0-browser-day1.json',
  'save-m07a-day3.json',
  'save-v0.2.0-day4.json',
  'save-m08a-day4.json',
  'save-m08b-day4.json',
  'save-v0.3.0-day4.json',
  'save-v0.4.0-day4.json',
  'save-v0.5.0-day4.json',
];

test('M11 存檔 v10：九個舊版真實存檔（含 v0.5.0）遷移後容量維持 50 並提示、地圖擴大為 96×96 但地塊編號、建築與入口座標不變', () => {
  for (const name of FIXTURES) {
    const text = readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8');
    const v9 = migrate(JSON.parse(text), undefined, 9) as { park: ParkSave };
    const w = world();
    const p = parseSave(text, w.env).park;
    assert.equal(p.ops.capacity, 50, name);
    assert.equal(p.ops.capacityLegacy, true, name);
    assert.deepEqual([p.land.mapVersion, p.land.x0, p.land.z0, p.land.width, p.land.depth], [2, -32, -64, 96, 96], name);
    assert.deepEqual(p.land.owned, v9.park.land.owned, name);
    assert.deepEqual(p.land.purchases, v9.park.land.purchases, name);
    assert.deepEqual(p.placements, v9.park.placements, name);
    // 設施：簡易排隊（沒有排隊道）、發車 100％／5 秒（原本行為）；其餘欄位不變
    assert.deepEqual(p.rides.map(({ queueLine, dispatch, ...r }) => (assert.deepEqual([queueLine, dispatch], [[], { minLoad: 100, maxWait: 5 }]), r)), v9.park.rides, name);
    assert.equal(p.money, v9.park.money, name);
    // 舊報表：發車／排隊統計與停留時間為 null（無資料），其餘不變
    const stripped = p.ops.reports.map(({ stay, rides, ...r }) => {
      assert.equal(stay, null, name);
      return { ...r, rides: rides.map(({ queue, ...x }) => (assert.equal(queue, null, name), x)) };
    });
    assert.deepEqual(stripped, v9.park.ops.reports, name);
    // 套用：容量 50、提示；地格擁有狀態與原本相同
    applyPark({ ...w, land: w.land } as never, p);
    assert.equal(w.ops.capacity, 50);
    assert.equal(w.ops.legacyCapacity, true);
    for (const id of v9.park.land.owned) assert.ok(w.land.isOwned(id));
    for (let x = 14; x <= 17; x++) assert.equal(w.map.get(x, 31)?.kind, 'entrance');
    // 玩家提高容量後清除提示，再存檔為 v10
    if (w.ops.phase === 'settlement') w.ops.nextDay();
    assert.ok(w.ops.setCapacity(100).ok);
    assert.equal(w.ops.legacyCapacity, false);
    const again = parseSave(JSON.stringify(file(save(w))), w.env).park;
    assert.deepEqual([again.ops.capacity, again.ops.capacityLegacy], [100, false]);
  }
});

test('M11 存檔：v0.5.0 真實存檔（v9、雲霄飛車已測試、群組報表）讀取後可繼續營運並對帳；再存檔不遺失資料', () => {
  const text = readFileSync(new URL('../fixtures/save-v0.5.0-day4.json', import.meta.url), 'utf8');
  const orig = JSON.parse(text);
  assert.equal(orig.version, 9);
  assert.equal(orig.gameVersion, '0.5.0');
  const w = world();
  const p = parseSave(text, w.env).park;
  applyPark({ ...w, land: w.land } as never, p);
  const again = save(w);
  assert.equal(again.money, p.money);
  assert.deepEqual(again.rides, p.rides);
  assert.deepEqual(again.land, p.land);
  assert.deepEqual(again.ops.reports, p.ops.reports);
  assert.ok(p.rides.some((r) => r.coaster?.tested === true));
  // 繼續營運一日：資金＝起始＋累計淨額
  const rep = fullDay(w);
  assert.ok(rep.admissions > 0);
  assert.ok(Math.abs(w.state.money - (w.finance.startingMoney + w.finance.net)) < 1e-6);
  void STEP;
});
