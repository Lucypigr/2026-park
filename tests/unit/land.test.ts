import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createInitialPark } from '../../src/map/parkLayout.ts';
import { LAND_RULES, LandOwnership } from '../../src/map/land.ts';
import { GridMap } from '../../src/map/GridMap.ts';
import { GameState } from '../../src/state/GameState.ts';
import { getFacility } from '../../src/build/catalog.ts';
import type { Rotation } from '../../src/build/footprint.ts';
import { ParkBuildings, type Placement } from '../../src/build/ParkBuildings.ts';
import { RoadNetwork } from '../../src/build/RoadNetwork.ts';
import { GuestManager } from '../../src/guests/GuestManager.ts';
import { DEFAULT_GUEST_CONFIG } from '../../src/guests/guestConfig.ts';
import { Finance, summarize } from '../../src/economy/Finance.ts';
import { GameClock, ParkOps, type DayReport } from '../../src/economy/ParkOps.ts';
import { applyPark, capturePark } from '../../src/save/parkSave.ts';
import { legacyLand, parseSave, SAVE_FORMAT, SAVE_VERSION, SaveError, type ParkSave, type SaveFile } from '../../src/save/saveFormat.ts';
import { landOutline } from '../../src/world/landOutline.ts';

/**
 * M08-C：土地購買、園區擴建與動態地圖範圍（固定種子、固定步長）。
 * 初始地塊 9、10、13、14（B2/B3/C2/C3 的 4 塊，地格 0..31）；最大地圖 64×64＝16 塊，地格 x -16..47、z -32..31。
 * 測試園區與 upgrades.test 相同：
 *  道路：(15,29)→(15,18)、(8,18)→(24,18)、(15,22)→(22,22)
 *  旋轉木馬 (16,14)、摩天輪 (8,15)、海盜船 (20,15)；員工休息室 (22,20)
 */
type XZ = { x: number; z: number };
const STEP = DEFAULT_GUEST_CONFIG.fixedStep;
const INITIAL = [9, 10, 13, 14];

interface Opts {
  seed?: number;
  level?: number;
  janitors?: number;
  mechanics?: number;
}

function world(o: Opts = {}) {
  const layout = createInitialPark();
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
  road({ x: 15, z: 22 }, { x: 22, z: 22 });
  const ids: Record<string, number> = {};
  ids.carousel = put('carousel', 16, 14).id;
  ids.ferris = put('ferris-wheel', 8, 15).id;
  ids.pirate = put('pirate-ship', 20, 15).id;
  ids.room = put('staff-room', 22, 20, 0).id;
  for (let i = 0; i < (o.janitors ?? 0); i++) assert.ok(guests.staff.hire('janitor').ok);
  for (let i = 0; i < (o.mechanics ?? 0); i++) assert.ok(guests.staff.hire('mechanic').ok);
  setLevel(ops, o.level ?? 1);
  const env = { map: layout.map, entrance: layout.entrance };
  const land = layout.land;
  return { layout, env, state, clock, finance, buildings, network, guests, ops, ids, put, road, land, map: layout.map };
}
type World = ReturnType<typeof world>;

function setLevel(ops: ParkOps, level: number) {
  const r = ops.reputation;
  // 有聲望歷史時保留目前聲望（歷史最後一日須與聲望一致），只提高歷史最高等級
  const value = r.history.length ? r.value : [50, 65, 80, 90, 96][level - 1]!;
  r.restore({ value, maxLevel: level, lastDay: r.lastDay, history: [...r.history] });
  assert.equal(ops.reputation.maxLevel, level);
}

/** 測試注入資金（與除錯介面 land.setFunds 相同：只在第一個準備中、沒有報表時，經存檔往返調整起始資金） */
function setMoney(w: World, money: number) {
  assert.equal(w.ops.phase, 'preparing');
  assert.equal(w.ops.reports.length, 0);
  const park = save(w);
  const delta = money - park.money;
  const next = { ...park, startingMoney: park.startingMoney + delta, money, ops: { ...park.ops, startMoney: park.ops.startMoney + delta } };
  applyPark({ ...w, land: w.land } as never, parseSave(JSON.stringify(file(next)), w.env).park);
  assert.equal(w.state.money, money);
}

