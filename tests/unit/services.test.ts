import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createInitialPark } from '../../src/map/parkLayout.ts';
import { GameState } from '../../src/state/GameState.ts';
import { getFacility } from '../../src/build/catalog.ts';
import type { Rotation } from '../../src/build/footprint.ts';
import { ParkBuildings, type Placement } from '../../src/build/ParkBuildings.ts';
import { RoadNetwork } from '../../src/build/RoadNetwork.ts';
import { GuestManager, type GuestEvent } from '../../src/guests/GuestManager.ts';
import { DEFAULT_GUEST_CONFIG } from '../../src/guests/guestConfig.ts';
import type { Guest } from '../../src/guests/Guest.ts';
import { DEFAULT_NEEDS_CONFIG, NEED_KEYS, type NeedKey, type NeedsConfig } from '../../src/guests/needsConfig.ts';
import { DEFAULT_RIDE_RULES, RIDE_SPECS } from '../../src/rides/rideConfig.ts';
import { fitAdjustment, intensityFit } from '../../src/guests/guestProfiles.ts';
import { SERVICE_SPECS } from '../../src/services/serviceConfig.ts';
import { Finance, FINANCE_KINDS, summarize } from '../../src/economy/Finance.ts';
import { GameClock, ParkOps, ratingOf, type DayReport } from '../../src/economy/ParkOps.ts';
import { ECONOMY } from '../../src/economy/economyConfig.ts';

/**
 * M06-A：遊客需求、商店、廁所、長椅、滿意度與評價。
 * 測試園區（固定種子、固定步長）：
 *  道路：入口主幹道 (15,29)→(15,18)、橫向 (8,18)→(24,18)、南側支線 (15,22)→(22,22)
 *  遊樂設施：旋轉木馬 (16,14)、摩天輪 (8,15)、海盜船 (20,15)
 *  服務：漢堡店 (12,19) 朝北 → 道路 (13,18)；飲料店 (17,19) 朝北 → (18,18)；廁所 (20,20) 朝南 → (20,22)；
 *        長椅 (9,19) 朝北 → (10,18)；長椅 (17,23) 朝北 → (18,22)
 */
type XZ = { x: number; z: number };
type Svc = 'burger' | 'drink' | 'restroom' | 'bench' | 'bench2';
const STEP = DEFAULT_GUEST_CONFIG.fixedStep;
const SVC_AT: Record<Svc, [string, number, number, Rotation]> = {
  burger: ['burger-shop', 12, 19, 2],
  drink: ['drink-shop', 17, 19, 2],
  restroom: ['restroom', 20, 20, 0],
  bench: ['bench', 9, 19, 2],
  bench2: ['bench', 17, 23, 2],
};
const ALL_SVC: Svc[] = ['burger', 'drink', 'restroom', 'bench', 'bench2'];

function park(opts: { services?: Svc[]; rides?: boolean; trees?: XZ[]; seed?: number; needs?: Partial<NeedsConfig> } = {}) {
  const layout = createInitialPark();
  const state = new GameState();
  const money0 = state.money;
  const clock = new GameClock();
  const fin = new Finance(state, clock);
  const b = new ParkBuildings(layout.map, layout.entrance, fin);
  const net = new RoadNetwork(layout.map, layout.entrance, b);
  const needs = { ...DEFAULT_NEEDS_CONFIG, ...opts.needs, decay: { ...DEFAULT_NEEDS_CONFIG.decay, ...opts.needs?.decay } };
  const m = new GuestManager(b, net, layout.entrance, DEFAULT_GUEST_CONFIG, opts.seed ?? 11, DEFAULT_RIDE_RULES, needs);
  b.subscribe(() => {
    net.recompute();
    m.worldChanged();
  });
  const ops = new ParkOps(clock, state, fin, m);
  const events: GuestEvent[] = [];
  m.subscribe((e) => events.push(e));
  const path = getFacility('stone-path');
  const road = (a: XZ, c: XZ) => assert.ok(b.buildPath(path, a, c).ok);
  const put = (id: string, x: number, z: number, rot: Rotation = 0): Placement => {
    const r = b.place(getFacility(id), x, z, rot);
    assert.ok(r.ok, `place ${id} at ${x},${z}`);
    return r.ok ? r.placement : (null as never);
  };
  road({ x: 15, z: 29 }, { x: 15, z: 18 });
  road({ x: 8, z: 18 }, { x: 24, z: 18 });
  road({ x: 15, z: 22 }, { x: 22, z: 22 });
  const rides: Placement[] = [];
  if (opts.rides !== false) {
    rides.push(put('carousel', 16, 14), put('ferris-wheel', 8, 15), put('pirate-ship', 20, 15));
  }
  const svc: Partial<Record<Svc, Placement>> = {};
  for (const k of opts.services ?? []) {
    const [id, x, z, rot] = SVC_AT[k];
    svc[k] = put(id, x, z, rot);
  }
  for (const t of opts.trees ?? []) put('park-tree', t.x, t.z);
  const service = (k: Svc) => m.services.get(svc[k]!.id)!;
  /** 入園時（已付門票）調整遊客（例如設定需求） */
  const onAdmit = (fn: (g: Guest) => void) =>
    m.subscribe((e) => {
      if (e.type === 'admit') fn(e.guest);
    });
  return { state, money0, clock, fin, b, net, m, ops, events, road, put, rides, svc, service, onAdmit };
}
type World = ReturnType<typeof park>;

