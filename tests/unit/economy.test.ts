import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createInitialPark } from '../../src/map/parkLayout.ts';
import { GameState } from '../../src/state/GameState.ts';
import { getFacility } from '../../src/build/catalog.ts';
import { ParkBuildings, type Placement } from '../../src/build/ParkBuildings.ts';
import { RoadNetwork } from '../../src/build/RoadNetwork.ts';
import { GuestManager, type GuestEvent } from '../../src/guests/GuestManager.ts';
import { DEFAULT_GUEST_CONFIG, type GuestConfig } from '../../src/guests/guestConfig.ts';
import { DEFAULT_RIDE_RULES, RIDE_SPECS, type RideRules } from '../../src/rides/rideConfig.ts';
import { Finance, FINANCE_KINDS, summarize } from '../../src/economy/Finance.ts';
import { GameClock, ParkOps, type DayReport } from '../../src/economy/ParkOps.ts';
import { acceptShare, willingToPay } from '../../src/economy/pricing.ts';
import { ECONOMY, clampPrice, fmtClock } from '../../src/economy/economyConfig.ts';

type XZ = { x: number; z: number };
type RideId = 'carousel' | 'ferris-wheel' | 'pirate-ship';
const STEP = DEFAULT_GUEST_CONFIG.fixedStep;

/**
 * 正式營運的測試園區（與 rides.test 相同的道路配置）：
 *  入口主幹道 (15,29)→(15,18)，橫向道路 (8,18)→(24,18)；旋轉木馬 (16,14)、摩天輪 (8,15)、海盜船 (20,15)。
 */
function park(rides: RideId[], opts: { cfg?: Partial<GuestConfig>; rules?: Partial<RideRules>; seed?: number; money?: number } = {}) {
  const layout = createInitialPark();
  const state = new GameState();
  const money0 = state.money;
  const clock = new GameClock();
  const fin = new Finance(state, clock);
  const b = new ParkBuildings(layout.map, layout.entrance, fin);
  const net = new RoadNetwork(layout.map, layout.entrance, b);
  const m = new GuestManager(b, net, layout.entrance, { ...DEFAULT_GUEST_CONFIG, ...opts.cfg }, opts.seed ?? 11, { ...DEFAULT_RIDE_RULES, ...opts.rules });
  b.subscribe(() => {
    net.recompute();
    m.worldChanged();
  });
  const ops = new ParkOps(clock, state, fin, m);
  const events: GuestEvent[] = [];
  m.subscribe((e) => events.push(e));
  const path = getFacility('stone-path');
  const road = (a: XZ, c: XZ) => assert.ok(b.buildPath(path, a, c).ok);
  const put = (id: string, x: number, z: number): Placement => {
    const r = b.place(getFacility(id), x, z, 0);
    assert.ok(r.ok, `place ${id}`);
    return r.ok ? r.placement : (null as never);
  };
  road({ x: 15, z: 29 }, { x: 15, z: 18 });
  road({ x: 8, z: 18 }, { x: 24, z: 18 });
  const placed: Partial<Record<RideId, Placement>> = {};
  if (rides.includes('carousel')) placed.carousel = put('carousel', 16, 14);
  if (rides.includes('ferris-wheel')) placed['ferris-wheel'] = put('ferris-wheel', 8, 15);
  if (rides.includes('pirate-ship')) placed['pirate-ship'] = put('pirate-ship', 20, 15);
  const ride = (id: RideId) => m.rides.get(placed[id]!.id)!;
  // 指定剩餘資金（以建造支出扣除，仍經過記帳）
  if (opts.money !== undefined) assert.ok(fin.spend(state.money - opts.money, { kind: 'build' }));
  return { state, clock, fin, b, net, m, ops, events, ride, placed, road, put, money0, built: state.money };
}
type World = ReturnType<typeof park>;

/** 以指定 FPS 推進現實時間 */
function realtime(w: World, seconds: number, fps = 60) {
  const frames = Math.round(seconds * fps);
  for (let i = 0; i < frames; i++) w.ops.advance(1 / fps);
}

/** 營業一整天（開始營業 → 結算）；回傳報表 */
function fullDay(w: World, maxClosing = 400): DayReport {
  assert.equal(w.ops.phase, 'preparing');
  assert.ok(w.ops.open());
  while (w.ops.phase === 'open') w.ops.step(STEP);
  assert.ok(w.ops.phase === 'closing' || w.ops.phase === 'settlement');
  w.ops.simulateUntil('settlement', maxClosing);
  assert.equal(w.ops.phase, 'settlement', 'closing must finish');
  return w.ops.lastReport!;
}

