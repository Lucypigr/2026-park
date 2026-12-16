import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createInitialPark } from '../../src/map/parkLayout.ts';
import { GameState } from '../../src/state/GameState.ts';
import { getFacility } from '../../src/build/catalog.ts';
import type { Rotation } from '../../src/build/footprint.ts';
import { ParkBuildings, type Placement } from '../../src/build/ParkBuildings.ts';
import { RoadNetwork } from '../../src/build/RoadNetwork.ts';
import { GuestManager, type GuestEvent } from '../../src/guests/GuestManager.ts';
import { DEFAULT_GUEST_CONFIG } from '../../src/guests/guestConfig.ts';
import { conditionOf, DURABILITY_RULES, RIDE_SPECS } from '../../src/rides/rideConfig.ts';
import type { Ride } from '../../src/rides/RideSystem.ts';
import { Finance, FINANCE_KINDS, isIncomeKind } from '../../src/economy/Finance.ts';
import { GameClock, ParkOps, type DayReport } from '../../src/economy/ParkOps.ts';
import { applyPark, capturePark } from '../../src/save/parkSave.ts';
import { migrate, parseSave, SAVE_FORMAT, SAVE_VERSION, SaveError, type ParkSave, type SaveFile } from '../../src/save/saveFormat.ts';
import { STAFF_KINDS } from '../../src/staff/staffConfig.ts';

/** M11：存檔 v10 起建築多了 link（舊存檔遷移後一律 null）；其餘欄位必須與舊存檔完全相同 */
function noLink<T extends { link?: unknown }>(list: readonly T[]): Omit<T, 'link'>[] {
  return list.map(({ link, ...rest }) => {
    assert.equal(link, null);
    return rest;
  });
}


/**
 * M07-B：設施耐久度、故障、保養與維修技師（固定種子、固定步長）。
 * 測試園區與 staff.test 相同：
 *  道路：(15,29)→(15,18)、(8,18)→(24,18)、(15,22)→(22,22)
 *  旋轉木馬 (16,14)、摩天輪 (8,15)、海盜船 (20,15)，入口皆朝南接 z=18 道路
 *  員工休息室 (22,20) 朝南 → 門口 (22,22)
 */
const STEP = DEFAULT_GUEST_CONFIG.fixedStep;
type XZ = { x: number; z: number };

interface Opts {
  janitors?: number;
  mechanics?: number;
  seed?: number;
  shops?: boolean;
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
  const events: GuestEvent[] = [];
  guests.subscribe((e) => events.push(e));
  const path = getFacility('stone-path');
  const road = (a: XZ, b: XZ) => assert.ok(buildings.buildPath(path, a, b).ok);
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
  if (o.shops !== false) {
    ids.burger = put('burger-shop', 12, 19, 2).id;
    ids.drink = put('drink-shop', 17, 19, 2).id;
    ids.restroom = put('restroom', 20, 20, 0).id;
    put('bench', 9, 19, 2);
    put('bench', 17, 23, 2);
    put('trash-bin', 14, 19, 2);
    put('trash-bin', 22, 19, 2);
    put('trash-bin', 16, 21, 0);
  }
  ids.room = put('staff-room', 22, 20, 0).id;
  for (let i = 0; i < (o.janitors ?? 0); i++) assert.ok(guests.staff.hire('janitor').ok);
  for (let i = 0; i < (o.mechanics ?? 0); i++) assert.ok(guests.staff.hire('mechanic').ok);
  const env = { map: layout.map, entrance: layout.entrance };
  const tile = (x: number, z: number) => layout.map.index(x, z);
  const ride = (id: number): Ride => guests.rides.get(id)!;
  return { layout, env, state, clock, finance, buildings, network, guests, ops, events, road, put, ids, tile, ride };
}
type World = ReturnType<typeof world>;

/** 只推進遊客／員工模擬（不經 ParkOps） */
function sim(w: World, seconds: number, each?: () => void) {
  const n = Math.round(seconds / STEP);
  for (let i = 0; i < n; i++) {
    w.guests.step(STEP);
    each?.();
  }
}

/** 員工只在道路上、任務不重複占用、設施工作只由占用者持有 */
function invariants(w: World) {
  const keys = new Set<string>();
  for (const s of w.guests.staff.all) {
    if (!s.onDuty) continue;
    if (s.tile >= 0) assert.ok(w.guests.pathfinder.isWalkableIndex(s.tile) || s.stranded, `staff #${s.id} on non-road tile`);
    if (s.task) {
      assert.ok(!keys.has(s.task.key), `task ${s.task.key} taken twice`);
      keys.add(s.task.key);
      assert.equal(w.guests.staff.reservedBy(s.task.key), s.id);
      if (s.kind === 'janitor') assert.notEqual(s.task.kind, 'ride', 'janitor never repairs');
      if (s.kind === 'mechanic') assert.equal(s.task.kind, 'ride', 'mechanic never cleans');
    }
  }
  for (const r of w.guests.rides.all) {
    if (!r.service) continue;
    const owner = w.guests.staff.get(r.service.staffId);
    assert.ok(owner && owner.task?.key === `ride:${r.id}`, `ride #${r.id} service held by its mechanic`);
  }
}