/** 推進模擬；每步執行檢查 */
function run(w: World, seconds: number, each?: () => void) {
  const n = Math.round(seconds / STEP);
  for (let i = 0; i < n; i++) {
    w.ops.step(STEP);
    each?.();
  }
}

function fullDay(w: World): DayReport {
  assert.equal(w.ops.phase, 'preparing');
  assert.ok(w.ops.open());
  while (w.ops.phase === 'open') w.ops.step(STEP);
  w.ops.simulateUntil('settlement', 400);
  assert.equal(w.ops.phase, 'settlement', 'closing must finish');
  assert.equal(w.m.count, 0, 'all guests gone');
  return w.ops.lastReport!;
}

/** 服務設施不變條件：使用人數 ≤ 容量、排隊 ≤ 上限、同一遊客不會同時在兩處、座位不重複分配 */
function checkServices(w: World) {
  const seen = new Set<number>();
  for (const s of w.m.services.all) {
    assert.ok(s.queue.length <= s.spec.queueMax, `${s.spec.item} queue ${s.queue.length}`);
    const users = s.slots.filter((g) => g !== null);
    assert.ok(users.length <= s.spec.capacity);
    s.slots.forEach((g, i) => {
      if (g) assert.equal(g.svcSlot, i, 'slot index matches');
    });
    for (const g of [...s.queue, ...users]) {
      assert.ok(!seen.has(g!.id), `guest ${g!.id} in two places`);
      seen.add(g!.id);
      assert.equal(g!.svcId, s.id);
      assert.ok(g!.rideId === null, 'not in a ride at the same time');
    }
  }
  for (const g of w.m.all) {
    assert.ok(g.money >= 0, 'guest money never negative');
    for (const k of NEED_KEYS) assert.ok(g.needs[k] >= 0 && g.needs[k] <= 100);
    assert.ok(g.satisfaction >= 0 && g.satisfaction <= 100);
    if (g.svcId !== null) assert.ok(seen.has(g.id), `guest ${g.id} svcId without queue/slot`);
  }
}

const servedEvents = (w: World) => w.events.filter((e): e is Extract<GuestEvent, { type: 'service' }> => e.type === 'service');

// ═══════════ A. 需求與決策 ═══════════

test('需求初始值：四項 75–100（固定種子可重現）、滿意度 70；每秒依模擬時間衰減；體力只在步行時消耗；暫停不變', () => {
  const sample = (seed: number) => {
    const w = park({ seed });
    w.ops.open();
    run(w, 20);
    return [...w.m.all].slice(0, 5).map((g) => ({ ...g.needs }));
  };
  const a = sample(5);
  assert.ok(a.length === 5);
  assert.deepEqual(a, sample(5), 'same seed → same needs');
  assert.notDeepEqual(a, sample(6));

  const w = park();
  let g: Guest | null = null;
  w.m.subscribe((e) => {
    if (e.type === 'spawn' && !g) g = e.guest;
  });
  w.ops.open();
  while (!g) w.ops.step(STEP);
  const guest = g as Guest;
  for (const k of NEED_KEYS) assert.ok(guest.needs[k] >= 75 && guest.needs[k] <= 100, `${k} ${guest.needs[k]}`);
  assert.equal(guest.satisfaction, 70);
  const n0 = { ...guest.needs };
  run(w, 4);
  const d = DEFAULT_NEEDS_CONFIG.decay;
  assert.ok(Math.abs(n0.hunger - guest.needs.hunger - d.hunger * 4) < 1e-6, 'hunger 0.35/s');
  assert.ok(Math.abs(n0.hydration - guest.needs.hydration - d.hydration * 4) < 1e-6, 'hydration 0.5/s');
  assert.ok(Math.abs(n0.bladder - guest.needs.bladder - d.bladder * 4) < 1e-6, 'bladder 0.25/s');
  assert.ok(n0.energy - guest.needs.energy <= d.energy * 4 + 1e-6 && n0.energy - guest.needs.energy > 0, 'energy only while walking');

  // 暫停：現實時間經過，需求與滿意度不變
  w.ops.setSpeed(0);
  const snap = JSON.stringify([...w.m.all].map((x) => [x.needs, x.satisfaction]));
  for (let i = 0; i < 600; i++) w.ops.advance(1 / 60);
  assert.equal(JSON.stringify([...w.m.all].map((x) => [x.needs, x.satisfaction])), snap);
  // 2 倍速：相同模擬時間衰減相同（與 FPS 無關）
  w.ops.setSpeed(2);
  const h0 = guest.needs.hunger;
  for (let i = 0; i < 144; i++) w.ops.advance(1 / 144);
  // 固定步長累加器：容許 1 步的餘數
  assert.ok(Math.abs(h0 - guest.needs.hunger - d.hunger * 2) <= d.hunger * STEP + 1e-6, `2× speed: 1 real second = 2 sim seconds (${h0 - guest.needs.hunger})`);
  // 數值限制 0–100
  guest.needs.hydration = 0.1;
  run(w, 2);
  assert.ok(guest.needs.hydration >= 0);
});