/** 報表對帳：公式、期初＋淨變化＝期末、與交易紀錄一致 */
function assertReport(r: DayReport) {
  assert.equal(r.operatingRevenue, r.ticketRevenue + r.rideRevenue + r.foodRevenue);
  assert.equal(r.operatingCost, r.rideCosts + r.maintenance + r.foodCost);
  assert.equal(r.foodNet, r.foodRevenue - r.foodCost);
  const svc = r.services.reduce((s, x) => ({ rev: s.rev + x.revenue, cost: s.cost + x.cost }), { rev: 0, cost: 0 });
  assert.equal(svc.rev, r.foodRevenue, 'per-shop revenue sums');
  assert.equal(svc.cost, r.foodCost, 'per-shop cost sums');
  assert.equal(r.operatingProfit, r.operatingRevenue - r.operatingCost);
  assert.equal(r.netChange, r.operatingProfit - r.buildSpend + r.refunds);
  assert.equal(r.endMoney, r.startMoney + r.netChange, `day ${r.day}: start + net == end`);
  assert.equal(r.maintenance, ECONOMY.dailyMaintenance, 'maintenance once');
  const rides = r.rides.reduce((s, x) => ({ rev: s.rev + x.revenue, cost: s.cost + x.cost }), { rev: 0, cost: 0 });
  assert.equal(rides.rev, r.rideRevenue, 'per-ride revenue sums');
  assert.equal(rides.cost, r.rideCosts, 'per-ride cost sums');
  for (const x of r.rides) {
    assert.equal(x.net, x.revenue - x.cost);
    if (x.runs === 0) assert.equal(x.load, null);
    else assert.ok(x.load! > 0 && x.load! <= 1, `load ${x.load}`);
  }
}

/** 全部交易紀錄（含建造）＝資金變化；每位遊客最多一筆門票 */
function assertLedger(w: World) {
  assert.equal(w.state.money - w.money0, w.fin.net, 'ledger net == money delta');
  const tickets = w.fin.entries.filter((e) => e.kind === 'ticket');
  assert.equal(new Set(tickets.map((t) => t.guestId)).size, tickets.length, 'one ticket per guest');
  const ids = w.fin.entries.map((e) => e.id);
  assert.equal(new Set(ids).size, ids.length, 'unique ids');
  for (const e of w.fin.entries) {
    assert.ok(Number.isInteger(e.amount) && e.amount !== 0);
    if (e.kind === 'ticket' || e.kind === 'ride-fare') assert.ok(e.amount > 0 && e.guestId! > 0);
    if (e.kind === 'ride-fare' || e.kind === 'ride-cost') assert.ok(e.facilityId! > 0);
    if (e.kind === 'ride-cost' || e.kind === 'maintenance' || e.kind === 'build') assert.ok(e.amount < 0);
  }
}

// ═══════════ A. 遊戲時間與開閉園 ═══════════

test('初始狀態：Day 1、09:00、準備中；準備中時間不前進、不生成遊客', () => {
  const w = park(['carousel']);
  assert.equal(w.ops.day, 1);
  assert.equal(fmtClock(w.ops.minute), '09:00');
  assert.equal(w.ops.phase, 'preparing');
  assert.equal(w.ops.speed, 1);
  realtime(w, 30);
  assert.equal(fmtClock(w.ops.minute), '09:00');
  assert.equal(w.m.count, 0);
  assert.equal(w.fin.countOf('ticket'), 0);
});

test('1 倍速：完整營業時間（09:00–18:00）＝現實 6 分鐘；2 倍速 3 分鐘、4 倍速 1.5 分鐘', () => {
  for (const [speed, seconds] of [[1, 360], [2, 180], [4, 90]] as const) {
    const w = park([]);
    w.ops.setSpeed(speed);
    w.ops.open();
    realtime(w, seconds / 2);
    assert.equal(fmtClock(w.ops.minute), '13:30', `${speed}x half day`);
    realtime(w, seconds / 2 - 0.5);
    assert.equal(w.ops.phase, 'open', `${speed}x still open just before`);
    assert.ok(w.ops.minute < 18 * 60 && w.ops.minute > 17 * 60 + 50);
    realtime(w, 0.6);
    assert.equal(w.ops.phase === 'closing' || w.ops.phase === 'settlement', true, `${speed}x closed at 18:00`);
    assert.equal(fmtClock(w.ops.minute), '18:00');
  }
});