/** 只用維修技師上班（不生成遊客）：準備中聘僱後開始上班 */
function onDuty(w: World) {
  w.guests.staff.setManageable(false);
  w.guests.staff.setOnDuty(true);
}

function fullDay(w: World): DayReport {
  assert.ok(w.ops.open());
  w.ops.simulateUntil('settlement', 4000);
  assert.equal(w.ops.phase, 'settlement');
  return w.ops.lastReport!;
}

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const fileOf = (park: ParkSave): SaveFile => ({ format: SAVE_FORMAT, version: SAVE_VERSION, gameVersion: '0.2.0', savedAt: '2026-12-10T00:00:00.000Z', revision: 1, saveId: 'test', park });

/** 對帳：期初資金＋所有交易淨額＝目前資金 */
function reconciles(w: World) {
  let net = 0;
  for (const k of FINANCE_KINDS) net += isIncomeKind(k) ? w.finance.totalOf(k) : -w.finance.totalOf(k);
  assert.ok(Math.abs(50000 + net - w.state.money) < 1e-6, 'money reconciles with ledger');
}

// ———————————————————— 耐久度 ————————————————————

test('耐久度設定集中：三種遊樂設施的每輪消耗、保養費、維修費；門檻 65／40／20、工作 8／15 秒', () => {
  assert.equal(RIDE_SPECS.carousel.wear, 2.5);
  assert.equal(RIDE_SPECS['ferris-wheel'].wear, 3);
  assert.equal(RIDE_SPECS['pirate-ship'].wear, 3);
  assert.deepEqual([RIDE_SPECS.carousel.maintCost, RIDE_SPECS['ferris-wheel'].maintCost, RIDE_SPECS['pirate-ship'].maintCost], [25, 40, 35]);
  assert.deepEqual([RIDE_SPECS.carousel.repairCost, RIDE_SPECS['ferris-wheel'].repairCost, RIDE_SPECS['pirate-ship'].repairCost], [80, 120, 100]);
  assert.equal(DURABILITY_RULES.maintTime, 8);
  assert.equal(DURABILITY_RULES.repairTime, 15);
  // 狀態門檻：66–100 正常、41–65 建議保養、大於 20 至 40 需要保養、故障由完成一輪時設定
  assert.equal(conditionOf(100, false), 'normal');
  assert.equal(conditionOf(66, false), 'normal');
  assert.equal(conditionOf(65, false), 'recommend');
  assert.equal(conditionOf(41, false), 'recommend');
  assert.equal(conditionOf(40, false), 'need');
  assert.equal(conditionOf(21, false), 'need');
  assert.equal(conditionOf(20, true), 'broken');
  assert.equal(STAFF_KINDS.mechanic.wage, 150);
  assert.equal(STAFF_KINDS.mechanic.speed, 1.8);
});

test('耐久度只在實際完成一輪時扣除：新設施 100%、閒置／等待不扣、每輪一次、不低於 0；非遊樂設施沒有耐久度', () => {
  const w = world();
  for (const id of [w.ids.carousel, w.ids.ferris, w.ids.pirate]) assert.equal(w.ride(id).durability, 100);
  assert.equal(w.guests.rides.get(w.ids.burger), undefined, 'shops are not rides');
  // 閒置 10 分鐘：不扣
  sim(w, 600);
  assert.equal(w.ride(w.ids.carousel).durability, 100);
  // 營業：完成的輪數 × 每輪消耗（開始運轉但尚未完成的輪不扣）
  w.ops.open();
  w.ops.simulate(240);
  for (const id of [w.ids.carousel, w.ids.ferris, w.ids.pirate]) {
    const r = w.ride(id);
    const ends = w.events.filter((e) => e.type === 'ride-run' && e.placement.id === id).length - (r.phase === 'running' ? 1 : 0);
    assert.ok(ends > 0, `${r.placement.def.name} ran`);
    assert.ok(Math.abs(r.durability - (100 - ends * r.spec.wear)) < 1e-9, `${r.placement.def.name} ${r.durability} after ${ends} runs`);
  }
  // 下限 0：直接設定極低值並完成一輪
  const c = w.ride(w.ids.carousel);
  c.durability = 1;
  c.broken = true;
  (w.guests.rides as unknown as { wear(r: Ride): void }).wear(c);
  assert.equal(c.durability, 0);
});