test('決策：餓→漢堡店、渴→飲料店、想上廁所→廁所、累→長椅；需求充足時不使用服務設施', () => {
  const w = park({ services: ALL_SVC });
  const assigned = new Map<number, NeedKey | null>();
  w.onAdmit((g) => {
    const k = g.id % 5 === 0 ? null : NEED_KEYS[g.id % 4];
    assigned.set(g.id, k);
    for (const n of NEED_KEYS) g.needs[n] = 100;
    if (k) g.needs[k] = 12;
  });
  w.ops.open();
  run(w, 60, () => checkServices(w));
  const first = new Map<number, NeedKey>();
  for (const e of servedEvents(w)) {
    const need = w.service(Object.entries(w.svc).find(([, p]) => p!.id === e.placement.id)![0] as Svc).spec.need;
    if (!first.has(e.guest.id)) first.set(e.guest.id, need);
  }
  assert.ok(first.size >= 8, `services used: ${first.size}`);
  for (const [id, need] of first) {
    const k = assigned.get(id);
    assert.ok(k !== null, `guest ${id} with full needs used a service`);
    assert.equal(need, k, `guest ${id} needs ${k} but used ${need}`);
  }
  const kinds = new Set(first.values());
  for (const k of NEED_KEYS) assert.ok(kinds.has(k), `some guest served for ${k}`);
});

test('找不到設施：扣分有冷卻、想法不重複；設施停止營運時不重複前往；不會卡住', () => {
  const w = park({ services: ['burger'] });
  w.m.setServiceOpen(w.svc.burger!.id, false);
  w.onAdmit((g) => {
    g.needs.hunger = 10;
  });
  w.ops.open();
  run(w, 60, () => checkServices(w));
  assert.equal(w.events.filter((e) => e.type === 'arrive' && e.placement.id === w.svc.burger!.id).length, 0, 'closed shop never targeted');
  const nc = DEFAULT_NEEDS_CONFIG;
  let checked = 0;
  for (const g of w.m.all) {
    const age = w.m.time - g.enteredAt;
    const missing = g.thoughts.filter((t) => t.text === '找不到吃東西的地方').length;
    assert.ok(missing <= 1, 'thought not duplicated');
    const maxHits = Math.floor(age / nc.penaltyCooldown) + 1;
    assert.ok((g.mood.lost.missing ?? 0) <= maxHits * nc.missingPenalty + 1e-9, `missing penalty limited by cooldown (${g.mood.lost.missing})`);
    assert.ok((g.mood.lost.hunger ?? 0) <= nc.lowPenaltyPerSecond * age + 1e-9, 'long hunger penalty is gradual');
    if (age > 20) {
      assert.ok((g.mood.lost.missing ?? 0) > 0, 'hungry guest without food loses satisfaction');
      checked++;
    }
  }
  assert.ok(checked > 3);
  // 不會卡住：閉園後全部離開
  w.ops.debugSetMinute(ECONOMY.closeMinute);
  w.ops.simulateUntil('settlement', 400);
  assert.equal(w.ops.phase, 'settlement');
  assert.equal(w.m.count, 0);
});

// ═══════════ B. 商店與服務設施 ═══════════

test('漢堡店：FIFO 排隊、容量 1、排隊上限 6、服務 3 秒；排隊時鎖定售價；每次購買一筆收入一筆成本', () => {
  const w = park({ services: ['burger'], rides: true });
  w.onAdmit((g) => {
    g.needs.hunger = 8;
  });
  const sv = () => w.service('burger');
  const joined: number[] = [];
  const lockedPrice = new Map<number, number[]>();
  const usingSince = new Map<number, number>();
  const durations: number[] = [];
  w.m.subscribe((e) => {
    if (e.type === 'arrive' && e.placement.id === w.svc.burger!.id) {
      joined.push(e.guest.id);
      lockedPrice.set(e.guest.id, [...(lockedPrice.get(e.guest.id) ?? []), e.guest.svcPrice]);
    }
    if (e.type === 'service') {
      durations.push(w.m.time - usingSince.get(e.guest.id)!);
      usingSince.delete(e.guest.id);
      paid.push([e.price, lockedPrice.get(e.guest.id)!.shift()!]);
    }
    // 中途離開隊伍的遊客：丟棄該次鎖定價格
    if (e.type === 'leave-service') lockedPrice.get(e.guest.id)?.shift();
  });
  const paid: [number, number][] = [];
  w.ops.open();
  let maxQueue = 0;
  let raised = false;
  run(w, 150, () => {
    checkServices(w);
    for (const g of sv().slots) if (g && g.svcPhase === 'using' && !usingSince.has(g.id)) usingSince.set(g.id, w.m.time);
    maxQueue = Math.max(maxQueue, sv().queue.length);
    // 有人排隊後調高售價：已排隊者維持 $12
    if (!raised && sv().queue.length >= 2) {
      raised = true;
      assert.equal(w.ops.setServicePrice(sv().id, 20), 20);
    }
  });
  assert.ok(raised, 'queue formed');
  assert.ok(maxQueue >= 2 && maxQueue <= SERVICE_SPECS['burger-shop'].queueMax);
  const served = servedEvents(w);
  assert.ok(served.length >= 15, `sales ${served.length}`);
  // FIFO：完成順序＝加入順序（扣除中途離開者）
  const servedIds = served.map((e) => e.guest.id);
  const set = new Set(servedIds);
  assert.deepEqual(servedIds, joined.filter((id) => set.has(id)).slice(0, servedIds.length));
  // 服務時間 3 秒
  for (const d of durations) assert.ok(Math.abs(d - 3) <= STEP + 1e-9, `duration ${d}`);
  // 價格鎖定、單次扣款、收入與成本對帳
  for (const [price, locked] of paid) assert.equal(price, locked, 'pays the price locked when joining');
  assert.ok(served.some((e) => e.price === 12) && served.some((e) => e.price === 20));
  const sales = w.fin.entries.filter((r) => r.kind === 'food-sale');
  const costs = w.fin.entries.filter((r) => r.kind === 'food-cost');
  assert.equal(sales.length, served.length);
  assert.equal(costs.length, served.length);
  for (const e of served) {
    assert.equal(sales.filter((r) => r.guestId === e.guest.id).length, served.filter((x) => x.guest.id === e.guest.id).length, 'one sale per purchase');
  }
  assert.equal(w.fin.totalOf('food-sale'), served.reduce((s, e) => s + e.price, 0));
  assert.equal(w.fin.totalOf('food-cost'), 4 * served.length);
  assert.equal(sv().revenue, w.fin.totalOf('food-sale'));
  assert.equal(sv().cost, 4 * served.length);
  assert.equal(sv().uses, served.length);
  const today = w.ops.serviceToday(sv().id)!;
  assert.deepEqual([today.uses, today.revenue, today.cost, today.net], [served.length, sv().revenue, sv().cost, sv().revenue - sv().cost]);
  assert.equal(w.state.money - w.money0, w.fin.net, 'ledger == money delta');
  // 購買成功後才恢復需求
  for (const e of served) assert.ok(e.guest.spent >= e.price);

  // 排隊上限：讓目前顧客的服務暫停（測試注入），排隊滿 6 人後新到的遊客改選其他目標，不會超過上限
  const salesBefore = w.fin.count;
  let stalled: Guest | null = null;
  let full = 0;
  run(w, 40, () => {
    checkServices(w);
    const cur = sv().slots[0];
    if (cur && cur.svcPhase === 'using' && !stalled) stalled = cur;
    if (stalled && stalled.svcId === sv().id) stalled.svcTime = 0;
    maxQueue = Math.max(maxQueue, sv().queue.length);
    if (sv().queue.length === 6) {
      for (const g of w.m.all) if (g.svcId === null && g.rideId === null && w.m.services.unavailable(sv().id, g) === 'full') full++;
    }
  });
  assert.equal(maxQueue, SERVICE_SPECS['burger-shop'].queueMax, 'queue reaches 6 and never exceeds');
  assert.ok(full > 0, 'full queue rejects new customers');
  assert.ok([...w.m.all].some((g) => g.avoid.has(sv().id)) || w.events.some((e) => e.type === 'leave-service' && e.reason === 'timeout'), 'guests turn away or give up');
  assert.ok(w.fin.count >= salesBefore);
});