test('時間與 FPS 無關：30／60／144 FPS 推進相同現實時間得到相同時刻；長時間影格不追趕', () => {
  const minutes = [30, 60, 144].map((fps) => {
    const w = park([]);
    w.ops.open();
    realtime(w, 100, fps);
    return w.ops.minute;
  });
  for (const m of minutes) assert.ok(Math.abs(m - minutes[0]) <= 1.5 * STEP + 1e-9, `${m} vs ${minutes[0]}`);
  assert.ok(Math.abs(minutes[0] - (540 + 150)) <= 0.1);
  // 背景分頁返回：單一大 dt 只推進上限（不產生離線收益）
  const w = park(['carousel']);
  w.ops.open();
  w.ops.setSpeed(4);
  const before = w.ops.minute;
  w.ops.advance(600);
  assert.ok(w.ops.minute - before <= ECONOMY.maxFrameSeconds * 4 * 1.5 + 1e-6);
});

test('暫停：時間、遊客移動、設施運轉與資金全部停止；可繼續建造', () => {
  const w = park(['carousel'], { cfg: { spawnInterval: 0.5 } });
  w.ops.open();
  const r = w.ride('carousel');
  w.ops.simulate(60);
  assert.ok(w.m.count > 0);
  w.ops.setSpeed(0);
  const snap = () => JSON.stringify({ min: w.ops.minute, money: w.state.money, g: [...w.m.all].map((g) => [g.x, g.z, g.state]), a: r.anim, t: r.timer, p: r.phase, n: w.fin.count });
  const s0 = snap();
  realtime(w, 20);
  assert.equal(snap(), s0, 'nothing moves while paused');
  // 暫停時仍可建造（資金變化來自建造，並記錄）
  assert.ok(w.b.place(getFacility('bench'), 12, 20, 0).ok);
  assert.equal(w.fin.entries[w.fin.entries.length - 1].kind, 'build');
  w.ops.setSpeed(1);
  realtime(w, 2);
  assert.ok(w.ops.minute > 540 + 90);
  assert.equal(w.ops.setSpeed(3), false, 'only 0/1/2/4');
});

test('速度影響生成、移動、排隊、設施營運：2 倍速現實 30 秒＝1 倍速現實 60 秒', () => {
  const runAt = (speed: 1 | 2, seconds: number) => {
    const w = park(['carousel', 'pirate-ship'], { seed: 5 });
    w.ops.setSpeed(speed);
    w.ops.open();
    realtime(w, seconds);
    return { min: w.ops.minute, spawned: w.m.stats.spawned, money: w.state.money, served: [...w.m.rides.all].map((r) => r.served) };
  };
  assert.deepEqual(runAt(2, 30), runAt(1, 60));
});

test('階段轉換：準備中 → 營業中 → 18:00 閉園清場 → 結算 → 下一日；資金、建築、價格與設施設定延續', () => {
  const w = park(['carousel', 'pirate-ship']);
  assert.equal(w.ops.nextDay(), false, 'cannot skip day before settlement');
  w.ops.setTicketPrice(12);
  w.ops.setRidePrice(w.ride('pirate-ship').id, 18);
  w.m.setRideOpen(w.ride('carousel').id, false);
  assert.ok(w.ops.open());
  assert.equal(w.ops.open(), false, 'open only once');
  w.ops.simulateUntil('closing', 400);
  assert.equal(w.ops.phase, 'closing');
  assert.equal(fmtClock(w.ops.minute), '18:00');
  const spawned = w.m.stats.spawned;
  w.ops.simulateUntil('settlement', 300);
  assert.equal(w.ops.phase, 'settlement');
  assert.equal(w.m.stats.spawned, spawned, 'no new guests after closing');
  assert.equal(w.m.count, 0);
  assert.equal(fmtClock(w.ops.minute), '18:00');
  const money = w.state.money;
  const ids = [...w.b.all].map((p) => p.id).join(',');
  // 結算後繼續推進不會重複結算或收費
  w.ops.simulate(30);
  realtime(w, 10);
  assert.equal(w.state.money, money);
  assert.equal(w.ops.history.length, 1);
  assert.ok(w.ops.nextDay());
  assert.equal(w.ops.day, 2);
  assert.equal(w.state.current.day, 2);
  assert.equal(fmtClock(w.ops.minute), '09:00');
  assert.equal(w.ops.phase, 'preparing');
  assert.equal(w.state.money, money);
  assert.equal([...w.b.all].map((p) => p.id).join(','), ids);
  assert.equal(w.ops.ticketPrice, 12);
  assert.equal(w.ride('pirate-ship').price, 18);
  assert.equal(w.ride('carousel').open, false);
  assert.equal(w.fin.countOf('maintenance'), 1);
});