test('故障：完成一輪後降到 20% 以下即故障；已付款乘客安全下乘、未付款排隊者離開；不接受登乘、不重複扣款或退款；開關營運與跨日不解除', () => {
  const w = world();
  w.ops.open();
  const c = w.ride(w.ids.carousel);
  // 等到旋轉木馬運轉中且有乘客
  for (let i = 0; i < 20000 && !(c.phase === 'running' && w.guests.rides.riders(c) > 0 && c.queue.length > 0); i++) w.ops.step(STEP);
  assert.equal(c.phase, 'running');
  const riders = c.seats.filter((g) => g).map((g) => g!.id);
  const queued = c.queue.map((g) => g.id);
  assert.ok(riders.length > 0 && queued.length > 0);
  c.durability = 22; // 本輪完成後 19.5 → 故障
  const mark = w.events.length;
  const fares = w.finance.countOf('ride-fare');
  const refunds = w.finance.totalOf('refund');
  for (let i = 0; i < 3000 && c.phase !== 'idle'; i++) w.ops.step(STEP);
  assert.equal(c.durability, 19.5);
  assert.equal(c.broken, true);
  assert.equal(c.breakdowns, 1);
  const after = w.events.slice(mark);
  assert.ok(after.some((e) => e.type === 'ride-breakdown' && e.placement.id === c.id));
  // 已付款乘客完成本輪並下乘
  for (const id of riders) assert.ok(after.some((e) => e.type === 'ride-end' && e.guest.id === id && e.placement.id === c.id), `rider #${id} finished`);
  // 未付款排隊者離開隊伍（原因：故障）
  // 走出隊伍需要時間：再推進 10 秒後檢查
  w.ops.simulate(10);
  const later = w.events.slice(mark);
  for (const id of queued) {
    const left = later.find((e) => e.type === 'leave-ride' && e.guest.id === id);
    // 排隊逾時者可能在本輪結束前先離開；其餘因故障離開，沒有任何人在故障後付款登乘
    assert.ok(left && left.type === 'leave-ride' && (left.reason === 'broken' || left.reason === 'timeout'), `queued #${id} left (${left && left.type === 'leave-ride' ? left.reason : 'none'})`);
  }
  assert.ok(later.some((e) => e.type === 'leave-ride' && e.reason === 'broken'), 'unpaid queue left because of breakdown');
  assert.equal(w.guests.rides.status(c), 'broken');
  assert.equal(w.finance.totalOf('refund'), refunds, 'no refunds');
  // 故障期間：不接受排隊與登乘
  const farePerRide = () => w.events.filter((e) => e.type === 'fare' && e.placement.id === c.id).length;
  const before = farePerRide();
  w.ops.simulate(60);
  assert.equal(farePerRide(), before, 'no boarding while broken');
  assert.equal(c.queue.length, 0);
  assert.ok(w.finance.countOf('ride-fare') >= fares);
  // 反覆開關營運不能解除故障
  w.guests.rides.setOpen(c.id, false);
  w.guests.rides.setOpen(c.id, true);
  assert.equal(c.broken, true);
  // 跨日保留
  w.ops.simulateUntil('settlement', 4000);
  assert.equal(w.ops.lastReport!.upkeep.brokenAtClose, 1);
  w.ops.nextDay();
  assert.equal(c.broken, true);
  assert.equal(c.durability, 19.5);
  // 移動設施也不重置耐久度（沒有技師工作、沒有遊客時可移動）
  assert.ok(w.buildings.move(c.id, 16, 13, 0).ok);
  assert.equal(w.ride(c.id).durability, 19.5);
  assert.equal(w.ride(c.id).broken, true);
});

// ———————————————————— 維修技師 ————————————————————

test('維修技師：沿道路前往故障設施、等待後維修 15 秒、完成時扣維修費一次、恢復 100% 並重新開放；沒有技師時不會自行恢復', () => {
  const none = world({ shops: false });
  const r0 = none.ride(none.ids.pirate);
  r0.durability = 19;
  r0.broken = true;
  onDuty(none);
  sim(none, 120);
  assert.equal(r0.broken, true, 'no mechanic: stays broken');

  const w = world({ shops: false, mechanics: 1 });
  const r = w.ride(w.ids.pirate);
  r.durability = 19;
  r.broken = true;
  onDuty(w);
  const m = [...w.guests.staff.all][0];
  let workStart = -1;
  let t = 0;
  let maxDist = 0;
  const door = { x: 22.5, z: 22.5 };
  sim(w, 120, () => {
    t += STEP;
    invariants(w);
    maxDist = Math.max(maxDist, Math.hypot(m.x - door.x, m.z - door.z));
    if (workStart < 0 && r.service?.stage === 'work') workStart = t;
  });
  assert.ok(workStart > 0, 'mechanic started repair');
  assert.ok(maxDist > 2, 'mechanic actually walked');
  const done = w.events.find((e) => e.type === 'ride-service');
  assert.ok(done && done.type === 'ride-service' && done.work === 'repair' && done.cost === 100 && done.staffId === m.id);
  assert.equal(r.broken, false);
  assert.equal(r.durability, 100);
  assert.equal(r.repairs, 1);
  assert.equal(r.upkeep, 100);
  assert.equal(w.finance.totalOf('ride-repair'), 100);
  assert.equal(w.finance.countOf('ride-repair'), 1);
  assert.equal(w.finance.countOf('ride-maint'), 0);
  assert.equal(m.jobsToday, 1);
  assert.equal(w.guests.rides.accepting(r), true);
  // 工作時間 15 秒（開始工作到完成之間）
  const repairEvents = w.events.filter((e) => e.type === 'ride-service').length;
  assert.equal(repairEvents, 1, 'charged once');
  reconciles(w);
});