test('飲料店 2 秒、$8／成本 $2；價格 $0 仍扣商品成本但沒有收入紀錄；金錢不足不購買、不收費', () => {
  const w = park({ services: ['drink'] });
  let poor = 0;
  w.onAdmit((g) => {
    g.needs.hydration = 8;
    if (g.id % 3 === 0) {
      g.money = 5; // 買不起 $8 飲料
      poor++;
    }
  });
  w.ops.open();
  const usingSince = new Map<number, number>();
  const durations: number[] = [];
  w.m.subscribe((e) => {
    if (e.type === 'service') {
      durations.push(w.m.time - usingSince.get(e.guest.id)!);
      usingSince.delete(e.guest.id);
    }
  });
  run(w, 90, () => {
    checkServices(w);
    for (const g of w.service('drink').slots) if (g && g.svcPhase === 'using' && !usingSince.has(g.id)) usingSince.set(g.id, w.m.time);
  });
  assert.ok(poor > 0);
  const served = servedEvents(w);
  assert.ok(served.length > 5);
  for (const d of durations) assert.ok(Math.abs(d - 2) <= STEP + 1e-9);
  for (const e of served) {
    assert.equal(e.price, 8);
    assert.equal(e.cost, 2);
    assert.notEqual(e.guest.id % 3, 0, 'poor guest never buys');
  }
  for (const g of w.m.all) if (g.id % 3 === 0) assert.ok(g.money >= 0 && g.money <= 5);

  // 排隊中把錢花光（測試注入）：完成時不購買、不收費
  const sales0 = w.fin.countOf('food-sale');
  let victim: Guest | null = null;
  run(w, 30, () => {
    const s = w.service('drink');
    const g = s.slots.find((x) => x && x.svcPhase === 'using');
    if (!victim && g) {
      victim = g;
      g.money = 0;
    }
  });
  assert.ok(victim, 'found a guest being served');
  const v = victim as Guest;
  assert.ok(w.events.some((e) => e.type === 'leave-service' && e.guest.id === v.id && e.reason === 'no-money'));
  assert.equal(w.fin.entries.filter((r) => r.guestId === v.id && (r.kind === 'food-sale' || r.kind === 'food-cost')).length, 0);
  assert.equal(v.money, 0);

  // 售價 $0：照常服務，沒有收入紀錄（金額 0 不記錄），商品成本照扣
  assert.equal(w.ops.setServicePrice(w.svc.drink!.id, 0), 0);
  const before = servedEvents(w).length;
  const costs0 = w.fin.countOf('food-cost');
  const salesBefore = w.fin.countOf('food-sale');
  run(w, 60);
  const free = servedEvents(w).slice(before).filter((e) => e.price === 0);
  assert.ok(free.length > 0, 'free drinks served');
  assert.equal(w.fin.countOf('food-sale') - salesBefore, servedEvents(w).slice(before).filter((e) => e.price > 0).length);
  assert.ok(w.fin.countOf('food-cost') - costs0 >= free.length);
  assert.ok(sales0 <= salesBefore);
  // 價格範圍 $0–100
  assert.equal(w.ops.setServicePrice(w.svc.drink!.id, 250), 100);
  assert.equal(w.ops.setServicePrice(w.svc.drink!.id, -3), 0);
  assert.equal(w.state.money - w.money0, w.fin.net);
});