test('閉園清場：停止生成；未付款的排隊遊客離開（不收費）；已付款者完成本輪後離園', () => {
  const w = park(['carousel', 'pirate-ship'], { cfg: { spawnInterval: 0.4 } });
  w.ops.open();
  // 推進到 18:00（記錄閉園前一刻的排隊與搭乘者）
  let queued: ReturnType<typeof w.m.get>[] = [];
  let riding: ReturnType<typeof w.m.get>[] = [];
  while (w.ops.phase === 'open') {
    queued = [...w.m.all].filter((g) => g.state === 'queuing');
    riding = [...w.m.all].filter((g) => g.state === 'riding' || g.state === 'boarding');
    w.ops.step(STEP);
  }
  assert.equal(w.ops.phase, 'closing');
  assert.ok(queued.length > 0, 'guests queuing at closing');
  assert.ok(riding.length > 0, 'riders on board at closing');
  const fares = w.fin.countOf('ride-fare');
  for (const g of [...w.m.all]) assert.notEqual(g.state, 'queuing');
  for (const g of queued) assert.ok(!w.m.get(g!.id) || w.m.get(g!.id)!.state === 'exiting-ride', 'queued guests leave the queue');
  w.ops.simulateUntil('settlement', 300);
  assert.equal(w.ops.phase, 'settlement');
  assert.equal(w.fin.countOf('ride-fare'), fares, 'no new paid rides during closing');
  for (const g of riding) assert.ok(g!.ridesTaken >= 1, `rider ${g!.id} finished`);
  assertReport(w.ops.lastReport!);
  assertLedger(w);
});

test('閉園時道路斷開、遊客受困：受困超時或清場逾時清除，不會卡住無法結算', () => {
  const w = park(['carousel', 'pirate-ship'], { cfg: { spawnInterval: 0.4 } });
  w.ops.open();
  w.ops.simulate(300);
  // 拆除主幹道中段：園內遊客無法回到入口
  for (let z = 20; z <= 24; z++) {
    const p = w.b.occupantAt(15, z)!;
    assert.ok(w.b.remove(p.id).ok);
  }
  assert.ok(w.m.count > 0);
  w.ops.simulateUntil('closing', 100);
  const t = w.ops.simulateUntil('settlement', ECONOMY.closingTimeout + 60);
  assert.equal(w.ops.phase, 'settlement', `settled after ${t.toFixed(1)}s`);
  assert.equal(w.m.count, 0);
  const r = w.ops.lastReport!;
  assertReport(r);
  assert.ok(r.refunds > 0, 'refund for demolished roads');
  assertLedger(w);
});

// ═══════════ B. 定價與經濟 ═══════════

test('價格設定：門票預設 $10、設施預設 $15／$25／$20；範圍 $0–100 整數', () => {
  const w = park(['carousel', 'ferris-wheel', 'pirate-ship']);
  assert.equal(w.ops.ticketPrice, 10);
  assert.deepEqual([w.ride('carousel').price, w.ride('ferris-wheel').price, w.ride('pirate-ship').price], [15, 25, 20]);
  assert.equal(w.ops.setTicketPrice(150), 100);
  assert.equal(w.ops.setTicketPrice(-5), 0);
  assert.equal(w.ops.setTicketPrice(12.6), 13);
  assert.equal(w.ops.setRidePrice(w.ride('carousel').id, 101), 100);
  assert.equal(w.ops.setRidePrice(w.ride('carousel').id, Number.NaN), 0);
  assert.equal(clampPrice(55.4), 55);
  assert.equal(w.ops.setRidePrice(9999, 10), null);
  assert.deepEqual(Object.fromEntries(Object.entries(RIDE_SPECS).map(([k, v]) => [k, v.runCost])), { carousel: 12, 'ferris-wheel': 20, 'pirate-ship': 15, 'coffee-cups': 8, 'bumper-cars': 14, 'swing-chairs': 16, 'observation-tower': 12, 'drop-tower': 25, 'magic-carpet': 20, 'extreme-flipper': 30, octopus: 18, 'family-coaster': 20, 'wooden-coaster': 40, 'steel-coaster': 60, 'launch-coaster': 80 });
});