function fullDay(w: World): DayReport {
  assert.ok(w.ops.open());
  w.ops.simulateUntil('settlement', 4000);
  assert.equal(w.ops.phase, 'settlement');
  return w.ops.lastReport!;
}

function sim(w: World, seconds: number, each?: () => void) {
  const n = Math.round(seconds / STEP);
  for (let i = 0; i < n; i++) {
    w.guests.step(STEP);
    each?.();
  }
}

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));
const save = (w: World) => capturePark({ ...w, land: w.land } as never) as ParkSave;
const file = (park: ParkSave): SaveFile => ({ format: SAVE_FORMAT, version: SAVE_VERSION, gameVersion: 'test', savedAt: '2026-12-11T12:00:00.000Z', revision: 1, saveId: 'land-test', park });
const rejects = (w: World, park: ParkSave, re: RegExp) =>
  assert.throws(
    () => parseSave(JSON.stringify(file(park)), w.env),
    (e: unknown) => e instanceof SaveError && re.test(e.message),
    re.source,
  );

/** 已擁有 → 所有地格的 owned 旗標與 LandOwnership 一致 */
function mapMatches(w: World) {
  const l = w.land;
  let owned = 0;
  w.map.forEach((t) => {
    const id = l.chunkAt(t.x, t.z);
    assert.equal(t.owned, l.isOwned(id), `tile ${t.x},${t.z}`);
    if (t.owned) owned++;
  });
  assert.equal(owned, l.ownedArea);
}

// ———————————————————— 地圖與地塊 ————————————————————

test('初始 32×32（4 塊）、最大 96×96（M11：36 塊）；原地格座標與原有 16 塊編號不變；入口位於最大地圖南緣', () => {
  const w = world();
  const { map, land } = w;
  assert.equal(map.width, 96);
  assert.equal(map.depth, 96);
  assert.deepEqual([map.x0, map.z0, map.x1, map.z1], [-32, -64, 64, 32]);
  assert.equal(map.originX, -16, 'tile 0 的世界西緣不變');
  assert.equal(map.originZ, -16);
  assert.deepEqual(land.ownedIds(), INITIAL);
  assert.equal(land.ownedArea, 32 * 32);
  assert.equal(land.maxArea, 96 * 96);
  assert.equal(land.purchased, 0);
  assert.equal(land.purchasable, 32);
  assert.equal(land.count, 36);
  assert.equal(land.purchasableIn(0), 12, '原有 64×64 範圍仍為 12 塊');
  assert.equal(land.purchasableIn(1), 20, 'M11 外圍 20 塊');
  assert.deepEqual(land.rect(9), { x0: 0, z0: 0, x1: 15, z1: 15 });
  assert.deepEqual(land.rect(0), { x0: -16, z0: -32, x1: -1, z1: -17 });
  assert.deepEqual(land.ownedBounds(), { x0: 0, z0: 0, x1: 31, z1: 31 });
  assert.equal(land.chunkAt(0, 0), 9);
  assert.equal(land.chunkAt(-1, 0), 8);
  assert.equal(land.chunkAt(47, -32), 3);
  assert.equal(land.chunkAt(48, 0), 26, 'M11：原有範圍東側為外圍 東5');
  assert.equal(land.chunkAt(64, 0), -1);
  assert.equal(land.chunkAt(-33, 0), -1);
  assert.equal(land.chunkAt(0, -65), -1);
  assert.equal(land.label(5), 'B2');
  assert.equal(land.label(16), '西1');
  assert.equal(land.label(27), '東6');
  assert.equal(land.label(35), '北8');
  assert.deepEqual(land.rect(16), { x0: -32, z0: -64, x1: -17, z1: -49 });
  assert.deepEqual(land.rect(35), { x0: 32, z0: -48, x1: 47, z1: -33 });
  // 入口 x 14–17、z 30–31 位於擁有的最南排，也是最大地圖的南緣
  for (let x = 14; x <= 17; x++) {
    assert.equal(map.get(x, 31)?.kind, 'entrance');
    assert.equal(map.isOwned(x, 31), true);
  }
  assert.equal(map.inBounds(15, 32), false, '入口南側沒有可購買土地，入口永遠對外連通');
  mapMatches(w);
  // 每個地格都能互轉
  for (const [x, z] of [[-16, -32], [47, 31], [0, 0], [-1, -1], [31, 31], [-32, -64], [63, 31], [63, -64]] as const) {
    const i = map.index(x, z);
    assert.ok(i >= 0 && i < map.size);
    assert.deepEqual(map.coord(i), { x, z });
  }
  assert.equal(map.inBounds(48, 0), true);
  assert.equal(map.isOwned(48, 0), false);
  assert.equal(map.inBounds(64, 0), false);
  assert.equal(map.inBounds(-33, 0), false);
  assert.equal(map.inBounds(0, 32), false);
});