test('廁所：免費、容量 2、4 秒、如廁舒適度 +80；長椅：免費、容量 2、5 秒、體力 +40、就座姿勢、座位不重複、不排隊', () => {
  const w = park({ services: ['restroom', 'bench', 'bench2'] });
  w.onAdmit((g) => {
    if (g.id % 2) g.needs.bladder = 10;
    else g.needs.energy = 10;
  });
  w.ops.open();
  const before = new Map<number, number>();
  const usingSince = new Map<number, number>();
  const gains: { kind: string; need: NeedKey; gain: number; dur: number; before: number }[] = [];
  let seated = 0;
  let maxRest = 0;
  let maxBench = 0;
  w.m.subscribe((e) => {
    if (e.type !== 'service') return;
    const s = w.m.services.get(e.placement.id)!;
    const k = s.spec.need;
    gains.push({ kind: e.placement.def.id, need: k, gain: e.guest.needs[k] - before.get(e.guest.id)!, dur: w.m.time - usingSince.get(e.guest.id)!, before: before.get(e.guest.id)! });
    usingSince.delete(e.guest.id);
  });
  run(w, 150, () => {
    checkServices(w);
    for (const s of w.m.services.all) {
      const users = s.slots.filter((g) => g !== null) as Guest[];
      if (s.spec.need === 'bladder') maxRest = Math.max(maxRest, users.length);
      else maxBench = Math.max(maxBench, users.length);
      if (s.spec.queueMax === 0) assert.equal(s.queue.length, 0, 'bench has no queue');
      for (const g of users) {
        if (g.svcPhase === 'using' && !usingSince.has(g.id)) {
          usingSince.set(g.id, w.m.time);
          before.set(g.id, g.needs[s.spec.need]);
        }
        const pose = w.m.services.seatPose(g);
        if (s.spec.need === 'energy' && g.svcPhase === 'using') {
          assert.ok(pose, 'bench user seated');
          assert.equal(pose!.y, 0.19);
          seated++;
        } else assert.equal(pose, null);
        if (s.spec.need === 'bladder' && g.svcPhase === 'using') assert.ok(g.inside, 'restroom user is inside');
      }
    }
  });
  const rest = gains.filter((x) => x.need === 'bladder');
  const bench = gains.filter((x) => x.need === 'energy');
  assert.ok(rest.length >= 4 && bench.length >= 4, `restroom ${rest.length}, bench ${bench.length}`);
  const decay = DEFAULT_NEEDS_CONFIG.decay.bladder;
  for (const x of rest) {
    assert.ok(Math.abs(x.dur - 4) <= STEP + 1e-9, `restroom ${x.dur}`);
    const expect = Math.min(80, 100 - (x.before - decay * 4)) - decay * 4;
    assert.ok(Math.abs(x.gain - expect) < 0.05, `bladder +80 (${x.gain} vs ${expect})`);
  }
  for (const x of bench) {
    assert.ok(Math.abs(x.dur - 5) <= STEP + 1e-9, `bench ${x.dur}`);
    assert.ok(Math.abs(x.gain - Math.min(40, 100 - x.before)) < 1e-6, 'energy +40, no drain while seated');
  }
  assert.equal(maxRest, 2, 'restroom capacity 2 used');
  assert.ok(maxBench <= 2);
  assert.ok(seated > 0);
  // 免費：沒有任何餐飲收支
  assert.equal(w.fin.countOf('food-sale') + w.fin.countOf('food-cost'), 0);
  const svcIds = new Set(Object.values(w.svc).map((p) => p!.id));
  assert.equal(w.fin.entries.filter((r) => r.kind !== 'build' && r.facilityId !== undefined && svcIds.has(r.facilityId)).length, 0);
});