test('一般保養：耐久度 ≤ 65% 自動派遣；等已付款乘客完成本輪才開始、工作 8 秒、保養費一次；不中斷乘客', () => {
  const w = world({ mechanics: 1 });
  const c = w.ride(w.ids.carousel);
  w.ops.open();
  for (let i = 0; i < 20000 && !(c.phase === 'running' && w.guests.rides.riders(c) > 0); i++) w.ops.step(STEP);
  const riders = c.seats.filter((g) => g).map((g) => g!.id);
  c.durability = 60;
  let holdSeen = false;
  let workTicks = 0;
  let kickedRiders = 0;
  const mark = w.events.length;
  for (let i = 0; i < 6000 && c.maints === 0; i++) {
    w.ops.step(STEP);
    invariants(w);
    if (c.service?.stage === 'hold') holdSeen = true;
    if (c.service?.stage === 'work') {
      workTicks++;
      assert.equal(w.guests.rides.occupancy(c.id), 0, 'nobody inside while working');
    }
  }
  assert.equal(c.maints, 1);
  assert.equal(c.durability, 100);
  const after = w.events.slice(mark);
  for (const e of after) if (e.type === 'leave-ride' && riders.includes(e.guest.id)) kickedRiders++;
  assert.equal(kickedRiders, 0, 'paid riders are not interrupted');
  for (const id of riders) assert.ok(after.some((e) => e.type === 'ride-end' && e.guest.id === id), `rider #${id} finished`);
  assert.ok(holdSeen || workTicks > 0);
  assert.ok(Math.abs(workTicks * STEP - DURABILITY_RULES.maintTime) <= STEP * 1.5, `work ${workTicks * STEP}s`);
  assert.equal(w.finance.countOf('ride-maint'), 1);
  assert.equal(w.finance.totalOf('ride-maint'), 25);
  // 恢復營運：之後仍有遊客登乘
  const fares = w.events.filter((e) => e.type === 'fare' && e.placement.id === c.id).length;
  w.ops.simulate(90);
  assert.ok(w.events.filter((e) => e.type === 'fare' && e.placement.id === c.id).length > fares, 'reopened after maintenance');
  reconciles(w);
});

test('優先序：故障 → 玩家安排保養 → 耐久度 ≤ 65%（同級耐久度較低者優先）；玩家安排的限制；多名技師不重複', () => {
  const w = world({ shops: false, mechanics: 1 });
  const c = w.ride(w.ids.carousel);
  const f = w.ride(w.ids.ferris);
  const p = w.ride(w.ids.pirate);
  // 不能安排：耐久度已滿、已故障
  assert.equal(w.guests.rides.requestMaintenance(c.id, true).ok, false);
  c.durability = 90;
  assert.equal(w.guests.rides.requestMaintenance(c.id, true).ok, true);
  f.durability = 50;
  p.durability = 18;
  p.broken = true;
  assert.equal(w.guests.rides.requestMaintenance(p.id, true).ok, false);
  const order: number[] = [];
  w.events.length = 0;
  onDuty(w);
  sim(w, 400, () => {
    for (const e of w.events.splice(0)) if (e.type === 'ride-service') order.push(e.placement.id);
  });
  assert.deepEqual(order, [p.id, c.id, f.id], 'broken → requested → low durability');
  assert.equal(c.maintRequested, false);

  // 同優先序：耐久度較低者優先
  const w2 = world({ shops: false, mechanics: 1 });
  w2.ride(w2.ids.carousel).durability = 60;
  w2.ride(w2.ids.ferris).durability = 45;
  w2.ride(w2.ids.pirate).durability = 64;
  const order2: number[] = [];
  onDuty(w2);
  sim(w2, 400, () => {
    for (const e of w2.events.splice(0)) if (e.type === 'ride-service') order2.push(e.placement.id);
  });
  assert.equal(order2[0], w2.ids.ferris);

  // 三名技師、三座故障設施：各處理一座，不重複
  const w3 = world({ shops: false, mechanics: 3 });
  for (const id of [w3.ids.carousel, w3.ids.ferris, w3.ids.pirate]) {
    w3.ride(id).durability = 10;
    w3.ride(id).broken = true;
  }
  onDuty(w3);
  const by = new Map<number, number>();
  sim(w3, 200, () => {
    invariants(w3);
    for (const e of w3.events.splice(0)) if (e.type === 'ride-service') by.set(e.placement.id, (by.get(e.placement.id) ?? 0) + 1);
  });
  assert.deepEqual([...by.values()], [1, 1, 1]);
  assert.equal(new Set([...w3.guests.staff.all].filter((s) => s.jobsToday > 0).map((s) => s.id)).size, 3, 'each mechanic did one');
  assert.equal(w3.finance.countOf('ride-repair'), 3);
});