test('相鄰規則：只有共用一條邊的地塊可購買（角落接觸、超出範圍、已擁有都不行）', () => {
  const { land } = world();
  const st = (id: number) => land.status(id);
  // 周圍 8 塊：北 5、6；西 8、12；東 11、15；角落 4、7 不相鄰；遠處 0–3 不相鄰
  assert.deepEqual([5, 6, 8, 12, 11, 15].map(st), Array(6).fill('buyable'));
  assert.deepEqual([0, 1, 2, 3, 4, 7].map(st), Array(6).fill('locked'));
  assert.deepEqual(INITIAL.map(st), Array(4).fill('owned'));
  assert.match(land.structuralBlock(4)!, /相鄰/);
  assert.match(land.structuralBlock(9)!, /已擁有/);
  assert.match(land.structuralBlock(36)!, /超出/);
  assert.match(land.structuralBlock(16)!, /相鄰/);
  assert.match(land.structuralBlock(-1)!, /超出/);
  assert.equal(land.structuralBlock(5), null);
  // 買下 8 後角落 4 變成相鄰（與 8 共用邊）
  land.acquire(8, 1, 8000);
  assert.equal(st(4), 'buyable');
  assert.equal(st(0), 'locked');
});

test('購買規則：等級、相鄰、資金、階段、重複點擊與價格級距；所有權永久，買滿 12 塊後拒絕', () => {
  const w = world({ level: 1 });
  const { ops, land, finance } = w;
  setMoney(w, 500_000);
  // Lv.1 不能買第一塊
  assert.match(ops.landInfo(5)!.reason!, /需要園區 Lv\.2/);
  assert.equal(ops.buyLand(5).ok, false);
  assert.equal(finance.totalOf('land'), 0);
  setLevel(ops, 2);
  // 非相鄰、超出範圍、已擁有
  assert.match(ops.buyLand(0).reason!, /相鄰/);
  assert.match(ops.buyLand(4).reason!, /相鄰/);
  assert.match(ops.buyLand(36).reason!, /超出/);
  assert.match(ops.buyLand(-3).reason!, /超出/);
  assert.match(ops.buyLand(9).reason!, /已擁有/);
  // 資金不足：不扣款、不記錄
  setMoney(w, 7999);
  const info = ops.landInfo(5)!;
  assert.equal(info.price, 8000);
  assert.equal(info.moneyAfter, -1);
  assert.match(info.reason!, /資金不足/);
  assert.equal(ops.buyLand(5).ok, false);
  assert.equal(finance.countOf('land'), 0);
  assert.equal(w.state.money, 7999);
  setMoney(w, 500_000);
  // 確認資訊：位置、面積、費用、等級、購買後資金
  const ok = ops.landInfo(5)!;
  assert.deepEqual([ok.label, ok.direction, ok.area, ok.price, ok.minLevel, ok.money, ok.moneyAfter, ok.reason], ['B2', ok.direction, 256, 8000, 2, 500_000, 492_000, null]);
  assert.match(ok.direction, /北/);
  assert.deepEqual([ok.x0, ok.z0, ok.x1, ok.z1], [0, -16, 15, -1]);
  // 第一次購買；同一確認重複點擊（expectPurchased 0）不重複扣款
  assert.deepEqual(ops.buyLand(5, 0), { ok: true, cost: 8000 });
  const again = ops.buyLand(5, 0);
  assert.equal(again.ok, false);
  assert.match(again.reason!, /已擁有/);
  // 另一塊用過期的確認也拒絕
  assert.match(ops.buyLand(6, 0).reason!, /已改變/);
  assert.equal(finance.countOf('land'), 1);
  assert.equal(finance.totalOf('land'), 8000);
  assert.equal(w.state.money, 492_000);
  assert.equal(land.purchased, 1);
  assert.deepEqual(land.purchases, [{ id: 5, day: 1, price: 8000 }]);
  mapMatches(w);
  // 營業中不能購買
  assert.ok(ops.open());
  assert.match(ops.buyLand(6).reason!, /準備中或結算/);
  ops.simulateUntil('settlement', 4000);
  // 結算時可以購買，歸入下一個營業日
  assert.equal(ops.buyLand(6, 1).ok, true);
  assert.equal(land.purchases[1]!.day, 2);
  // 第 3、4 塊仍為 8,000；第 5 塊需要 Lv.3
  assert.equal(ops.buyLand(8).cost, 8000);
  assert.equal(ops.buyLand(12).cost, 8000);
  assert.equal(land.purchased, 4);
  assert.match(ops.landInfo(4)!.reason!, /需要園區 Lv\.3/);
  assert.equal(ops.landInfo(4)!.price, 12000);
  setLevel(ops, 3);
  for (const id of [4, 0, 1, 2]) assert.equal(ops.buyLand(id).cost, 12000, `chunk ${id}`);
  assert.match(ops.landInfo(3)!.reason!, /需要園區 Lv\.4/);
  setLevel(ops, 4);
  for (const id of [3, 7, 11, 15]) assert.equal(ops.buyLand(id).cost, 18000, `chunk ${id}`);
  // 全部 16 塊
  assert.equal(land.purchased, 12);
  assert.equal(land.ownedArea, 64 * 64);
  assert.equal(ops.landSummary()!.nextPrice, null);
  assert.equal(ops.landSummary()!.spent, 4 * 8000 + 4 * 12000 + 4 * 18000);
  assert.equal(finance.totalOf('land'), 152_000);
  assert.equal(finance.countOf('land'), 12);
  for (let id = 0; id < 16; id++) assert.equal(ops.buyLand(id).ok, false);
  assert.match(ops.buyLand(36).reason!, /超出/);
  mapMatches(w);
  // 不能出售：沒有任何出售 API，擁有狀態只增不減
  assert.equal('sellLand' in ops, false);
});