test('價格接受模型：價格越高願意比例越低；免費一律接受；每位遊客固定、固定種子可重現', () => {
  assert.equal(willingToPay(0, 10, 0.1), true);
  assert.equal(willingToPay(10, 10, 1), true);
  assert.equal(willingToPay(11, 10, 1), false);
  assert.equal(willingToPay(100, 10, Infinity), true);
  const shares = [10, 15, 20, 25, 30].map((p) => acceptShare(p, 10, ECONOMY.toleranceMin, ECONOMY.toleranceMax));
  for (let i = 1; i < shares.length; i++) assert.ok(shares[i] <= shares[i - 1]);
  assert.equal(shares[0], 1);
  assert.equal(shares[4], 0);
  // 同一種子 → 相同的遊客接受程度序列；不同種子 → 不同
  const tol = (seed: number) => {
    const w = park(['carousel'], { seed, cfg: { spawnInterval: 0.5 } });
    w.ops.open();
    w.ops.simulate(40);
    return [...w.m.all].map((g) => g.tolerance);
  };
  assert.deepEqual(tol(3), tol(3));
  assert.notDeepEqual(tol(3), tol(4));
  const t = tol(3);
  assert.ok(t.every((x) => x >= ECONOMY.toleranceMin && x <= ECONOMY.toleranceMax));
  assert.ok(new Set(t).size > 1, 'guests differ');
});

test('門票：每位入園遊客只收一次並記錄；扣除遊客金錢；之後調整門票不影響已入園遊客', () => {
  const w = park(['carousel', 'pirate-ship'], { cfg: { spawnInterval: 1 } });
  w.ops.open();
  w.ops.simulate(20);
  const admitted = w.events.filter((e) => e.type === 'admit');
  assert.ok(admitted.length > 5);
  assert.equal(w.fin.countOf('ticket'), admitted.length);
  assert.equal(w.fin.totalOf('ticket'), admitted.length * 10);
  assert.equal(w.ops.todayGuests.admissions, admitted.length);
  const inside = [...w.m.all];
  for (const g of inside) assert.equal(g.ticketPaid, 10);
  w.ops.setTicketPrice(14);
  w.ops.simulate(30);
  for (const g of inside) if (w.m.get(g.id)) assert.equal(g.ticketPaid, 10, 'existing guests unaffected');
  const later = w.events.filter((e) => e.type === 'admit').slice(admitted.length);
  assert.ok(later.length > 0);
  for (const e of later) if (e.type === 'admit') assert.equal(e.ticket, 14);
  assert.equal(w.fin.totalOf('ticket'), admitted.length * 10 + later.length * 14);
  assertLedger(w);
});

test('免費門票與免費設施：遊客照常入園搭乘，但沒有任何門票或搭乘收入紀錄', () => {
  const w = park(['carousel'], { cfg: { spawnInterval: 0.5 } });
  w.ops.setTicketPrice(0);
  w.ops.setRidePrice(w.ride('carousel').id, 0);
  const r = fullDay(w);
  assert.ok(r.admissions > 20);
  assert.ok(r.ridesCompleted > 20);
  assert.equal(r.ticketRevenue, 0);
  assert.equal(r.rideRevenue, 0);
  assert.equal(w.fin.countOf('ticket') + w.fin.countOf('ride-fare'), 0);
  assert.ok(r.rideCosts > 0);
  assert.equal(r.operatingProfit, -(r.rideCosts + r.maintenance));
  assert.ok(r.rides[0].riders > 0 && r.rides[0].revenue === 0);
  assertReport(r);
  assertLedger(w);
});

test('金錢不足：付不起門票或付門票後沒有可負擔設施的遊客不入園，不收費', () => {
  const poor = park(['carousel'], { rules: { guestMoneyMin: 5, guestMoneyMax: 9 } });
  poor.ops.open();
  poor.ops.simulate(60);
  assert.equal(poor.m.count, 0);
  assert.ok(poor.m.stats.rejected > 10);
  assert.equal(poor.ops.lastReport, null);
  assert.equal(poor.fin.countOf('ticket') + poor.fin.countOf('ride-fare'), 0, 'no income');
  assert.equal(poor.state.money, poor.built);
  // 付得起門票但付門票後付不起任何設施
  const tight = park(['carousel'], { rules: { guestMoneyMin: 20, guestMoneyMax: 24 } });
  tight.ops.open();
  tight.ops.simulate(60);
  assert.equal(tight.m.count, 0);
  const reasons = tight.events.filter((e) => e.type === 'reject').map((e) => (e.type === 'reject' ? e.reason : ''));
  assert.ok(reasons.length > 10 && reasons.every((x) => x === 'ride-price'));
  assert.equal(tight.fin.countOf('ticket'), 0);
  // 排隊時金錢不足：登乘時不收費、退出隊伍
  const w = park(['carousel'], { cfg: { spawnInterval: 1 } });
  w.ops.open();
  let g: ReturnType<typeof w.m.get>;
  let guard = 0;
  while (!(g = [...w.m.all].find((x) => x.state === 'queuing')) && guard++ < 5000) w.ops.step(STEP);
  assert.ok(g);
  g.money = 3;
  const fares = w.fin.countOf('ride-fare');
  guard = 0;
  while (g.state === 'queuing' && guard++ < 3000) w.ops.step(STEP);
  assert.equal(g.spent, 10, 'only the ticket');
  assert.equal(g.money, 3);
  assert.ok(w.fin.countOf('ride-fare') >= fares);
  assert.ok(!w.fin.entries.some((e) => e.kind === 'ride-fare' && e.guestId === g!.id));
});

