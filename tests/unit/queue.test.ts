import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createInitialPark } from '../../src/map/parkLayout.ts';
import { GameState } from '../../src/state/GameState.ts';
import { getFacility } from '../../src/build/catalog.ts';
import { accessTiles, type Rotation } from '../../src/build/footprint.ts';
import { ParkBuildings, type Placement } from '../../src/build/ParkBuildings.ts';
import { RoadNetwork } from '../../src/build/RoadNetwork.ts';
import { GuestManager } from '../../src/guests/GuestManager.ts';
import { DEFAULT_GUEST_CONFIG } from '../../src/guests/guestConfig.ts';
import { Finance, type FinanceRecord } from '../../src/economy/Finance.ts';
import { GROUP_RULES } from '../../src/guests/groups.ts';
import { GameClock, ParkOps, type DayReport } from '../../src/economy/ParkOps.ts';
import { applyPark, capturePark } from '../../src/save/parkSave.ts';
import { parseSave, SAVE_FORMAT, SAVE_VERSION, SaveError, type ParkSave, type SaveFile } from '../../src/save/saveFormat.ts';
import { QUEUE_PATH_RULES, queueLineIssue, queuePathCapacity } from '../../src/rides/queuePath.ts';
import { DISPATCH_RULES, RIDE_SPECS } from '../../src/rides/rideConfig.ts';
import type { Guest } from '../../src/guests/Guest.ts';

/**
 * M11：專用排隊道路與獨立出入口。
 * 測試園區：道路 (15,29)→(15,22)、(8,22)→(26,22)；旋轉木馬 (16,14)（入口外側 (17,18)、出口外側 (18,18)），
 * 出口道路 (18,18)→(18,21) 接回 z=22 的公共道路；排隊道 (17,18)→(17,20)→(14,20)→(14,21)（共 7 格，排隊入口 (14,22)）。
 */
type XZ = { x: number; z: number };
const QUEUE_END: XZ = { x: 14, z: 21 };
const STEP_S = DEFAULT_GUEST_CONFIG.fixedStep;

function world(o: { seed?: number; queue?: boolean; groups?: boolean } = {}) {
  const layout = createInitialPark();
  const state = new GameState();
  const clock = new GameClock();
  const finance = new Finance(state, clock);
  const records: FinanceRecord[] = [];
  finance.subscribe((r) => records.push(r));
  const buildings = new ParkBuildings(layout.map, layout.entrance, finance);
  const network = new RoadNetwork(layout.map, layout.entrance, buildings);
  const guests = new GuestManager(buildings, network, layout.entrance, DEFAULT_GUEST_CONFIG, o.seed ?? 5);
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
  road({ x: 15, z: 29 }, { x: 15, z: 22 });
  road({ x: 8, z: 22 }, { x: 26, z: 22 });
  const carousel = put('carousel', 16, 14);
  road({ x: 18, z: 18 }, { x: 18, z: 21 });
  const id = carousel.id;
  if (o.queue !== false) {
    for (const to of [{ x: 17, z: 20 }, { x: 14, z: 20 }, QUEUE_END]) {
      const r = guests.extendQueue(id, to);
      assert.ok(r.ok, `queue → ${to.x},${to.z}: ${r.reason}`);
    }
  }
  const env = { map: layout.map, entrance: layout.entrance };
  return { layout, env, state, clock, finance, records, buildings, network, guests, ops, id, road, put, land: layout.land, map: layout.map };
}
type World = ReturnType<typeof world>;

const save = (w: World) => capturePark({ ...w, land: w.land } as never) as ParkSave;
const file = (park: ParkSave): SaveFile => ({ format: SAVE_FORMAT, version: SAVE_VERSION, gameVersion: 'test', savedAt: '2026-12-17T12:00:00.000Z', revision: 1, saveId: 'queue-test', park });
const load = (w: World, park: ParkSave) => applyPark({ ...w, land: w.land } as never, parseSave(JSON.stringify(file(park)), w.env).park);
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));
const LINE: XZ[] = [
  { x: 17, z: 18 },
  { x: 17, z: 19 },
  { x: 17, z: 20 },
  { x: 16, z: 20 },
  { x: 15, z: 20 },
  { x: 14, z: 20 },
  { x: 14, z: 21 },
];
const isLine = (x: number, z: number) => LINE.some((c) => c.x === x && c.z === z);