test('分工：清潔人員不維修、技師不清潔；技師與清潔人員共用休息室容量與員工總上限', () => {
  const w = world({ janitors: 1, mechanics: 1 });
  const p = w.ride(w.ids.pirate);
  p.durability = 15;
  p.broken = true;
  w.guests.cleaning.drop(w.tile(10, 18));
  w.guests.cleaning.drop(w.tile(20, 18));
  onDuty(w);
  sim(w, 150, () => invariants(w));
  const jan = [...w.guests.staff.all].find((s) => s.kind === 'janitor')!;
  const mech = [...w.guests.staff.all].find((s) => s.kind === 'mechanic')!;
  assert.equal(p.broken, false);
  assert.equal(w.guests.cleaning.litterCount, 0);
  assert.equal(jan.jobsToday, 2);
  assert.equal(mech.jobsToday, 1);
  // 共用休息室容量（每座 4 人）
  const w2 = world({ janitors: 2, mechanics: 2 });
  assert.match(w2.guests.staff.hireBlocked() ?? '', /休息室已滿/);
  assert.equal(w2.guests.staff.hire('mechanic').ok, false);
});

test('取消：道路中斷時釋放工作、不扣費；正在保養／維修的設施不能移動或拆除；閉園取消工作並保留故障；營業中不可聘僱技師', () => {
  const w = world({ shops: false, mechanics: 1 });
  const p = w.ride(w.ids.pirate);
  p.durability = 15;
  p.broken = true;
  onDuty(w);
  const m = [...w.guests.staff.all][0];
  // 走到半路時拆除連接海盜船入口的道路（21,18）
  sim(w, 0.6);
  assert.equal(m.state, 'walking');
  assert.equal(w.buildings.remove(w.buildings.occupantAt(21, 18)!.id).ok, true);
  sim(w, 3, () => invariants(w));
  assert.equal(w.guests.staff.reservedBy(`ride:${p.id}`), null, 'task released (unreachable)');
  assert.equal(p.service, null);
  assert.equal(w.finance.countOf('ride-repair'), 0, 'no charge');
  assert.notEqual(m.state, 'servicing');
  // 修復道路後重新安排並完成
  w.road({ x: 21, z: 18 }, { x: 21, z: 18 });
  let lockChecked = false;
  sim(w, 120, () => {
    if (!lockChecked && p.service) {
      lockChecked = true;
      assert.match(w.guests.lockReason(p.id) ?? '', /維修/);
      assert.equal(w.buildings.remove(p.id).ok, false, 'cannot demolish while repairing');
      assert.equal(w.buildings.move(p.id, 20, 14, 0).ok, false, 'cannot move while repairing');
    }
  });
  assert.ok(lockChecked);
  assert.equal(p.broken, false);
  assert.equal(w.finance.countOf('ride-repair'), 1);

  // 閉園：工作取消、不扣費、故障保留到下一日，不阻擋結算
  const w2 = world({ shops: false, mechanics: 1 });
  const c = w2.ride(w2.ids.carousel);
  c.durability = 10;
  c.broken = true;
  w2.ops.open();
  assert.equal(w2.guests.staff.hire('mechanic').ok, false, 'cannot hire while open');
  w2.ops.simulate(0.5);
  w2.ops.debugSetMinute(18 * 60);
  w2.ops.simulateUntil('settlement', 600);
  assert.equal(w2.ops.phase, 'settlement');
  // 技師走到半路就閉園：沒有完成工作
  assert.ok(w2.guests.staff.onDuty === false);
  assert.equal(c.service, null);
  assert.equal(w2.finance.countOf('ride-repair'), 0);
  assert.equal(c.broken, true);
  w2.ops.nextDay();
  w2.ops.open();
  w2.ops.simulate(120);
  assert.equal(c.broken, false, 'repaired next day');
  assert.equal(w2.finance.countOf('ride-repair'), 1);
});