test('財務：土地購買支出屬投資，不計入營業成本；報表反映當日、累計土地支出與淨現金變化；舊報表不變', () => {
  const w = world({ level: 2 });
  const { ops, finance } = w;
  setMoney(w, 100_000);
  const r1 = fullDay(w);
  assert.equal(r1.landSpend, 0);
  assert.equal(r1.landTotal, 0);
  const before = clone(r1);
  ops.nextDay();
  // 第 2 日準備中買 2 塊
  assert.ok(ops.buyLand(12).ok);
  assert.ok(ops.buyLand(8).ok);
  const sum = summarize(finance.todayTotals);
  assert.equal(sum.investment, finance.todayTotals.build + 16000);
  assert.equal(finance.todayTotals.land, 16000);
  const r2 = fullDay(w);
  assert.equal(r2.landSpend, 16000);
  assert.equal(r2.landTotal, 16000);
  assert.equal(r2.investment, r2.buildSpend + r2.upgradeSpend + r2.skinSpend + 16000);
  assert.ok(Math.abs(r2.startMoney + r2.netChange - w.state.money) < 1e-6, '期初＋淨現金變化＝期末');
  assert.ok(r2.operatingCost >= 0);
  assert.equal(r2.operatingProfit, r2.operatingRevenue - r2.operatingCost, '營業損益不含土地');
  // 結算後再買 1 塊 → 歸入第 3 日；第 2 日報表不變
  const snap = clone(r2);
  assert.ok(ops.buyLand(4).ok);
  assert.deepEqual(clone(ops.reports.find((r) => r.day === 2)), snap);
  assert.deepEqual(clone(ops.reports.find((r) => r.day === 1)), before);
  ops.nextDay();
  const r3 = fullDay(w);
  assert.equal(r3.landSpend, 8000);
  assert.equal(r3.landTotal, 24000);
  assert.ok(Math.abs(r3.startMoney + r3.netChange - w.state.money) < 1e-6);
  assert.equal(finance.totalOf('land'), 24000);
});

// ———————————————————— 建造與尋路 ————————————————————