test('設施營運成本：每次實際運轉扣一次（滿載或只有 1 人相同），閒置與等待不收', () => {
  const w = park(['carousel', 'ferris-wheel', 'pirate-ship'], { cfg: { spawnInterval: 0.6 } });
  // 準備中與營業但無遊客：不收成本
  w.ops.simulate(30);
  assert.equal(w.fin.countOf('ride-cost'), 0);
  const r = fullDay(w);
  const runs = [...w.m.rides.all].reduce((s, x) => s + x.runs, 0);
  assert.ok(runs > 10);
  assert.equal(w.fin.countOf('ride-cost'), runs);
  for (const x of r.rides) {
    const spec = RIDE_SPECS[x.defId];
    assert.equal(x.cost, x.runs * spec.runCost, `${x.name} cost`);
  }
  // 只有 1 位遊客也收一整輪成本
  const one = park(['carousel'], { cfg: { spawnInterval: 1000 } });
  one.ops.open();
  one.m.spawnNow();
  let guard = 0;
  while (one.ride('carousel').phase !== 'running' && guard++ < 5000) one.ops.step(STEP);
  assert.equal(one.ride('carousel').phase, 'running');
  assert.equal(one.m.rides.riders(one.ride('carousel')), 1);
  assert.equal(one.fin.totalOf('ride-cost'), 12);
  one.ops.simulate(10);
  one.ops.setSpeed(0);
  realtime(one, 30);
  assert.equal(one.fin.countOf('ride-cost'), 1, 'pause/idle costs nothing');
});

test('每日維護費只在結算前扣一次；資金可為負數並持續營運，建造仍受資金限制', () => {
  const w = park(['carousel'], { money: 0 });
  // 沒錢時無法建造
  assert.equal(w.b.place(getFacility('bench'), 12, 20, 0).ok, false);
  w.ops.setTicketPrice(0);
  w.ops.setRidePrice(w.ride('carousel').id, 0);
  w.state.credit(30);
  const r = fullDay(w);
  assert.ok(w.state.money < 0, `money ${w.state.money}`);
  assert.equal(r.maintenance, 50);
  assert.equal(w.fin.countOf('maintenance'), 1);
  assert.equal(w.b.place(getFacility('bench'), 12, 20, 0).ok, false);
  assert.ok(w.ops.nextDay());
  const r2 = fullDay(w);
  assert.equal(r2.maintenance, 50);
  assert.equal(w.fin.countOf('maintenance'), 2);
  assertReport(r2);
});

test('排隊時鎖定價格：調價不影響已排隊的遊客，只影響之後加入者', () => {
  const w = park(['carousel'], { cfg: { spawnInterval: 0.5 } });
  const r = w.ride('carousel');
  w.ops.open();
  let guard = 0;
  while (r.queue.length < 3 && guard++ < 20000) w.ops.step(STEP);
  const queued = [...r.queue];
  assert.ok(queued.length >= 3);
  for (const g of queued) assert.equal(g.queuePrice, 15);
  w.ops.setRidePrice(r.id, 8);
  w.ops.simulate(80);
  const fares = w.fin.entries.filter((e) => e.kind === 'ride-fare');
  for (const g of queued) {
    const tx = fares.filter((e) => e.guestId === g.id);
    if (tx.length) assert.equal(tx[0].amount, 15, `queued guest ${g.id} pays locked price`);
  }
  assert.ok(fares.some((e) => e.amount === 8), 'later joiners pay new price');
  assert.ok(queued.some((g) => fares.some((e) => e.guestId === g.id && e.amount === 15)));
});

test('空園區（沒有遊樂設施）：遊客不入園、沒有任何收入，只扣維護費', () => {
  const w = park([]);
  const r = fullDay(w);
  assert.equal(r.admissions, 0);
  assert.equal(r.rejected, r.rejectReasons['no-ride'], 'only "no ride" rejections');
  assert.equal(w.m.stats.spawned, 0);
  assert.equal(r.operatingRevenue, 0);
  assert.equal(r.operatingProfit, -50);
  assert.equal(r.netChange, -50 - r.buildSpend, 'only maintenance (+ the roads built that day)');
  assertReport(r);
  assertLedger(w);
});