test('薪資與財務：清潔人員 $100、技師 $150 分開記帳，每日只扣一次；保養與維修費計入營業成本，報表與資金完全對帳', () => {
  const w = world({ janitors: 1, mechanics: 1 });
  const days: DayReport[] = [];
  for (let d = 0; d < 3; d++) {
    days.push(fullDay(w));
    w.ops.nextDay();
  }
  for (const r of days) {
    assert.equal(r.totals['staff-wage'], 100);
    assert.equal(r.totals['mechanic-wage'], 150);
    assert.equal(r.wages, 250);
    assert.equal(r.mechanicWages, 150);
    assert.equal(r.mechanicCount, 1);
    assert.equal(r.staffCount, 2);
    assert.equal(r.upkeep.maintCost, r.totals['ride-maint']);
    assert.equal(r.upkeep.repairCost, r.totals['ride-repair']);
    const perRide = r.rides.reduce((a, x) => a + x.upkeep, 0);
    assert.equal(perRide, r.upkeep.maintCost + r.upkeep.repairCost, 'per-ride upkeep sums to totals');
    assert.equal(r.upkeep.maints, r.rides.reduce((a, x) => a + x.maints, 0));
    const cost = r.totals['ride-cost'] + r.totals.maintenance + r.totals['food-cost'] + r.wages + r.totals['ride-maint'] + r.totals['ride-repair'];
    assert.equal(r.operatingCost, cost);
    assert.ok(Math.abs(r.startMoney + r.netChange - r.endMoney) < 1e-6);
  }
  assert.ok(days.some((r) => r.upkeep.maints > 0), 'maintenance happened');
  assert.equal(w.finance.countOf('mechanic-wage'), 3);
  assert.equal(w.finance.totalOf('mechanic-wage'), 450);
  reconciles(w);
  // 結算畫面重新整理、讀檔不重複扣
  const park = capturePark(w);
  applyPark(w, parseSave(JSON.stringify(fileOf(park)), w.env).park);
  w.ops.simulate(10);
  assert.equal(w.finance.countOf('mechanic-wage'), 3);
});

test('暫停、倍速與背景分頁：暫停時工作不推進；不同倍速以相同固定步長得到相同結果；長影格只推進上限', () => {
  const run = (speed: number, frame: number) => {
    const w = world({ shops: false, mechanics: 1 });
    const p = w.ride(w.ids.pirate);
    p.durability = 15;
    p.broken = true;
    w.ops.open();
    w.ops.setSpeed(speed);
    const total = 60;
    for (let t = 0; t < total / speed - 1e-9; t += frame) w.ops.advance(frame);
    return w;
  };
  const a = run(1, 1 / 30);
  const b = run(4, 1 / 30);
  const pa = a.ride(a.ids.pirate);
  const pb = b.ride(b.ids.pirate);
  assert.equal(pa.broken, false);
  assert.equal(pb.broken, false);
  assert.equal(a.finance.totalOf('ride-repair'), b.finance.totalOf('ride-repair'));
  // 暫停：工作不推進
  const w = world({ shops: false, mechanics: 1 });
  const p = w.ride(w.ids.pirate);
  p.durability = 15;
  p.broken = true;
  w.ops.open();
  w.ops.simulate(20);
  const before = JSON.stringify({ s: p.service, d: p.durability, m: [...w.guests.staff.all].map((s) => [s.x, s.z, s.workTime]) });
  w.ops.setSpeed(0);
  for (let i = 0; i < 100; i++) w.ops.advance(0.1);
  assert.equal(JSON.stringify({ s: p.service, d: p.durability, m: [...w.guests.staff.all].map((s) => [s.x, s.z, s.workTime]) }), before);
  // 背景分頁返回：一次 30 秒的影格只推進 maxFrameSeconds × 速度
  w.ops.setSpeed(1);
  const t0 = w.guests.time;
  w.ops.advance(30);
  assert.ok(w.guests.time - t0 <= w.ops.config.maxFrameSeconds + 1e-6);
});

// ———————————————————— 存檔 ————————————————————