/** 遊客站在排隊道地格上時，必須是此設施隊伍中的遊客（或由排隊道退出／入口側離開中） */
function checkNoShortcut(w: World, where: string) {
  const r = w.guests.rides.get(w.id)!;
  for (const g of w.guests.all) {
    const tx = Math.floor(g.x);
    const tz = Math.floor(g.z);
    if (!isLine(tx, tz)) continue;
    const ok = r.queue.includes(g) || r.boarders.includes(g) || r.exiting.includes(g) || g.state === 'queuing' || g.state === 'boarding' || g.exitFrom === w.id;
    assert.ok(ok, `${where}：遊客 #${g.id}（${g.state}）不屬於隊伍卻在排隊道 (${tx},${tz})`);
  }
}

test('M11 排隊道：$75／格、經錢包扣款；地格依順序保存；不是公共道路（不可行走）；設施改由排隊入口連接', () => {
  const before = world({ queue: false });
  const w = world();
  const r = w.guests.rides.get(w.id)!;
  assert.equal(before.state.money - w.state.money, LINE.length * QUEUE_PATH_RULES.cost);
  assert.equal(QUEUE_PATH_RULES.cost, 75);
  assert.deepEqual(r.queueLine, LINE);
  assert.equal(w.guests.rides.queueMode(r), 'path');
  assert.equal(r.queueIssue, null);
  assert.deepEqual(r.queueEntry, { tile: { x: 14, z: 22 }, dir: 2 });
  for (const c of LINE) {
    assert.equal(w.buildings.occupantAt(c.x, c.z)?.def.id, 'queue-path');
    assert.equal(w.network.isWalkable(c.x, c.z), false, `排隊道 ${c.x},${c.z} 不是公共道路`);
  }
  // 設施入口外側是排隊道（不是道路），但以排隊入口連接：不列為未連接
  assert.equal(r.connected, true);
  assert.ok(!w.network.disconnectedFacilities.some((p) => p.id === w.id));
  assert.equal(w.network.isFacilityConnected(r.placement), true);
  // 交易紀錄：每格一筆建造支出
  const tx = w.records.filter((t) => t.kind === 'build' && t.amount === -75);
  assert.equal(tx.length, LINE.length);
  // 規劃不扣款：資金不足、不能建在道路上、不能重複／不相鄰
  const money = w.state.money;
  assert.match(w.guests.planQueue(w.id, { x: 14, z: 22 }).reason!, /.+/);
  assert.equal(w.state.money, money);
  assert.equal(queueLineIssue([{ x: 0, z: 0 }, { x: 2, z: 0 }]) !== null, true);
  assert.equal(queueLineIssue([{ x: 0, z: 0 }, { x: 1, z: 0 }, { x: 0, z: 0 }]) !== null, true);
  // 不能移動
  const q = w.buildings.occupantAt(14, 21)!;
  assert.equal(w.buildings.move(q.id, 10, 10, 0).ok, false);
});

test('M11 排隊道：容量＝內側排隊線＋每格 2 人，受每座上限 96 與園區容量限制；簡易模式維持原本的 queueMax', () => {
  const w = world();
  const r = w.guests.rides.get(w.id)!;
  const internal = RIDE_SPECS.carousel.queueMax;
  // 內側：設施內排隊線實際可站人數（不超過 queueMax）
  const slots = w.guests.rides.internalSlots(r);
  assert.ok(slots >= 1 && slots <= internal);
  assert.equal(w.guests.rides.queueCapacity(r), Math.min(slots + LINE.length * 2, 96, DEFAULT_GUEST_CONFIG.maxGuests));
  assert.equal(queuePathCapacity(24, 7, 50), 38);
  assert.equal(queuePathCapacity(24, 48, 150), 96);
  assert.equal(queuePathCapacity(24, 48, 50), 50);
  const s = world({ queue: false });
  assert.equal(s.guests.rides.queueCapacity(s.guests.rides.get(s.id)!), internal);
  assert.equal(s.guests.rides.queueMode(s.guests.rides.get(s.id)!), 'simple');
});