test('門票過高：遊客不入園；合理價格才有遊客', () => {
  const at = (ticket: number) => {
    const w = park(['carousel', 'pirate-ship'], { seed: 21 });
    w.ops.setTicketPrice(ticket);
    w.ops.open();
    w.ops.simulate(200);
    return { admit: w.ops.todayGuests.admissions, rejected: w.ops.todayGuests.rejected, ticket: w.fin.totalOf('ticket') };
  };
  const fair = at(10);
  const high = at(20);
  const extreme = at(30);
  assert.ok(fair.admit > 40 && fair.rejected === 0, JSON.stringify(fair));
  assert.ok(high.admit < fair.admit * 0.6 && high.admit > 0, JSON.stringify(high));
  assert.equal(extreme.admit, 0);
  assert.equal(extreme.ticket, 0);
});

test('設施票價過高：遊客改選其他設施；所有設施都太貴時不入園', () => {
  const w = park(['carousel', 'pirate-ship'], { cfg: { spawnInterval: 0.6 } });
  w.ops.setRidePrice(w.ride('carousel').id, 60);
  const r = fullDay(w);
  const car = r.rides.find((x) => x.defId === 'carousel')!;
  const pir = r.rides.find((x) => x.defId === 'pirate-ship')!;
  assert.equal(car.riders, 0, 'nobody accepts $60 carousel (ref $15)');
  assert.ok(pir.riders > 30);
  assertReport(r);
  const all = park(['carousel'], { cfg: { spawnInterval: 0.6 } });
  all.ops.setRidePrice(all.ride('carousel').id, 40);
  all.ops.open();
  all.ops.simulate(60);
  assert.equal(all.m.count, 0);
  assert.ok(all.m.stats.rejected > 0);
  assert.equal(all.fin.countOf('ticket'), 0);
});

test('單一設施獲利；多設施同時營運；低載客率造成虧損', () => {
  const one = park(['pirate-ship'], { cfg: { spawnInterval: 1 } });
  const r1 = fullDay(one);
  assert.ok(r1.operatingProfit > 0, `profit ${r1.operatingProfit}`);
  assert.ok(r1.rides[0].revenue > r1.rides[0].cost);
  assertReport(r1);
  const multi = park(['carousel', 'ferris-wheel', 'pirate-ship'], { cfg: { spawnInterval: 1 } });
  const r2 = fullDay(multi);
  assert.equal(r2.rides.length, 3);
  for (const x of r2.rides) assert.ok(x.runs > 0 && x.riders > 0, `${x.name} ran`);
  assertReport(r2);
  // 遊客很少且票價低：大部分運轉只載 1–2 人，收入不足以支付每輪成本
  const low = park(['ferris-wheel'], { cfg: { spawnInterval: 20 } });
  low.ops.setTicketPrice(0);
  low.ops.setRidePrice(low.ride('ferris-wheel').id, 10);
  const r3 = fullDay(low);
  const fw = r3.rides[0];
  assert.ok(fw.runs > 3);
  assert.ok(fw.load! < 0.2, `load ${fw.load}`);
  assert.ok(fw.net < 0 && r3.operatingProfit < 0, `net ${fw.net}`);
  assertReport(r3);
});

test('建造與拆除計入當日現金流：開園前建造算當日、退款不算營業收入；結算後建造歸入下一日', () => {
  const w = park(['carousel']);
  const before = w.state.money;
  const bench = w.b.place(getFacility('bench'), 12, 20, 0);
  assert.ok(bench.ok);
  const cost = before - w.state.money;
  const refund = w.b.remove(bench.ok ? bench.placement.id : 0).refund;
  const r = fullDay(w);
  // 遊樂設施與道路在 park() 中建造，也屬於 Day 1 的建造支出
  assert.ok(r.buildSpend >= cost);
  assert.equal(r.refunds, refund);
  assert.equal(r.operatingRevenue, r.ticketRevenue + r.rideRevenue, 'refund not revenue');
  assert.equal(r.startMoney, w.money0, 'day 1 starts before the first build');
  assertReport(r);
  // 結算畫面時建造 → 歸入 Day 2
  const spentBefore = r.buildSpend;
  assert.ok(w.b.place(getFacility('bench'), 12, 21, 0).ok);
  assert.equal(w.ops.lastReport!.buildSpend, spentBefore, 'finished report unchanged');
  assert.equal(w.fin.entries[w.fin.entries.length - 1].day, 2);
  w.ops.nextDay();
  const r2 = fullDay(w);
  assert.equal(r2.buildSpend, getFacility('bench').cost);
  assert.equal(r2.startMoney, r.endMoney);
  assertReport(r2);
  assertLedger(w);
});