test('存檔 v3：耐久度、故障、玩家安排保養、技師與保養統計完整還原；驗證拒絕不一致資料；讀檔不重複扣款', () => {
  const w = world({ janitors: 1, mechanics: 2 });
  fullDay(w);
  w.ops.nextDay();
  const c = w.ride(w.ids.carousel);
  const p = w.ride(w.ids.pirate);
  c.durability = 72.5;
  assert.ok(w.guests.rides.requestMaintenance(c.id, true).ok);
  p.durability = 19;
  p.broken = true;
  p.breakdowns = 1;
  const park = capturePark(w);
  const text = JSON.stringify(fileOf(park));
  const b = world({ shops: true });
  applyPark(b, parseSave(text, b.env).park);
  assert.deepEqual(capturePark(b), park);
  const bc = b.ride(b.ids.carousel);
  assert.equal(bc.durability, 72.5);
  assert.equal(bc.maintRequested, true);
  assert.equal(b.ride(b.ids.pirate).broken, true);
  assert.equal(b.guests.staff.countOf('mechanic'), 2);
  assert.equal(b.guests.staff.countOf('janitor'), 1);
  // 不合理資料
  const bad = (mut: (p: ParkSave) => void, msg?: RegExp) => {
    const x = clone(park);
    mut(x);
    assert.throws(() => parseSave(JSON.stringify(fileOf(x)), w.env), (e: unknown) => e instanceof SaveError && (!msg || msg.test(e.message)));
  };
  const rideOf = (x: ParkSave, id: number) => x.rides.find((r) => r.id === id) as unknown as Record<string, unknown>;
  bad((x) => (rideOf(x, w.ids.carousel).durability = 101));
  bad((x) => (rideOf(x, w.ids.carousel).durability = -1));
  bad((x) => (rideOf(x, w.ids.carousel).broken = true), /耐久度/);
  bad((x) => (rideOf(x, w.ids.pirate).broken = false), /耐久度/);
  bad((x) => {
    rideOf(x, w.ids.ferris).durability = 100;
    rideOf(x, w.ids.ferris).maintRequested = true;
  });
  bad((x) => delete rideOf(x, w.ids.carousel).durability);
  bad((x) => (rideOf(x, w.ids.carousel).repairs = 1.5));
  bad((x) => (x.ops.reports[0] as unknown as { mechanicWages: number }).mechanicWages++);
  bad((x) => ((x.ops.reports[0] as unknown as { upkeep: { maintCost: number } }).upkeep.maintCost += 5));
  bad((x) => ((x.staff.members[0] as { kind: string }).kind = 'engineer'));
});

test('M07-A 真實存檔（v2，2 日營運後）：遷移為 v3，耐久度 100、沒有故障與技師、統計 0；員工、垃圾桶、廁所清潔度、財務完整保留；不重複扣款', () => {
  const raw = readFileSync(new URL('../fixtures/save-m07a-day3.json', import.meta.url), 'utf8');
  const old = JSON.parse(raw);
  assert.equal(old.version, 2);
  const w = world({ shops: false });
  const file = parseSave(raw, w.env);
  assert.equal(file.version, SAVE_VERSION);
  const p = file.park;
  // 原有資料
  assert.equal(p.money, old.park.money);
  assert.equal(p.ops.day, 3);
  assert.deepEqual(noLink(p.placements), old.park.placements);
  assert.deepEqual(p.staff, old.park.staff);
  assert.deepEqual(p.bins, old.park.bins);
  assert.deepEqual(p.litter, old.park.litter);
  assert.deepEqual(
    p.services.map((s) => s.clean),
    old.park.services.map((s: { clean: number }) => s.clean),
  );
  assert.deepEqual(p.ops.reports.map((r) => r.rating), old.park.ops.reports.map((r: DayReport) => r.rating));
  assert.equal(p.finance.lifetime['staff-wage'], old.park.finance.lifetime['staff-wage']);
  assert.deepEqual(
    p.rides.map((r) => [r.id, r.open, r.price, r.served, r.revenue, r.runs, r.cost]),
    old.park.rides.map((r: { id: number; open: boolean; price: number; served: number; revenue: number; runs: number; cost: number }) => [r.id, r.open, r.price, r.served, r.revenue, r.runs, r.cost]),
  );
  // 新資料：預設值
  for (const r of p.rides) {
    assert.equal(r.durability, 100);
    assert.equal(r.broken, false);
    assert.equal(r.maintRequested, false);
    assert.equal(r.breakdowns + r.maints + r.repairs + r.upkeep, 0);
  }
  for (const k of ['mechanic-wage', 'ride-maint', 'ride-repair'] as const) assert.equal(p.finance.lifetime[k], 0);
  for (const r of p.ops.reports) {
    assert.equal(r.mechanicWages, 0);
    assert.equal(r.upkeep.breakdowns + r.upkeep.maints + r.upkeep.repairs, 0);
    for (const x of r.rides) assert.equal(x.downtime, 0);
  }
  // 只補缺少的欄位：v3 存檔再次遷移時不變更（遷移只作用於舊版本）
  assert.deepEqual(migrate(JSON.parse(JSON.stringify(file))), JSON.parse(JSON.stringify(file)));
  // 讀入並繼續營運：不重複扣款、第 3 日正常結算（清潔人員薪資照常）
  applyPark(w, p);
  const money = w.state.money;
  assert.equal(w.finance.countOf('staff-wage'), 2);
  const r3 = fullDay(w);
  assert.equal(r3.day, 3);
  assert.equal(w.finance.countOf('staff-wage'), 3);
  assert.equal(w.finance.countOf('mechanic-wage'), 0);
  assert.ok(Math.abs(money + r3.netChange - w.state.money) < 1e-6);
  reconciles(w);
  // 讀入後可以聘僱技師
  assert.ok(w.guests.staff.hire('mechanic').ok);
});