test('清理：停止營運、道路斷開、拆除、閉園清場取消排隊與服務（不收費），不會卡住結算', () => {
  const w = park({ services: ['burger'] });
  w.onAdmit((g) => {
    g.needs.hunger = 8;
  });
  const id = w.svc.burger!.id;
  const sv = () => w.m.services.get(id);
  const fill = () => {
    for (let i = 0; i < 30 * 120 && !(sv()!.queue.length >= 3 && sv()!.slots[0]); i++) {
      w.ops.step(STEP);
      checkServices(w);
    }
    assert.ok(sv()!.queue.length >= 3 && sv()!.slots[0], 'queue formed');
  };
  const released = (reason: string) => w.events.filter((e) => e.type === 'leave-service' && e.reason === reason).length;
  w.ops.open();

  // 停止營運
  fill();
  let n = sv()!.queue.length + 1;
  let sales = w.fin.count;
  assert.ok(w.m.lockReason(id), 'occupied shop is locked');
  assert.equal(w.b.remove(id).ok, false, 'cannot demolish while occupied');
  assert.ok(w.m.setServiceOpen(id, false));
  assert.equal(released('closed'), n);
  assert.equal(sv()!.queue.length + sv()!.slots.filter(Boolean).length, 0);
  run(w, 5, () => checkServices(w));
  assert.equal(w.fin.entries.filter((r) => r.id > sales && (r.kind === 'food-sale' || r.kind === 'food-cost')).length, 0, 'no charge on cancel');
  assert.equal(w.m.lockReason(id), null);
  w.m.setServiceOpen(id, true);

  // 道路斷開（拆除入口道路格）→ 取消；修復後恢復
  fill();
  n = sv()!.queue.length + 1;
  sales = w.fin.count;
  const roadTile = w.b.occupantAt(13, 18)!;
  assert.ok(roadTile.def.isPath);
  const before = released('disconnected');
  // 道路上可能有遊客：拆道路不受遊客阻擋（M03 受困機制）
  assert.ok(w.b.remove(roadTile.id).ok);
  assert.equal(released('disconnected') - before, n, 'all queue + users released');
  assert.equal(w.fin.entries.filter((r) => r.id > sales && r.kind === 'food-sale').length, 0);
  run(w, 3, () => checkServices(w));
  w.road({ x: 13, z: 18 }, { x: 13, z: 18 });
  run(w, 10, () => checkServices(w));
  assert.ok(sv()!.connected);

  // 拆除：停止營運清空後即可拆除，前往該店的遊客改選其他目標
  fill();
  w.m.setServiceOpen(id, false);
  // 剛離開、仍站在設施邊緣的遊客也會鎖定（M04 guard 規則），走回道路後即可拆除
  run(w, 5, () => checkServices(w));
  assert.equal(w.m.lockReason(id), null);
  assert.ok(w.b.remove(id).ok);
  assert.equal(sv(), undefined);
  run(w, 10, () => checkServices(w));
  for (const g of w.m.all) assert.notEqual(g.targetId, id);

  // 閉園清場：重建商店，排隊中的遊客在 18:00 全部取消（不收費），清場完成
  const shop = w.put('burger-shop', 12, 19, 2);
  const sv2 = () => w.m.services.get(shop.id)!;
  for (let i = 0; i < 30 * 120 && !(sv2().queue.length >= 2 && sv2().slots[0]); i++) w.ops.step(STEP);
  assert.ok(sv2().queue.length >= 2, 'queue at new shop');
  n = sv2().queue.length + sv2().slots.filter(Boolean).length;
  sales = w.fin.count;
  const pc = released('park-closed');
  w.ops.debugSetMinute(ECONOMY.closeMinute);
  w.ops.step(STEP);
  assert.equal(w.ops.phase, 'closing');
  assert.equal(released('park-closed') - pc, n);
  w.ops.simulateUntil('settlement', 400);
  assert.equal(w.ops.phase, 'settlement');
  assert.equal(w.m.count, 0);
  assert.equal(w.fin.entries.filter((r) => r.id > sales && (r.kind === 'food-sale' || r.kind === 'food-cost')).length, 0);
  assert.equal(w.state.money - w.money0, w.fin.net);
  // 閉園後不接受新顧客
  assert.equal(w.m.services.accepting(sv2()), false);
});

// ═══════════ C. 滿意度、景觀、評價 ═══════════

test('滿意度：完成搭乘 +8（M09-B 另加刺激度適配 +3／0／−3）、服務 +5；滿意度過低提早離園（計入提早離園，不重複扣分）', () => {
  // 關閉需求衰減與景觀，滿意度只受搭乘／服務影響
  const w = park({ services: ['burger'], needs: { decay: { hunger: 0, hydration: 0, bladder: 0, energy: 0 }, sceneryPerTree: 0 } });
  w.onAdmit((g) => {
    if (g.id % 2) g.needs.hunger = 30;
  });
  const last = new Map<number, number>();
  const deltas: { type: string; d: number; prev: number; fit: number }[] = [];
  w.m.subscribe((e) => {
    const fit = e.type === 'ride-end' ? fitAdjustment(intensityFit(RIDE_SPECS[e.placement.def.id].ratings.intensity, e.guest.traits.idealIntensity)) : 0;
    if (e.type === 'ride-end' || e.type === 'service') deltas.push({ type: e.type, d: e.guest.satisfaction - last.get(e.guest.id)!, prev: last.get(e.guest.id)!, fit });
  });
  w.ops.open();
  run(w, 120, () => {
    for (const g of w.m.all) last.set(g.id, g.satisfaction);
  });
  const rides = deltas.filter((x) => x.type === 'ride-end');
  const svc = deltas.filter((x) => x.type === 'service');
  assert.ok(rides.length > 5 && svc.length > 2, `${rides.length} rides, ${svc.length} services`);
  for (const x of rides) assert.ok(Math.abs(x.d - Math.max(-x.prev, Math.min(8 + x.fit, 100 - x.prev))) < 1e-9, `ride +8${x.fit ? `${x.fit > 0 ? '+' : ''}${x.fit}` : ''} (${x.d})`);
  // 三種適配結果都實際出現（刺激型搭旋轉木馬 −3、休閒型搭摩天輪 +3）
  assert.ok(rides.some((x) => x.fit > 0) && rides.some((x) => x.fit === 0 || x.fit < 0));
  for (const x of svc) assert.ok(Math.abs(x.d - Math.min(5, 100 - x.prev)) < 1e-9, `service +5 (${x.d})`);

  // 提早離園
  const w2 = park();
  w2.onAdmit((g) => {
    if (g.id <= 3) g.satisfaction = 20;
  });
  w2.ops.open();
  run(w2, 60);
  const early = w2.events.filter((e) => e.type === 'early-leave');
  assert.equal(early.length, 3);
  assert.equal(w2.m.stats.earlyLeft, 3);
  for (const e of early) assert.ok(e.guest.earlyLeave);
  w2.ops.debugSetMinute(ECONOMY.closeMinute);
  w2.ops.simulateUntil('settlement', 400);
  const r = w2.ops.lastReport!;
  assert.equal(r.earlyLeaves, 3);
});