test('M11 排隊道：遊客由排隊入口進入、FIFO 前進不重疊不插隊、不超過容量；搭乘後由出口回公共道路；一般遊客不把排隊道當捷徑', () => {
  const w = world({ seed: 9 });
  const rs = w.guests.rides;
  const r = rs.get(w.id)!;
  assert.ok(w.ops.open());
  let maxQueue = 0;
  let maxOnPath = 0;
  let lastServed = 0;
  let orderChecks = 0;
  for (let t = 0; t < 240; t++) {
    w.guests.simulate(1);
    checkNoShortcut(w, `t=${t}`);
    maxQueue = Math.max(maxQueue, r.queue.length);
    maxOnPath = Math.max(maxOnPath, rs.queuePathGuests(r));
    assert.ok(r.queue.length <= rs.queueCapacity(r), `隊伍 ${r.queue.length} 超過容量 ${rs.queueCapacity(r)}`);
    // 已抵達隊伍位置的遊客：依加入順序，沿排隊路線的位置（queueS，越大越靠近設施）嚴格遞減（不插隊），
    // 相鄰間距不小於設施內排隊線間距的 90%（排隊道上為 0.5 格），不重疊
    const settled = r.queue.filter((g) => g.routeIndex >= g.route.length && g.state === 'queuing');
    for (let i = 1; i < settled.length; i++) {
      const a = settled[i - 1]!;
      const b = settled[i]!;
      const gap = a.queueS - b.queueS;
      assert.ok(gap >= r.layout.spacing * 0.9, `t=${t} 遊客 #${a.id}（s=${a.queueS.toFixed(2)}）、#${b.id}（s=${b.queueS.toFixed(2)}）順序或間距錯誤`);
      if (b.queueS < r.extLength && a.queueS < r.extLength) assert.ok(gap >= QUEUE_PATH_RULES.spacing * 0.9, `t=${t} 排隊道上 #${a.id}、#${b.id} 間距 ${gap.toFixed(2)} ext=${r.extLength.toFixed(2)} slots=${rs.internalSlots(r)} q=${r.queue.map((g) => `${g.id}:${g.queueS.toFixed(2)}:${g.routeIndex}/${g.route.length}`).join(",")}`);
      orderChecks++;
    }
    lastServed = r.served;
  }
  assert.ok(maxOnPath > 0, `排隊道上曾有遊客（最多 ${maxOnPath}）`);
  assert.ok(maxQueue > RIDE_SPECS.carousel.capacity, `隊伍曾超過一輪座位（最多 ${maxQueue}）`);
  assert.ok(lastServed > 0, '有遊客完成搭乘');
  assert.ok(orderChecks > 0);
  // 搭乘的票價只在登乘時收一次（每筆一位遊客，同一遊客同一輪不重複）
  const fares = w.records.filter((t) => t.kind === 'ride-fare');
  assert.ok(fares.length >= r.served && fares.length <= r.served + RIDE_SPECS.carousel.capacity, `${fares.length} vs ${r.served}`);
});