test('建造：只能在擁有的土地，整個占地都必須擁有；跨地塊設施與連續道路拖曳', () => {
  const w = world({ level: 2 });
  const { buildings, ops } = w;
  setMoney(w, 200_000);
  const carousel = getFacility('carousel');
  const path = getFacility('stone-path');
  // 未購買：西側（x<0）拒絕
  const r0 = buildings.place(carousel, -2, 14, 0);
  assert.equal(r0.ok, false);
  assert.match(r0.ok ? '' : r0.reason, /尚未擁有/);
  // 拖曳道路：只鋪擁有土地上的格（預覽中未擁有的格顯示為不可建造），未擁有土地不會出現道路
  const p0 = buildings.buildPath(path, { x: 8, z: 18 }, { x: -6, z: 18 });
  assert.equal(p0.built, 8, 'x 0..7（x 8 已有道路）');
  for (let x = -6; x < 0; x++) assert.equal(buildings.isPath(x, 18), false);
  assert.ok(buildings.isPath(0, 18));
  const pAll = buildings.buildPath(path, { x: -1, z: 18 }, { x: -6, z: 18 });
  assert.equal(pAll.ok, false);
  // 超出最大地圖
  assert.match((buildings.place(carousel, -33, 14, 0) as { reason: string }).reason, /超出/);
  // 只買西南 12：旋轉木馬 (-2,14) 占 x -2..1、z 14..17，北半部在 8 → 仍拒絕
  assert.ok(ops.buyLand(12).ok);
  const r1 = buildings.place(carousel, -2, 14, 0);
  assert.equal(r1.ok, false);
  assert.match(r1.ok ? '' : r1.reason, /尚未擁有/);
  // 買下後道路可以跨越 x=0 連續拖曳
  w.road({ x: -6, z: 18 }, { x: 8, z: 18 });
  for (let x = -6; x <= 8; x++) assert.ok(buildings.isPath(x, 18), `path ${x}`);
  // 買下 8 → 跨 4 塊（8、9、12、13）的旋轉木馬可以建造
  assert.ok(ops.buyLand(8).ok);
  const c = w.put('carousel', -2, 14);
  assert.ok(w.network.isWalkable(-1, 18) && w.network.isWalkable(0, 18));
  assert.equal(w.network.connected[w.map.index(-1, 18)], 1, '新道路與入口連通');
  // 新的設施已連通
  assert.equal(w.guests.rides.get(c.id) !== undefined, true);
  // 移動到部分未擁有的位置被拒絕（北側 5 未購買）
  const mv = buildings.move(c.id, -2, -2, 0);
  assert.equal(mv.ok, false);
  assert.match(mv.ok ? '' : mv.reason, /尚未擁有/);
  // 所有已建造物件都在擁有土地上
  for (const p of buildings.all) for (const t of p.tiles ?? []) assert.ok(w.map.isOwned(t.x, t.z));
});

test('遊客與員工：新土地上的設施有遊客搭乘；路徑只經過擁有土地；清潔人員與維修技師在新區域工作', () => {
  const w = world({ level: 2, janitors: 1, mechanics: 1, seed: 7 });
  const { ops } = w;
  setMoney(w, 200_000);
  assert.ok(ops.buyLand(12).ok);
  assert.ok(ops.buyLand(8).ok);
  w.road({ x: 8, z: 18 }, { x: -6, z: 18 });
  const c = w.put('carousel', -2, 14);
  w.put('trash-bin', -4, 19, 2);
  const ride = w.guests.rides.get(c.id)!;
  // 所有可行走格都在擁有土地上
  w.map.forEach((t) => {
    if (w.network.isWalkable(t.x, t.z)) assert.ok(t.owned, `walkable ${t.x},${t.z} owned`);
  });
  assert.ok(ops.open());
  let offLand = 0;
  let riders = 0;
  for (let i = 0; i < 6000 && ops.phase === 'open'; i++) {
    ops.advance(STEP);
    for (const g of w.guests.all) {
      // 入口閘門外（最大地圖南緣之外）是園外人行道，不屬於地圖
      const x = Math.floor(g.x);
      const z = Math.floor(g.z);
      if (w.map.inBounds(x, z) && !w.map.isOwned(x, z)) offLand++;
    }
  }
  ops.simulateUntil('settlement', 4000);
  riders = ride.ridersToday ?? 0;
  const rep = ops.lastReport!;
  const stats = rep.rides.find((r) => r.id === c.id)!;
  assert.ok(stats.runs > 0, `new-land carousel ran (${stats.runs})`);
  assert.ok(stats.riders > 0 || riders > 0);
  assert.equal(offLand, 0, '遊客不經過未擁有土地');
  // 清潔：在新區道路丟垃圾 → 清潔人員清除
  ops.nextDay();
  const idx = w.map.index(-5, 18);
  assert.ok(w.guests.cleaning.drop(idx));
  w.guests.staff.setOnDuty(true);
  sim(w, 90);
  assert.equal(w.guests.cleaning.litterCount, 0, 'janitor cleaned new-land litter');
  // 維修：新區設施故障 → 技師修復
  ride.durability = 10;
  ride.broken = true;
  sim(w, 150);
  assert.equal(ride.broken, false, 'mechanic repaired new-land ride');
  assert.equal(ride.repairs, 1);
  w.guests.staff.setOnDuty(false);
});