test('連續 3 個完整營業日：每日報表對帳、期末＝下一日期初、全部交易紀錄＝資金變化；固定種子可重現', () => {
  const play = () => {
    const w = park(['carousel', 'ferris-wheel', 'pirate-ship'], { seed: 99 });
    const reports: DayReport[] = [];
    for (let d = 1; d <= 3; d++) {
      if (d === 2) w.ops.setTicketPrice(15);
      if (d === 3) w.ops.setRidePrice(w.ride('ferris-wheel').id, 35);
      const r = fullDay(w);
      assert.equal(r.day, d);
      assertReport(r);
      if (d > 1) assert.equal(r.startMoney, reports[d - 2].endMoney);
      reports.push(r);
      assert.ok(w.ops.nextDay());
    }
    assert.equal(w.ops.history.length, 3);
    assert.equal(w.ops.day, 4);
    assertLedger(w);
    // 每日紀錄的類型累計＝報表
    for (const r of reports) {
      const recs = w.fin.entries.filter((e) => e.day === r.day);
      if (w.fin.count <= w.fin.limit) {
        const sum = (k: string) => recs.filter((e) => e.kind === k).reduce((s, e) => s + Math.abs(e.amount), 0);
        assert.equal(sum('ticket'), r.ticketRevenue);
        assert.equal(sum('ride-fare'), r.rideRevenue);
        assert.equal(sum('ride-cost'), r.rideCosts);
      }
    }
    const total = reports.reduce((s, r) => s + r.netChange, 0);
    assert.equal(w.state.money, reports[0].startMoney + total);
    return reports;
  };
  const a = play();
  const b = play();
  assert.deepEqual(a, b, 'deterministic with fixed seed');
  for (const r of a) assert.ok(r.admissions > 50 && r.ridesCompleted > 50, `day ${r.day}: ${r.admissions} guests`);
  // 只保留最近 7 天
  const w = park(['carousel'], { cfg: { spawnInterval: 30 } });
  for (let d = 0; d < 9; d++) {
    fullDay(w);
    w.ops.nextDay();
  }
  assert.equal(w.ops.history.length, 7);
  assert.equal(w.ops.history[0].day, 3);
});

test('財務摘要公式與類型', () => {
  const t = {
    ticket: 100,
    'ride-fare': 300,
    'food-sale': 0,
    'ride-cost': 120,
    'food-cost': 0,
    maintenance: 50,
    'staff-wage': 0,
    'mechanic-wage': 0,
    'ride-maint': 0,
    'ride-repair': 0,
    build: 400,
    'ride-upgrade': 0,
    'ride-skin': 0,
    land: 0,
    refund: 60,
  };
  assert.deepEqual(summarize(t), { operatingRevenue: 400, operatingCost: 170, operatingProfit: 230, netChange: -110, wages: 0, upkeep: 0, investment: 400 });
  // M06：營業收入含餐飲收入、營業成本含餐飲商品成本
  const f = { ...t, 'food-sale': 80, 'food-cost': 24 };
  assert.deepEqual(summarize(f), { operatingRevenue: 480, operatingCost: 194, operatingProfit: 286, netChange: -54, wages: 0, upkeep: 0, investment: 400 });
  assert.equal(FINANCE_KINDS.length, 15);
  // M07：員工薪資計入營業成本
  const w = { ...f, 'staff-wage': 200 };
  assert.deepEqual(summarize(w), { operatingRevenue: 480, operatingCost: 394, operatingProfit: 86, netChange: -254, wages: 200, upkeep: 0, investment: 400 });
  // M07-B：維修技師薪資、設施保養費、故障維修費計入營業成本
  const m = { ...w, 'mechanic-wage': 150, 'ride-maint': 25, 'ride-repair': 80 };
  assert.deepEqual(summarize(m), { operatingRevenue: 480, operatingCost: 649, operatingProfit: -169, netChange: -509, wages: 350, upkeep: 105, investment: 400 });
  // M08-B：設施升級與外觀購買為投資支出：不計入營業成本，但減少淨現金變化
  const u = { ...m, 'ride-upgrade': 1200, 'ride-skin': 300 };
  assert.deepEqual(summarize(u), { operatingRevenue: 480, operatingCost: 649, operatingProfit: -169, netChange: -2009, wages: 350, upkeep: 105, investment: 1900 });
});