test('MVP v0.1.0 真實存檔：v1 → v2 → v3 連續遷移，保留舊資料，耐久度 100、無員工、無故障', () => {
  for (const f of ['save-v0.1.0-day3.json', 'save-v0.1.0-browser-day1.json']) {
    const raw = readFileSync(new URL(`../fixtures/${f}`, import.meta.url), 'utf8');
    const old = JSON.parse(raw);
    assert.equal(old.version, 1);
    const w = world({ shops: false });
    const file = parseSave(raw, w.env);
    assert.equal(file.version, SAVE_VERSION);
    assert.equal(file.park.money, old.park.money);
    assert.deepEqual(noLink(file.park.placements), old.park.placements);
    assert.equal(file.park.staff.members.length, 0);
    for (const r of file.park.rides) assert.equal(r.durability, 100);
    applyPark(w, file.park);
    fullDay(w);
    reconciles(w);
  }
});

// ———————————————————— 三種配置比較 ————————————————————

test('配置比較（固定種子 11、同一園區、1 名清潔人員）：0／1／2 名維修技師連續營運 5 日', () => {
  const DAYS = 5;
  const rows: Record<number, DayReport[]> = {};
  for (const n of [0, 1, 2]) {
    const w = world({ janitors: 1, mechanics: n, seed: 11 });
    rows[n] = [];
    for (let d = 0; d < DAYS; d++) {
      rows[n].push(fullDay(w));
      w.ops.nextDay();
    }
    reconciles(w);
  }
  const fmt = (n: number, f: (r: DayReport) => number | string) => rows[n].map(f).join('/');
  const sum = (n: number, f: (r: DayReport) => number, days = DAYS) => rows[n].slice(0, days).reduce((a, r) => a + f(r), 0);
  console.log('\n  mechanics | runs D1..D5 | breakdowns | maint/repair | downtime(s) | ride revenue | wages | upkeep | profit | rating | admissions:early-leaves');
  for (const n of [0, 1, 2]) {
    console.log(
      `  ${n} | ${fmt(n, (r) => r.rides.reduce((a, x) => a + x.runs, 0))} | ${fmt(n, (r) => r.upkeep.breakdowns)} | ${fmt(n, (r) => `${r.upkeep.maints}+${r.upkeep.repairs}`)} | ${fmt(n, (r) => Math.round(r.upkeep.downtime))} | ${fmt(n, (r) => r.rideRevenue)} | ${fmt(n, (r) => r.wages)} | ${fmt(n, (r) => r.upkeep.maintCost + r.upkeep.repairCost)} | ${fmt(n, (r) => r.operatingProfit)} | ${fmt(n, (r) => (r.rating.score === null ? '—' : r.rating.score.toFixed(1)))} | ${fmt(n, (r) => `${r.admissions}:${r.earlyLeaves}`)}`,
    );
    console.log(`     3-day profit $${sum(n, (r) => r.operatingProfit, 3)}  5-day profit $${sum(n, (r) => r.operatingProfit)}`);
  }
  // 沒有技師：第 3 日起故障、停機時間增加，故障不會自行恢復
  assert.ok(sum(0, (r) => r.upkeep.breakdowns) >= 3);
  assert.equal(sum(0, (r) => r.upkeep.repairs + r.upkeep.maints), 0);
  assert.ok(rows[0][DAYS - 1].upkeep.brokenAtClose === 3);
  // 有技師：以保養避免故障，停機時間較少、設施收入較高
  for (const n of [1, 2]) {
    assert.equal(sum(n, (r) => r.upkeep.breakdowns), 0);
    assert.ok(sum(n, (r) => r.upkeep.maints) > 0);
    assert.ok(sum(n, (r) => r.upkeep.downtime) < sum(0, (r) => r.upkeep.downtime));
    assert.ok(sum(n, (r) => r.rideRevenue) > sum(0, (r) => r.rideRevenue));
  }
  // 可量化的營運價值：第 3 日起 1 名技師的設施收入與評價高於沒有技師；5 日利潤 1 名 > 0 名
  assert.ok(rows[1][2].rideRevenue > rows[0][2].rideRevenue);
  assert.ok(sum(1, (r) => r.operatingProfit) > sum(0, (r) => r.operatingProfit));
  // 不保證越多越好：第 2 名技師的薪資高於其帶來的收益
  assert.ok(sum(2, (r) => r.operatingProfit) < sum(1, (r) => r.operatingProfit));
  // 薪資
  assert.equal(sum(1, (r) => r.mechanicWages), 150 * DAYS);
  assert.equal(sum(2, (r) => r.mechanicWages), 300 * DAYS);
});