test('購買後路徑與快取更新：新土地不改變現有道路，不會讓遊客走捷徑穿越未擁有土地', () => {
  const w = world({ level: 2 });
  setMoney(w, 200_000);
  const rev = w.land.revision;
  const walk = () => {
    const a: string[] = [];
    w.map.forEach((t) => w.network.isWalkable(t.x, t.z) && a.push(`${t.x},${t.z}`));
    return a.join(';');
  };
  const before = walk();
  assert.ok(w.ops.buyLand(5).ok);
  assert.ok(w.land.revision > rev);
  assert.equal(walk(), before, '購買土地不新增或改變道路');
  // 未擁有土地上不能放道路（不能成為捷徑）
  const bad = w.buildings.buildPath(getFacility('stone-path'), { x: 32, z: 18 }, { x: 34, z: 18 });
  assert.equal(bad.ok, false);
});

// ———————————————————— 存檔 ————————————————————

test('存檔 v6：保存地圖版本、擁有地塊、購買紀錄與新土地上的建築；重新載入後完整還原並可繼續', () => {
  const w = world({ level: 3, mechanics: 1 });
  setMoney(w, 300_000);
  for (const id of [12, 8, 4, 5, 6]) assert.ok(w.ops.buyLand(id).ok);
  w.road({ x: 8, z: 18 }, { x: -6, z: 18 });
  const c = w.put('carousel', -2, 14);
  const park = save(w);
  assert.equal(park.land.mapVersion, 2); // M11：地圖版本 2（96×96）
  assert.deepEqual([park.land.x0, park.land.z0, park.land.width, park.land.depth, park.land.chunkSize], [-32, -64, 96, 96, 16]);
  assert.deepEqual(park.land.owned, [4, 5, 6, 8, 9, 10, 12, 13, 14]);
  assert.deepEqual(park.land.purchases.map((p) => [p.id, p.price]), [[12, 8000], [8, 8000], [4, 8000], [5, 8000], [6, 12000]]);
  const parsed = parseSave(JSON.stringify(file(park)), w.env);
  const w2 = world({ level: 1 });
  applyPark({ ...w2, land: w2.land } as never, parsed.park);
  assert.deepEqual(w2.land.ownedIds(), [4, 5, 6, 8, 9, 10, 12, 13, 14]);
  assert.deepEqual(clone(w2.land.purchases), clone(w.land.purchases));
  mapMatches(w2);
  assert.equal(w2.state.money, w.state.money);
  assert.equal(w2.finance.totalOf('land'), 44000);
  assert.equal(w2.ops.reputation.maxLevel, 3);
  const placed = [...w2.buildings.all].find((p) => p.x === -2 && p.z === 14);
  assert.ok(placed && placed.def.id === 'carousel' && placed.id === c.id, '新土地上的建築與編號保留');
  // 下一塊仍依已購買數計價
  assert.equal(w2.ops.landInfo(7)!.price, 12000);
  // 讀檔後繼續營運
  const rep = fullDay(w2);
  assert.ok(rep.rides.find((r) => r.id === c.id)!.runs > 0);
  // 再存一次與原始一致的土地資料
  assert.deepEqual(save(w2).land, park.land);
});