test('M11 排隊道：路線失效（排隊入口道路拆除）時停止接收新遊客、顯示原因，不會自動改回簡易排隊；修復後恢復', () => {
  const w = world();
  const rs = w.guests.rides;
  const r = rs.get(w.id)!;
  // 拆除排隊入口前的道路 (14,22)
  const road = w.buildings.occupantAt(14, 22)!;
  assert.ok(w.buildings.remove(road.id).ok);
  assert.equal(r.queueIssue, '排隊道末端未連接公共道路');
  assert.equal(rs.queueMode(r), 'path', '不自動改回簡易排隊');
  assert.equal(rs.accepting(r), false);
  assert.equal(rs.unavailable(w.id, { money: 1000, tolerance: 1 } as Guest), 'disconnected');
  assert.equal(r.connected, false);
  // 西側 (13,21) 補一段道路：仍只接到已與園區斷開的 (8..13,22)，排隊入口存在但無法從園區入口抵達 → 設施未連接
  w.road({ x: 13, z: 21 }, { x: 13, z: 21 });
  assert.equal(r.queueIssue, null);
  assert.deepEqual(r.queueEntry?.tile, { x: 13, z: 21 });
  assert.equal(r.connected, false);
  assert.equal(rs.unavailable(w.id, { money: 1000, tolerance: 1 } as Guest), 'disconnected');
  // 重建 (14,22)：排隊入口（優先直行方向）回到南側，恢復連接
  w.road({ x: 14, z: 22 }, { x: 14, z: 22 });
  assert.equal(r.queueIssue, null);
  assert.deepEqual(r.queueEntry?.tile, { x: 14, z: 22 });
  assert.equal(rs.unavailable(w.id, { money: 1000, tolerance: 1 } as Guest), null);
  assert.equal(r.connected, true);
  // 出口道路斷開：需要獨立的離場路線
  const ex = w.buildings.occupantAt(18, 20)!;
  assert.ok(w.buildings.remove(ex.id).ok);
  assert.match(r.queueIssue!, /出口未連接公共道路/);
  assert.equal(rs.unavailable(w.id, { money: 1000, tolerance: 1 } as Guest), 'disconnected');
  // 營業中：失效的設施不接受排隊（不會改回簡易排隊）
  assert.ok(w.ops.open());
  assert.equal(rs.accepting(r), false);
  w.guests.simulate(60);
  assert.equal(r.queue.length, 0);
  assert.equal(rs.queueMode(r), 'path');
});

test('M11 排隊道：只能由末端拆除（退 50%）、有遊客時不能拆除或清除、有排隊道的設施須先清除；清除後回到簡易排隊', () => {
  const w = world({ seed: 3 });
  const rs = w.guests.rides;
  const r = rs.get(w.id)!;
  const mid = w.buildings.occupantAt(16, 20)!;
  assert.match(w.buildings.remove(mid.id).reason!, /末端/);
  assert.match(w.buildings.remove(w.id).reason!, /清除排隊道/);
  // 末端可拆除：退 50%
  const end = w.buildings.occupantAt(14, 21)!;
  const money = w.state.money;
  const res = w.buildings.remove(end.id);
  assert.ok(res.ok);
  assert.equal(w.state.money - money, res.refund);
  assert.equal(res.refund, w.buildings.refundFor({ ...end, paid: 75 } as Placement));
  assert.equal(r.queueLine.length, LINE.length - 1);
  // 末端 (14,20) 南側 (14,21) 已不是道路，西側／北側也不是 → 末端未連接
  assert.equal(r.queueIssue, '排隊道末端未連接公共道路');
  assert.ok(w.guests.extendQueue(w.id, QUEUE_END).ok);
  assert.equal(r.queueIssue, null);
  // 有遊客排隊時不能拆除末端或清除
  assert.ok(w.ops.open());
  for (let t = 0; t < 200 && !rs.queuePathGuests(r); t++) w.guests.simulate(1);
  assert.ok(rs.queuePathGuests(r) > 0, '有遊客走上排隊道');
  const end2 = w.buildings.occupantAt(14, 21)!;
  assert.match(w.buildings.remove(end2.id).reason!, /排隊道上有遊客/);
  assert.equal(w.guests.clearQueue(w.id).ok, false);
  assert.equal(w.guests.planQueue(w.id, { x: 13, z: 21 }).ok, false);
  // 停止營運：未付款的排隊遊客沿排隊道退出（不卡住），之後即可清除
  assert.ok(w.guests.setRideOpen(w.id, false));
  for (let t = 0; t < 120 && (r.queue.length || rs.queuePathGuests(r)); t++) w.guests.simulate(1);
  assert.equal(r.queue.length, 0, '隊伍清空');
  assert.equal(rs.queuePathGuests(r), 0);
  checkNoShortcut(w, '停止營運後');
  const refund = r.queueLine.reduce((s, c) => s + w.buildings.refundFor(w.buildings.occupantAt(c.x, c.z)!), 0);
  const m2 = w.state.money;
  const c = w.guests.clearQueue(w.id);
  assert.ok(c.ok, c.reason ?? '');
  assert.equal(c.removed, LINE.length);
  assert.equal(c.refund, refund);
  assert.equal(w.state.money - m2, refund);
  assert.equal(rs.queueMode(r), 'simple');
  for (const p of LINE) assert.equal(w.buildings.occupantAt(p.x, p.z), undefined);
  // 簡易模式下入口外側不是道路：設施未連接
  assert.equal(r.connected, false);
});