test('景觀：3 格內的景觀樹以格線預先計算（棵數上限、每位遊客累計上限），只在建造變更後重建', () => {
  const trees = [
    { x: 13, z: 23 },
    { x: 14, z: 21 },
    { x: 12, z: 23 },
    { x: 13, z: 24 },
  ];
  const w = park({ trees });
  // (15,22)：(13,23)(14,21)(12,23)(13,24) Chebyshev 距離 ≤ 3
  assert.equal(w.m.sceneryAt(15, 22), 4);
  assert.equal(w.m.sceneryAt(15, 18), 1, 'only (14,21) within 3');
  assert.equal(w.m.sceneryAt(22, 22), 0);
  w.put('park-tree', 21, 23);
  assert.equal(w.m.sceneryAt(22, 22), 1, 'rebuilt after world change');
  w.ops.open();
  run(w, 120);
  const nc = DEFAULT_NEEDS_CONFIG;
  let gained = 0;
  for (const g of w.m.all) {
    assert.ok(g.mood.scenery <= nc.sceneryCap + 1e-9);
    if (g.mood.scenery > 0) gained++;
  }
  assert.ok(gained > 0, 'guests near trees gain scenery satisfaction');
  // 每秒最多 sceneryMaxTrees × sceneryPerTree
  for (const g of w.m.all) assert.ok(g.mood.scenery <= (w.m.time - g.enteredAt + 1) * nc.sceneryMaxTrees * nc.sceneryPerTree + 1e-9);
});

test('評價：只計入正常離園遊客的最終滿意度；無樣本顯示尚無評價；異常清除分開計算', () => {
  assert.deepEqual(ratingOf(0, 0), { score: null, stars: null, samples: 0 });
  assert.deepEqual(ratingOf(450, 5), { score: 90, stars: 4.5, samples: 5 });
  assert.equal(ratingOf(5, 1).stars, 0.5, 'minimum half star');
  assert.equal(ratingOf(100, 1).stars, 5);

  const w = park({ services: ALL_SVC });
  assert.equal(w.ops.rating.score, null, 'no rating before anyone leaves');
  const left: number[] = [];
  let abnormal = 0;
  w.m.subscribe((e) => {
    if (e.type === 'despawn') {
      if (e.reason === 'left') left.push(e.guest.satisfaction);
      else abnormal++;
    }
  });
  w.ops.open();
  run(w, 150);
  const live = w.ops.rating;
  assert.equal(live.samples, left.length, 'live rating uses guests who already left');
  while (w.ops.phase === 'open') w.ops.step(STEP);
  w.ops.simulateUntil('settlement', 400);
  assert.equal(w.ops.phase, 'settlement');
  const r = w.ops.lastReport!;
  assert.equal(r.guestsLeft, left.length);
  assert.equal(r.abnormalLeaves, abnormal);
  assert.equal(r.rating.samples, left.length);
  assert.ok(Math.abs(r.rating.score! - left.reduce((s, x) => s + x, 0) / left.length) < 1e-9);
  assert.ok(r.rating.stars! >= 0.5 && r.rating.stars! <= 5);
  assert.ok(r.complaints.length <= 3);
  for (let i = 1; i < r.complaints.length; i++) assert.ok(r.complaints[i - 1].points >= r.complaints[i].points);
  // 下一日重新計算
  w.ops.nextDay();
  assert.equal(w.ops.rating.score, null);
});

// ═══════════ D. 經濟整合 ═══════════

/** 報表對帳（含餐飲） */
function assertReport(r: DayReport) {
  assert.equal(r.operatingRevenue, r.ticketRevenue + r.rideRevenue + r.foodRevenue);
  assert.equal(r.operatingCost, r.rideCosts + r.maintenance + r.foodCost);
  assert.equal(r.operatingProfit, r.operatingRevenue - r.operatingCost);
  assert.equal(r.foodNet, r.foodRevenue - r.foodCost);
  assert.equal(r.netChange, r.operatingProfit - r.buildSpend + r.refunds);
  assert.equal(r.endMoney, r.startMoney + r.netChange);
  const svc = r.services.reduce((s, x) => ({ rev: s.rev + x.revenue, cost: s.cost + x.cost }), { rev: 0, cost: 0 });
  assert.equal(svc.rev, r.foodRevenue);
  assert.equal(svc.cost, r.foodCost);
  for (const x of r.services) assert.equal(x.net, x.revenue - x.cost);
}

function threeDays(withServices: boolean, seed = 11) {
  const w = park({ services: withServices ? ALL_SVC : [], trees: withServices ? [{ x: 13, z: 23 }, { x: 14, z: 21 }, { x: 12, z: 23 }] : [], seed });
  const tally = { sale: 0, cost: 0, n: 0 };
  w.m.subscribe((e) => {
    if (e.type === 'service' && e.kind === 'food') {
      tally.sale += e.price;
      tally.cost += e.cost;
      tally.n++;
    }
  });
  const reports: DayReport[] = [];
  const daily: { sale: number; cost: number }[] = [];
  for (let d = 0; d < 3; d++) {
    const t0 = { ...tally };
    const r = fullDay(w);
    assertReport(r);
    daily.push({ sale: tally.sale - t0.sale, cost: tally.cost - t0.cost });
    reports.push(r);
    if (d > 0) assert.equal(r.startMoney, reports[d - 1].endMoney, 'end == next start');
    assert.ok(w.ops.nextDay());
  }
  return { w, reports, daily, tally };
}