test('存檔驗證：非法地塊、重複、不相連、購買紀錄與財務不符、範圍不符、建築超出擁有土地都拒絕', () => {
  const w = world({ level: 2 });
  setMoney(w, 300_000);
  assert.ok(w.ops.buyLand(12).ok);
  w.road({ x: 8, z: 18 }, { x: -6, z: 18 });
  const good = save(w);
  parseSave(JSON.stringify(file(good)), w.env);
  const bad = (fn: (p: ParkSave) => void, re: RegExp) => {
    const p = clone(good);
    fn(p);
    rejects(w, p, re);
  };
  const L = (p: ParkSave) => p.land as unknown as Record<string, unknown>;
  bad((p) => (L(p).owned = [9, 10, 12, 13, 14, 16]), /land\.|土地|地塊/);
  bad((p) => (L(p).owned = [9, 10, 12, 12, 13, 14]), /land\.|土地|地塊/);
  bad((p) => (L(p).owned = [9, 10, 13, 14]), /land\.|土地|地塊|購買/);
  bad((p) => (L(p).owned = [0, 9, 10, 12, 13, 14]), /land\.|土地|地塊|購買/);
  bad((p) => (L(p).owned = [9, 10, 12, 13]), /land\.|土地|地塊/);
  bad((p) => (L(p).owned = [9, 10, 12, 13, 14, 1.5]), /land\.|土地|地塊/);
  bad((p) => (L(p).purchases = []), /land\.|土地|購買/);
  bad((p) => (L(p).purchases = [{ id: 12, day: 1, price: 8000 }, { id: 12, day: 1, price: 8000 }]), /land\.|土地|購買/);
  bad((p) => (L(p).purchases = [{ id: 12, day: 1, price: 9000 }]), /land\.|土地|購買/);
  bad((p) => (L(p).purchases = [{ id: 9, day: 1, price: 8000 }]), /land\.|土地|購買/);
  bad((p) => (L(p).width = 32), /land\.|土地|範圍/);
  bad((p) => (L(p).mapVersion = 3), /land\.|土地|版本/);
  bad((p) => (L(p).mapVersion = 1), /land\.|土地|版本/);
  bad((p) => (L(p).chunkSize = 8), /land\.|範圍/);
  bad((p) => (p.land = null as never), /land|土地/);
  // 建築在未擁有的土地
  bad((p) => p.placements.push({ id: 999, type: 'bench', x: 20, z: -5, rot: 0, paid: 0 } as never), /擁有|建築|位置|placement|未/);
  bad((p) => p.placements.push({ id: 999, type: 'bench', x: 60, z: 5, rot: 0, paid: 0 } as never), /超出|建築|位置|placement|範圍/);
  // 損毀
  assert.throws(() => parseSave('{"format":', w.env), SaveError);
});

test('舊存檔遷移到 v6（v0.1.0 ×2、M07-A、v0.2.0、M08-A、M08-B 真實存檔）：預設原 32×32、其他資料完整保留', () => {
  const files: [string, number][] = [
    ['save-v0.1.0-day3.json', 1],
    ['save-v0.1.0-browser-day1.json', 1],
    ['save-m07a-day3.json', 2],
    ['save-v0.2.0-day4.json', 3],
    ['save-m08a-day4.json', 4],
    ['save-m08b-day4.json', 5],
  ];
  for (const [f, ver] of files) {
    const raw = readFileSync(new URL(`../fixtures/${f}`, import.meta.url), 'utf8');
    const old = JSON.parse(raw);
    assert.equal(old.version, ver, f);
    const w = world();
    const p = parseSave(raw, w.env).park;
    assert.deepEqual(p.land, legacyLand(), f);
    assert.equal(p.money, old.park.money, f);
    assert.deepEqual(p.placements, old.park.placements, f);
    assert.equal(p.finance.lifetime.land, 0);
    assert.equal(p.finance.lifetimeCount.land, 0);
    for (const r of p.ops.reports) {
      assert.equal(r.landSpend, 0);
      assert.equal(r.landTotal, 0);
    }
    if (ver >= 4) assert.deepEqual(p.ops.reputation, old.park.ops.reputation, f);
    if (ver >= 5) {
      // M08-B：升級、外觀與投資累計原樣保留；舊報表的投資欄位不變
      const pick = (r: Record<string, unknown>) => [r.id, r.upgrades, r.skin, r.skins, r.upgradeSpent, r.skinSpent];
      assert.deepEqual(p.rides.map((r) => pick(r as never)), old.park.rides.map(pick), f);
      assert.equal(p.finance.lifetime['ride-upgrade'], old.park.finance.lifetime['ride-upgrade']);
      assert.equal(p.finance.lifetime['ride-skin'], old.park.finance.lifetime['ride-skin']);
      assert.deepEqual(p.ops.reports.map((r) => [r.upgradeSpend, r.skinSpend, r.investment]), old.park.ops.reports.map((r: DayReport) => [r.upgradeSpend, r.skinSpend, r.investment]));
      assert.ok(p.rides.some((r) => r.upgrades.comfort === 1) && p.rides.some((r) => r.skin === 'seaside'));
    }
    applyPark({ ...w, land: w.land } as never, p);
    assert.deepEqual(w.land.ownedIds(), INITIAL);
    mapMatches(w);
    // 遷移後可購買並繼續
    if (w.ops.phase === 'settlement') w.ops.nextDay();
    setLevel(w.ops, Math.max(2, w.ops.reputation.maxLevel));
    assert.ok(w.state.money >= 8000);
    assert.ok(w.ops.buyLand(5).ok, f);
    const again = parseSave(JSON.stringify(file(save(w))), w.env).park;
    assert.deepEqual(again.land.owned, [5, 9, 10, 13, 14]);
  }
});