test('M11 排隊道：閉園時排隊道上的遊客全部離開、結算不會卡住；已付款乘客完成本輪', () => {
  const w = world({ seed: 4 });
  assert.ok(w.ops.open());
  w.ops.simulateUntil('settlement', 4000);
  assert.equal(w.ops.phase, 'settlement');
  const rep = w.ops.lastReport as DayReport;
  const r = w.guests.rides.get(w.id)!;
  assert.equal(r.queue.length, 0);
  assert.equal([...w.guests.all].length, 0, '園內沒有遊客');
  assert.ok(rep.admissions > 0);
  // 財務對帳：搭乘收入＝ride-fare 交易
  const fares = w.records.filter((t) => t.kind === 'ride-fare' && t.day === rep.day).reduce((s, t) => s + t.amount, 0);
  assert.equal(rep.totals['ride-fare'], fares);
});

test('M11 排隊道：存檔保存地格順序與發車設定（v10），讀檔還原連接與容量；不屬於排隊道的地格或不連續的路線驗證失敗', () => {
  const w = world();
  assert.ok(w.guests.rides.setDispatch(w.id, { minLoad: 50, maxWait: 15 }));
  const p = save(w);
  const rideSave = p.rides.find((x) => x.id === w.id)!;
  assert.deepEqual(rideSave.queueLine, LINE);
  assert.deepEqual(rideSave.dispatch, { minLoad: 50, maxWait: 15 });
  const w2 = world({ queue: false });
  load(w2, p);
  const r2 = w2.guests.rides.get(w.id)!;
  assert.deepEqual(r2.queueLine, LINE);
  assert.equal(r2.queueIssue, null);
  assert.deepEqual(r2.dispatch, { minLoad: 50, maxWait: 15 });
  assert.equal(r2.connected, true);
  assert.equal(w2.guests.rides.queueCapacity(r2), w.guests.rides.queueCapacity(w.guests.rides.get(w.id)!));
  // 存檔內容不包含遊客位置等衍生資料
  assert.equal(JSON.stringify(rideSave).includes('extPts'), false);
  // 驗證：排隊道地格必須是排隊道建築
  const bad1 = clone(p);
  bad1.rides.find((x) => x.id === w.id)!.queueLine[2] = { x: 15, z: 25 };
  assert.throws(() => parseSave(JSON.stringify(file(bad1)), w.env), SaveError);
  // 不連續
  const bad2 = clone(p);
  const l2 = bad2.rides.find((x) => x.id === w.id)!.queueLine;
  l2.splice(1, 1);
  assert.throws(() => parseSave(JSON.stringify(file(bad2)), w.env), SaveError);
  // 發車設定不在選項中
  const bad3 = clone(p);
  (bad3.rides.find((x) => x.id === w.id)!.dispatch as { minLoad: number }).minLoad = 60;
  assert.throws(() => parseSave(JSON.stringify(file(bad3)), w.env), SaveError);
  // 排隊道建築不屬於任何設施
  const bad4 = clone(p);
  bad4.rides.find((x) => x.id === w.id)!.queueLine.pop();
  assert.throws(() => parseSave(JSON.stringify(file(bad4)), w.env), SaveError);
});

test('M11 發車設定：只接受 25／50／75／100% 與 5／10／15 秒；登乘中變更於下一輪套用；預設維持原行為', () => {
  const w = world({ queue: false });
  const rs = w.guests.rides;
  const r = rs.get(w.id)!;
  assert.deepEqual(r.dispatch, DISPATCH_RULES.defaults);
  assert.deepEqual(DISPATCH_RULES.defaults, { minLoad: 100, maxWait: 5 });
  assert.equal(rs.setDispatch(w.id, { minLoad: 60 as never }), false);
  assert.equal(rs.setDispatch(w.id, { maxWait: 7 as never }), false);
  assert.ok(rs.setDispatch(w.id, { minLoad: 25 }));
  assert.deepEqual(r.dispatch, { minLoad: 25, maxWait: 5 });
  assert.ok(rs.setDispatch(w.id, { maxWait: 10 }));
  assert.equal(rs.boardWindow(r), 10);
});