test('連續 3 日（含商店、廁所、長椅）：報表含餐飲收支並對帳；超過 400 筆紀錄報表仍正確；固定種子可重現；與無服務設施比較', () => {
  const a = threeDays(true);
  a.reports.forEach((r, i) => {
    assert.equal(r.foodRevenue, a.daily[i].sale, `day ${r.day} food revenue == sales`);
    assert.equal(r.foodCost, a.daily[i].cost);
    assert.ok(r.foodRevenue > 0, 'shops sell every day');
    assert.ok(r.services.find((s) => s.defId === 'restroom')!.uses > 0, 'restroom used');
    assert.ok(r.rating.score !== null);
    assert.equal(r.totals['food-sale'], r.foodRevenue);
  });
  const w = a.w;
  assert.ok(w.fin.count > 400, `records ${w.fin.count}`);
  assert.ok(w.fin.entries.length <= 400, 'recent list capped');
  assert.equal(w.fin.totalOf('food-sale'), a.tally.sale, 'lifetime totals beyond the cap');
  assert.equal(w.fin.countOf('food-sale'), a.tally.n);
  assert.equal(w.fin.totalOf('food-cost'), a.tally.cost, 'totals are magnitudes');
  const life = Object.fromEntries(FINANCE_KINDS.map((k) => [k, w.fin.totalOf(k)])) as Parameters<typeof summarize>[0];
  assert.equal(summarize(life).netChange, w.fin.net, 'lifetime totals reconcile with ledger net');
  assert.equal(w.state.money - w.money0, w.fin.net, 'ledger == money delta');
  // 可重現
  const b = threeDays(true);
  assert.deepEqual(b.reports, a.reports);
  // 沒有服務設施：沒有餐飲收支、評價較低，主要不滿包含口渴或找不到設施
  const none = threeDays(false);
  const avg = (rs: DayReport[]) => rs.reduce((s, r) => s + r.rating.score!, 0) / rs.length;
  for (const r of none.reports) assert.equal(r.foodRevenue + r.foodCost, 0);
  assert.ok(avg(a.reports) > avg(none.reports) + 5, `rating with ${avg(a.reports).toFixed(1)} vs without ${avg(none.reports).toFixed(1)}`);
  const reasons = new Set(none.reports.flatMap((r) => r.complaints.map((c) => c.reason)));
  assert.ok(reasons.has('missing') || reasons.has('hydration'));
});

test('M06-B 長椅平衡：自然遊玩（不注入體力）有遊客休息；不連續往返長椅；排隊時體力每秒 −0.15；搭乘不受明顯影響', () => {
  const nc = DEFAULT_NEEDS_CONFIG;
  assert.equal(nc.queueEnergyDecay, 0.15);
  assert.equal(nc.rideEnergyCost, 8);
  assert.equal(nc.energyConsiderBelow, 55);
  assert.equal(nc.energyUrgentBelow, 25);
  assert.equal(SERVICE_SPECS.bench.restore, 40);
  // 排隊中的體力消耗（遊樂設施隊伍）
  const q = park({ services: [] });
  q.ops.open();
  let checked = false;
  run(q, 120, () => {
    if (checked) return;
    const g = [...q.m.all].find((x) => x.state === 'queuing' && x.queueTime > 1);
    if (!g) return;
    const e0 = g.needs.energy;
    q.ops.step(STEP);
    if (g.state === 'queuing') {
      assert.ok(Math.abs(e0 - g.needs.energy - nc.queueEnergyDecay * STEP) < 1e-9, 'queue drain 0.15/s');
      checked = true;
    }
  });
  assert.ok(checked, 'observed a queuing guest');

  const day = (benches: boolean) => {
    const w = park({ services: benches ? ALL_SVC : ['burger', 'drink', 'restroom'] });
    const seq = new Map<number, string[]>();
    let missingEnergy = 0;
    w.m.subscribe((e) => {
      // 疲累卻找不到長椅（M07 起報表前三名可能被垃圾等環境原因取代，改為直接統計想法）
      if (e.type === 'despawn' && e.guest.thoughts.some((t) => t.key === 'missing:energy')) missingEnergy++;
      if (e.type === 'service') seq.set(e.guest.id, [...(seq.get(e.guest.id) ?? []), e.kind === 'bench' ? 'B' : 'S']);
      if (e.type === 'ride-end') seq.set(e.guest.id, [...(seq.get(e.guest.id) ?? []), 'R']);
    });
    const r = fullDay(w);
    return { r, seq: [...seq.values()], missingEnergy };
  };
  const a = day(true);
  const b = day(false);
  const benchUses = a.r.services.filter((s) => s.defId === 'bench').reduce((s, x) => s + x.uses, 0);
  assert.ok(benchUses >= 10, `natural bench uses ${benchUses}`);
  assert.ok(a.seq.every((s) => !s.some((x, i) => x === 'B' && s[i + 1] === 'B')), 'no back-to-back bench visits');
  assert.ok(a.seq.filter((s) => s.filter((x) => x === 'B').length >= 2).length <= 2, 'repeat resting is rare');
  // 搭乘次數與無長椅相比差距在 10% 內
  assert.ok(Math.abs(a.r.ridesCompleted - b.r.ridesCompleted) <= b.r.ridesCompleted * 0.1, `rides ${a.r.ridesCompleted} vs ${b.r.ridesCompleted}`);
  assert.ok(a.r.foodRevenue > 0 && a.r.services.find((s) => s.defId === 'restroom')!.uses > 0);
  // 沒有長椅：疲累的遊客找不到休息處
  assert.ok(b.missingEnergy > 0 && a.missingEnergy === 0, `missing bench thoughts ${a.missingEnergy} vs ${b.missingEnergy}`);
});