test('M08-B 升級／外觀與 M08-A 聲望在擴建與讀檔後保留', () => {
  const w = world({ level: 3 });
  setMoney(w, 300_000);
  const up = w.ops.upgradeRide(w.ids.carousel!, 'comfort', 1);
  assert.ok(up.ok, up.reason);
  const sk = w.ops.applySkin(w.ids.pirate!, 'seaside');
  assert.ok(sk.ok, sk.reason);
  assert.ok(w.ops.buyLand(5).ok);
  const rep = clone(w.ops.reputation.snapshot());
  const p = parseSave(JSON.stringify(file(save(w))), w.env).park;
  const w2 = world();
  applyPark({ ...w2, land: w2.land } as never, p);
  assert.equal(w2.guests.rides.get(w.ids.carousel!)!.upgrades.comfort, 1);
  assert.equal(w2.guests.rides.get(w.ids.pirate!)!.skin, 'seaside');
  assert.deepEqual(clone(w2.ops.reputation.snapshot()), rep);
  assert.deepEqual(w2.land.ownedIds(), [5, 9, 10, 13, 14]);
});

// ———————————————————— 圍籬外框 ————————————————————

test('圍籬外框：矩形 4 段、L 形 6 段（含凹角）、不規則形狀、全部 16 塊回到 4 段；內部地塊之間沒有圍籬', () => {
  const map = new GridMap(64, 64, 1, { x0: -16, z0: -32, originX: -16, originZ: -16 });
  const land = new LandOwnership(map, LAND_RULES);
  const seg = () => landOutline(land, map.originX, map.originZ);
  let s = seg();
  assert.equal(s.length, 4);
  assert.ok(s.every((x) => x.convexA && x.convexB));
  const len = (a: typeof s) => a.reduce((n, x) => n + (x.b - x.a), 0);
  assert.equal(len(s), 4 * 32);
  // 北側加一塊（B2）→ L 形：6 段、周長 32*4+16*2
  land.acquire(5);
  s = seg();
  assert.equal(s.length, 6);
  assert.equal(len(s), 4 * 32 + 32);
  assert.equal(s.filter((x) => !x.convexA || !x.convexB).length, 2, '一個凹角連接兩段');
  // 不規則：再加西側兩塊（8、4）
  land.acquire(8);
  land.acquire(4);
  s = seg();
  assert.equal(s.length, 8);
  // 內部邊不出現：x=0（地塊 8|9 之間）在 z -16..16 內不應有直線段
  assert.ok(!s.some((x) => x.axis === 'v' && x.line === -16 && x.a >= -32 && x.b <= 0), 'no fence between 8 and 9');
  for (let id = 0; id < 16; id++) land.acquire(id);
  s = seg();
  assert.equal(s.length, 4);
  assert.equal(len(s), 4 * 64);
});