/** 單一設施、固定種子：記錄每輪登乘人數與第一位登乘到發車的時間 */
function runDispatch(seed: number, d: { minLoad: 25 | 50 | 75 | 100; maxWait: 5 | 10 | 15 }) {
  const w = world({ seed, queue: false });
  w.road({ x: 17, z: 18 }, { x: 17, z: 21 });
  const rs = w.guests.rides;
  const r = rs.get(w.id)!;
  assert.ok(rs.setDispatch(w.id, d));
  assert.ok(w.ops.open());
  const loads: number[] = [];
  const waits: number[] = [];
  let phase = r.phase;
  let start: number | null = null;
  let closed = false;
  let t = 0;
  const STEP = DEFAULT_GUEST_CONFIG.fixedStep;
  for (let i = 0; i < 20 * 60 * 30; i++) {
    w.guests.step(STEP);
    t += STEP;
    // 發車等待＝第一位登乘（進入登乘階段）到停止接受登乘；之後只等已登乘者走到座位
    if (phase !== 'boarding' && r.phase === 'boarding') {
      start = t;
      closed = false;
    }
    if (r.phase === 'boarding' && r.admissionClosed && !closed && start !== null) {
      closed = true;
      waits.push(t - start);
    }
    if (phase !== 'running' && r.phase === 'running') loads.push(rs.riders(r));
    phase = r.phase;
    if (w.ops.phase !== 'open') break;
  }
  return { loads, waits, runs: loads.length };
}

test('M11 發車設定：最長等待到達且至少一位乘客就發車（不會永久停擺）；最低登乘比例只作為提前發車門檻', () => {
  const base = runDispatch(21, { minLoad: 100, maxWait: 5 });
  const long = runDispatch(21, { minLoad: 100, maxWait: 15 });
  const early = runDispatch(21, { minLoad: 25, maxWait: 15 });
  for (const [name, x] of Object.entries({ base, long, early })) {
    assert.ok(x.runs > 3, `${name} 有運轉 ${x.runs}`);
    assert.ok(x.loads.every((n) => n >= 1), `${name} 每輪至少一位乘客`);
  }
  const cap = RIDE_SPECS.carousel.capacity;
  // 等待時間不超過最長等待（加上一個登乘步的容差）
  for (const w of base.waits) assert.ok(w <= 5 + 2 * STEP_S, `base wait ${w}`);
  for (const w of long.waits) assert.ok(w <= 15 + 2 * STEP_S, `long wait ${w}`);
  // 等待較久：平均滿座率較高
  const avg = (a: number[]) => a.reduce((s, v) => s + v, 0) / a.length;
  assert.ok(avg(long.loads) >= avg(base.loads), `long ${avg(long.loads)} ≥ base ${avg(base.loads)}`);
  // 提前發車：未坐滿也可能在 15 秒前出發（平均等待不長於 long）
  assert.ok(avg(early.waits) <= avg(long.waits) + 1e-9, `early ${avg(early.waits)} ≤ long ${avg(long.waits)}`);
  assert.ok(early.loads.every((n) => n <= cap));
});

test('M11 排隊道：群組只有要搭乘的成員進入排隊道（未搭乘成員在公共道路等待，不占排隊容量）', () => {
  const w = world({ seed: 12 });
  w.guests.setGroupRules(GROUP_RULES);
  const rs = w.guests.rides;
  const r = rs.get(w.id)!;
  assert.ok(w.ops.open());
  for (let t = 0; t < 300; t++) {
    w.guests.simulate(1);
    for (const g of w.guests.all as Iterable<Guest>) {
      if (g.state === 'group-wait') {
        assert.ok(!isLine(Math.floor(g.x), Math.floor(g.z)), `等待同伴的遊客 #${g.id} 不在排隊道上`);
        assert.ok(!r.queue.includes(g));
      }
    }
  }
  void accessTiles;
});
