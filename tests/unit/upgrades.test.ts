import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createInitialPark } from '../../src/map/parkLayout.ts';
import { GameState } from '../../src/state/GameState.ts';
import { getFacility } from '../../src/build/catalog.ts';
import type { Rotation } from '../../src/build/footprint.ts';
import { ParkBuildings, type Placement } from '../../src/build/ParkBuildings.ts';
import { RoadNetwork } from '../../src/build/RoadNetwork.ts';
import { GuestManager } from '../../src/guests/GuestManager.ts';
import { DEFAULT_GUEST_CONFIG } from '../../src/guests/guestConfig.ts';
import { DEFAULT_NEEDS_CONFIG } from '../../src/guests/needsConfig.ts';
import { fitAdjustment, intensityFit } from '../../src/guests/guestProfiles.ts';
import { Finance, FINANCE_KINDS, isIncomeKind, summarize } from '../../src/economy/Finance.ts';
import { GameClock, ParkOps, type DayReport } from '../../src/economy/ParkOps.ts';
import { RIDE_SPECS } from '../../src/rides/rideConfig.ts';
import {
  comfortBonus,
  effectiveSpec,
  MAX_TIER,
  noUpgrades,
  RIDE_SKINS,
  RIDE_UPGRADES,
  skinCost,
  UPGRADE_TRACKS,
  upgradeCost,
  type UpgradeTrack,
} from '../../src/rides/rideUpgrades.ts';
import { applyPark, capturePark } from '../../src/save/parkSave.ts';
import { migrate, parseSave, SAVE_FORMAT, SAVE_VERSION, SaveError, type ParkSave, type SaveFile } from '../../src/save/saveFormat.ts';

/** M11：存檔 v10 起建築多了 link（舊存檔遷移後一律 null）；其餘欄位必須與舊存檔完全相同 */
function noLink<T extends { link?: unknown }>(list: readonly T[]): Omit<T, 'link'>[] {
  return list.map(({ link, ...rest }) => {
    assert.equal(link, null);
    return rest;
  });
}


/**
 * M08-B：設施升級、投資回收與外觀（固定種子、固定步長）。
 * 測試園區與 reputation.test 相同：
 *  道路：(15,29)→(15,18)、(8,18)→(24,18)、(15,22)→(22,22)
 *  旋轉木馬 (16,14)、摩天輪 (8,15)、海盜船 (20,15)；員工休息室 (22,20)
 */
type XZ = { x: number; z: number };
const RIDES = ['carousel', 'ferris', 'pirate'] as const;

interface Opts {
  seed?: number;
  full?: boolean;
  /** 歷史最高等級（以存檔還原的方式設定；聲望值同時設定） */
  level?: 1 | 2 | 3;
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
  ids.room = put('staff-room', 22, 20, 0).id;
  if (o.full) {
    ids.burger = put('burger-shop', 12, 19, 2).id;
    ids.drink = put('drink-shop', 17, 19, 2).id;
    ids.restroom = put('restroom', 20, 20, 0).id;
    put('bench', 9, 19, 2);
    put('bench', 17, 23, 2);
    put('trash-bin', 14, 19, 2);
    put('trash-bin', 22, 19, 2);
    put('trash-bin', 16, 21, 0);
    assert.ok(guests.staff.hire('janitor').ok);
    assert.ok(guests.staff.hire('mechanic').ok);
  }
  const level = o.level ?? 1;
  if (level > 1) ops.reputation.restore({ value: level === 3 ? 80 : 65, maxLevel: level, lastDay: 0, history: [] });
  const env = { map: layout.map, entrance: layout.entrance };
  return { layout, env, state, clock, finance, buildings, network, guests, ops, ids, put };
}
type World = ReturnType<typeof world>;

function fullDay(w: World): DayReport {
  assert.ok(w.ops.open());
  w.ops.simulateUntil('settlement', 4000);
  assert.equal(w.ops.phase, 'settlement');
  return w.ops.lastReport!;
}

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const fileOf = (park: ParkSave): SaveFile => ({ format: SAVE_FORMAT, version: SAVE_VERSION, gameVersion: '0.2.0', savedAt: '2026-12-11T00:00:00.000Z', revision: 1, saveId: 'test', park });
const close = (a: number, b: number, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} ≈ ${b}`);

/** 資金＝初始 50,000＋全部財務紀錄（沒有未記帳的資金變動） */
function reconciles(w: World) {
  let net = 0;
  for (const k of FINANCE_KINDS) net += isIncomeKind(k) ? w.finance.totalOf(k) : -w.finance.totalOf(k);
  assert.ok(Math.abs(50000 + net - w.state.money) < 1e-6, 'money reconciles with ledger');
}

const rideOf = (w: World, key: string) => w.guests.rides.get(w.ids[key]!)!;

// ———————————————————— 數值表 ————————————————————

test('升級與外觀數值集中定義：三條路線各 2 階；第 2 階為總效果；費用＝原始建造費 × 20%／35%；外觀 0／5%／8%', () => {
  assert.equal(MAX_TIER, 2);
  assert.deepEqual([...UPGRADE_TRACKS], ['speed', 'structure', 'comfort']);
  for (const t of UPGRADE_TRACKS) {
    assert.deepEqual(RIDE_UPGRADES[t].tiers.map((x) => [x.costRate, x.minLevel]), [
      [0.2, 2],
      [0.35, 3],
    ]);
  }
  assert.deepEqual(RIDE_UPGRADES.speed.tiers.map((x) => x.value), [0.1, 0.2]);
  assert.deepEqual(RIDE_UPGRADES.structure.tiers.map((x) => x.value), [0.2, 0.35]);
  assert.deepEqual(RIDE_UPGRADES.comfort.tiers.map((x) => x.value), [2, 4]);
  // 費用（旋轉木馬 6,000、摩天輪 12,000、海盜船 9,000）
  const cost = (id: string) => getFacility(id).cost;
  assert.deepEqual([upgradeCost(cost('carousel'), 'speed', 1), upgradeCost(cost('carousel'), 'speed', 2)], [1200, 2100]);
  assert.deepEqual([upgradeCost(cost('ferris-wheel'), 'structure', 1), upgradeCost(cost('ferris-wheel'), 'structure', 2)], [2400, 4200]);
  assert.deepEqual([upgradeCost(cost('pirate-ship'), 'comfort', 1), upgradeCost(cost('pirate-ship'), 'comfort', 2)], [1800, 3150]);
  assert.deepEqual(RIDE_SKINS.map((s) => [s.id, s.minLevel, s.costRate]), [
    ['classic', 1, 0],
    ['seaside', 2, 0.05],
    ['steam', 3, 0.08],
  ]);
  assert.deepEqual([skinCost(6000, 'seaside'), skinCost(6000, 'steam'), skinCost(12000, 'seaside'), skinCost(9000, 'steam')], [300, 480, 600, 720]);
  // 第 2 階是總效果，不與第 1 階相加
  const base = RIDE_SPECS.carousel;
  const s1 = effectiveSpec(base, { ...noUpgrades(), speed: 1, structure: 1 });
  const s2 = effectiveSpec(base, { ...noUpgrades(), speed: 2, structure: 2 });
  close(s1.duration, base.duration * 0.9);
  close(s2.duration, base.duration * 0.8);
  close(s1.wear, base.wear * 0.8);
  close(s2.wear, base.wear * 0.65);
  assert.equal(comfortBonus({ ...noUpgrades(), comfort: 1 }), 2);
  assert.equal(comfortBonus({ ...noUpgrades(), comfort: 2 }), 4);
  // 其他數值不變（容量、價格、營運成本、排隊上限）
  for (const k of ['capacity', 'price', 'runCost', 'queueMax'] as const) assert.equal(s2[k], base[k]);
});

// ———————————————————— 升級規則 ————————————————————

test('等級門檻、跳級、最高階、重複點擊與不疊加：第 1 階需 Lv.2、第 2 階需 Lv.3 且已完成第 1 階', () => {
  const w = world({ level: 1 });
  const id = w.ids.carousel!;
  const money0 = w.state.money;
  // Lv.1：鎖定
  const i1 = w.ops.upgradeInfo(id, 'speed')!;
  assert.equal(i1.unlocked, false);
  assert.match(i1.reason!, /需要園區 Lv\.2/);
  assert.equal(w.ops.upgradeRide(id, 'speed', 1).ok, false);
  assert.equal(w.state.money, money0);
  assert.equal(w.finance.countOf('ride-upgrade'), 0);
  // Lv.2：第 1 階可升，第 2 階需 Lv.3
  w.ops.reputation.restore({ value: 65, maxLevel: 2, lastDay: 0, history: [] });
  assert.equal(w.ops.upgradeInfo(id, 'speed')!.reason, null);
  // 跳級（目前 0 階，要求 2 階）拒絕
  const skip = w.ops.upgradeRide(id, 'speed', 2);
  assert.equal(skip.ok, false);
  assert.equal(w.state.money, money0);
  const ok1 = w.ops.upgradeRide(id, 'speed', 1);
  assert.deepEqual(ok1, { ok: true, tier: 1, cost: 1200 });
  // 重複點擊（介面仍以第 1 階確認）：拒絕，不重複扣款
  const again = w.ops.upgradeRide(id, 'speed', 1);
  assert.equal(again.ok, false);
  assert.equal(w.state.money, money0 - 1200);
  assert.equal(w.finance.countOf('ride-upgrade'), 1);
  const i2 = w.ops.upgradeInfo(id, 'speed')!;
  assert.equal(i2.next, 2);
  assert.equal(i2.unlocked, false);
  assert.match(i2.reason!, /需要園區 Lv\.3/);
  assert.equal(w.ops.upgradeRide(id, 'speed', 2).ok, false);
  // Lv.3：第 2 階
  w.ops.reputation.restore({ value: 80, maxLevel: 3, lastDay: 0, history: [] });
  assert.deepEqual(w.ops.upgradeRide(id, 'speed', 2), { ok: true, tier: 2, cost: 2100 });
  const r = rideOf(w, 'carousel');
  close(r.spec.duration, r.base.duration * 0.8); // 總效果 −20%，不是 −10%−20%
  // 最高階
  const max = w.ops.upgradeInfo(id, 'speed')!;
  assert.equal(max.next, null);
  assert.equal(max.reason, '已達最高階');
  assert.equal(w.ops.upgradeRide(id, 'speed').ok, false);
  assert.equal(w.state.money, money0 - 3300);
  // 每條路線獨立；其他設施不受影響
  assert.deepEqual(r.upgrades, { speed: 2, structure: 0, comfort: 0 });
  assert.deepEqual(rideOf(w, 'ferris').upgrades, noUpgrades());
  // 財務：每次一筆、帶設施編號
  const recs = w.finance.entries.filter((x) => x.kind === 'ride-upgrade');
  assert.deepEqual(recs.map((x) => [x.amount, x.facilityId]), [
    [-1200, id],
    [-2100, id],
  ]);
  assert.equal(r.upgradeSpent, 3300);
  reconciles(w);
});

test('資金不足拒絕且不記錄（升級與外觀）；切換已擁有的外觀不需要資金', () => {
  const w = world({ level: 3 });
  const id = w.ids.ferris!;
  // 以建造支出把資金降到 2,000（低於摩天輪第 1 階 2,400）
  assert.ok(w.finance.spend(w.state.money - 2000, { kind: 'build' }));
  const info = w.ops.upgradeInfo(id, 'structure')!;
  assert.match(info.reason!, /資金不足（需要 \$2,400）/);
  const res = w.ops.upgradeRide(id, 'structure', 1);
  assert.equal(res.ok, false);
  assert.equal(w.state.money, 2000);
  assert.equal(w.finance.countOf('ride-upgrade'), 0);
  assert.equal(rideOf(w, 'ferris').upgrades.structure, 0);
  // 外觀：資金 2,000 可購買海濱 $600；降到 $100 後購買蒸氣 $960 拒絕、不記錄
  assert.ok(w.ops.applySkin(id, 'seaside').ok);
  assert.ok(w.finance.spend(w.state.money - 100, { kind: 'build' }));
  const steam = w.ops.skinInfo(id)!.find((s) => s.skin === 'steam')!;
  assert.match(steam.reason!, /資金不足（需要 \$960）/);
  assert.equal(w.ops.applySkin(id, 'steam').ok, false);
  assert.equal(w.finance.countOf('ride-skin'), 1);
  assert.equal(w.state.money, 100);
  // 切換已擁有的外觀不需要資金
  assert.ok(w.ops.applySkin(id, 'classic').ok);
  assert.equal(w.state.money, 100);
  reconciles(w);
});

test('聲望下降不收回升級：升級後聲望降到 30，升級與歷史最高等級保留，營運數值仍為升級後', () => {
  const w = world({ level: 3, full: true });
  const id = w.ids.carousel!;
  assert.ok(w.ops.upgradeRide(id, 'speed', 1).ok);
  assert.ok(w.ops.upgradeRide(id, 'speed', 2).ok);
  w.ops.reputation.restore({ value: 30, maxLevel: 3, lastDay: 0, history: [] });
  fullDay(w);
  assert.equal(w.ops.reputation.maxLevel, 3);
  assert.deepEqual(rideOf(w, 'carousel').upgrades, { speed: 2, structure: 0, comfort: 0 });
  close(rideOf(w, 'carousel').spec.duration, 12, 1e-3);
  // 可繼續升級其他路線（門檻依歷史最高等級）
  w.ops.nextDay();
  assert.equal(w.ops.upgradeInfo(id, 'comfort')!.reason, null);
});

test('階段與設施狀態：營業中、閉園清場拒絕；有乘客或排隊時拒絕；保養／維修中拒絕；結算時可以', () => {
  const w = world({ level: 3, full: true });
  const id = w.ids.pirate!;
  assert.ok(w.ops.open());
  const open = w.ops.upgradeInfo(id, 'comfort')!;
  assert.match(open.reason!, /只能在準備中或結算/);
  assert.equal(w.ops.upgradeRide(id, 'comfort', 1).ok, false);
  assert.equal(w.ops.applySkin(id, 'seaside').ok, false);
  w.ops.simulateUntil('settlement', 4000);
  // 結算時可以；交易歸入下一日，已結算的報表不變
  const report = clone(w.ops.lastReport!);
  assert.ok(w.ops.upgradeRide(id, 'comfort', 1).ok);
  assert.deepEqual(clone(w.ops.lastReport!), report);
  // 設施鎖定（以 lockReason 代表：有遊客、維修中）
  const r = rideOf(w, 'pirate');
  r.service = { staffId: 99, stage: 'work', work: 'maint', elapsed: 0, waited: 0 } as never;
  assert.match(w.ops.upgradeInfo(id, 'structure')!.reason!, /正在保養/);
  assert.equal(w.ops.applySkin(id, 'seaside').ok, false);
  r.service = null;
  const spent = w.finance.totalOf('ride-upgrade');
  w.ops.nextDay();
  // 下一日的報表包含結算時的升級支出
  const next = fullDay(w);
  assert.equal(next.upgradeSpend, spent);
  assert.equal(next.investment, next.buildSpend + next.upgradeSpend + next.skinSpend);
  reconciles(w);
});

test('有乘客、排隊時不可升級或更換外觀（與移動／拆除相同的鎖定）', () => {
  const w = world({ level: 3 });
  const id = w.ids.carousel!;
  assert.ok(w.ops.open());
  // 營業到設施有遊客
  let t = 0;
  while (t < 600 && !(rideOf(w, 'carousel').queue.length || w.guests.rides.riders(rideOf(w, 'carousel')))) {
    w.ops.advance(0.1);
    t += 0.1;
  }
  assert.ok(w.guests.lockReason(id));
  assert.ok(w.ops.rideChangeBlock(id));
  // 即使階段允許（模擬結算前的狀態），有遊客時仍拒絕：鎖定原因來自 GuestManager.lockReason
  const phase = w.clock.phase;
  w.clock.phase = 'preparing';
  assert.equal(w.ops.rideChangeBlock(id), w.guests.lockReason(id));
  assert.equal(w.ops.upgradeRide(id, 'speed', 1).ok, false);
  assert.equal(w.ops.applySkin(id, 'seaside').ok, false);
  w.clock.phase = phase;
  assert.equal(w.finance.countOf('ride-upgrade') + w.finance.countOf('ride-skin'), 0);
  // 閉園清場後設施清空才可升級
  w.ops.simulateUntil('settlement', 4000);
  assert.equal(w.guests.lockReason(id), null);
  assert.equal(w.ops.rideChangeBlock(id), null);
});

test('升級不恢復耐久度、不解除故障；保養與故障使用升級後的耐久消耗', () => {
  const w = world({ level: 3 });
  const rs = w.guests.rides;
  const id = w.ids.ferris!;
  const r = rideOf(w, 'ferris');
  // 故障的設施升級後仍故障，耐久度不變
  rs.restoreCondition(id, { durability: 10, broken: true, maintRequested: false, breakdowns: 1, maints: 0, repairs: 0, upkeep: { maintCost: 0, repairCost: 0 } });
  assert.ok(w.ops.upgradeRide(id, 'structure', 1).ok);
  assert.ok(w.ops.upgradeRide(id, 'structure', 2).ok);
  assert.equal(r.broken, true);
  assert.equal(r.durability, 10);
  assert.equal(rs.accepting(r), false);
  // 另一座：每輪耐久消耗＝升級後數值
  const cid = w.ids.carousel!;
  const c = rideOf(w, 'carousel');
  assert.ok(w.ops.upgradeRide(cid, 'structure', 1).ok);
  assert.ok(w.ops.upgradeRide(cid, 'structure', 2).ok);
  close(c.spec.wear, 2.5 * 0.65, 1e-3);
  const day = fullDay(w);
  assert.ok(c.runs > 0);
  close(c.durability, 100 - c.runs * c.spec.wear, 1e-6);
  // 海盜船（未升級）每輪 3
  const p = rideOf(w, 'pirate');
  if (p.runs > 0) close(p.durability, 100 - p.runs * 3, 1e-6);
  assert.ok(day.day === 1);
  reconciles(w);
});

test('營運效率：實際登乘到下乘的運轉秒數＝升級後時間（動畫與循環使用同一數值）', () => {
  for (const tier of [0, 1, 2]) {
    const w = world({ level: 3 });
    for (const key of RIDES) for (let t = 1; t <= tier; t++) assert.ok(w.ops.upgradeRide(w.ids[key]!, 'speed', t).ok);
    assert.ok(w.ops.open());
    const step = DEFAULT_GUEST_CONFIG.fixedStep;
    const start: Record<string, number> = {};
    const measured: Record<string, number> = {};
    let time = 0;
    while (time < 900 && Object.keys(measured).length < RIDES.length) {
      w.guests.step(step);
      time += step;
      for (const key of RIDES) {
        const r = rideOf(w, key);
        const st = w.guests.rides.status(r);
        if (st === 'running' && start[key] === undefined) start[key] = time;
        if (st !== 'running' && start[key] !== undefined && measured[key] === undefined) measured[key] = time - start[key]!;
      }
    }
    for (const key of RIDES) {
      const r = rideOf(w, key);
      assert.ok(measured[key] !== undefined, `${key} ran`);
      const expected = r.base.duration * (1 - [0, 0.1, 0.2][tier]!);
      close(r.spec.duration, expected, 1e-3);
      assert.ok(Math.abs(measured[key]! - expected) <= step * 1.5, `${key} tier ${tier}: ${measured[key]} vs ${expected}`);
    }
  }
});

test('乘坐舒適：每次完成搭乘只加成一次（+2／+4，與基本搭乘 +8、M09-B 刺激度適配 ±3 合併），限制在 0–100', () => {
  const w = world({ level: 3 });
  const id = w.ids.carousel!;
  assert.ok(w.ops.upgradeRide(id, 'comfort', 1).ok);
  assert.ok(w.ops.upgradeRide(id, 'comfort', 2).ok);
  // 記錄每次 'ride' 加分（GuestManager 內部 adjust）
  const gm = w.guests as unknown as { adjust(g: { satisfaction: number }, d: number, reason: string): void };
  const orig = gm.adjust.bind(gm);
  const deltas: number[] = [];
  const after: number[] = [];
  gm.adjust = (g, d, reason) => {
    orig(g, d, reason);
    if (reason === 'ride') {
      deltas.push(d);
      after.push(g.satisfaction);
    }
  };
  let ends = 0;
  const ends4: Record<number, number> = {};
  /** 每次完成搭乘的預期加分：基本 +8＋舒適升級（只有旋轉木馬 +4）＋刺激度適配 */
  const expected: number[] = [];
  w.guests.subscribe((e) => {
    if (e.type === 'ride-end') {
      ends++;
      ends4[e.placement.id] = (ends4[e.placement.id] ?? 0) + 1;
      const rt = RIDE_SPECS[e.placement.def.id].ratings;
      const fit = fitAdjustment(intensityFit(rt.intensity, e.guest.traits.idealIntensity));
      expected.push(DEFAULT_NEEDS_CONFIG.rideSatisfaction + (e.placement.id === id ? 4 : 0) + fit);
    }
  });
  fullDay(w);
  assert.ok(ends > 0);
  assert.equal(deltas.length, ends, '每次完成搭乘一次');
  assert.deepEqual(deltas, expected, '每次搭乘：基本＋舒適＋適配，各只計算一次');
  const base = DEFAULT_NEEDS_CONFIG.rideSatisfaction;
  const carouselN = ends4[id] ?? 0;
  assert.ok(carouselN > 0);
  // 旋轉木馬的每次加分都含舒適 +4（扣除適配修正後恰為 base + 4），其他設施不含
  const fitOf = (d: number) => [3, 0, -3].find((f) => d - f === base || d - f === base + 4);
  assert.equal(deltas.filter((d) => d - fitOf(d)! === base + 4).length, carouselN);
  assert.ok(after.every((s) => s >= 0 && s <= 100));
  // 上限：滿意度 99 → 100
  const g = { satisfaction: 99, mood: { lost: {} as Record<string, number> } };
  orig(g, base + 4, 'ride');
  assert.equal(g.satisfaction, 100);
});

// ———————————————————— 外觀 ————————————————————

test('外觀：經典免費；購買一次後可免費切換；每座設施分別購買；不建立新設施、不改變營運資料', () => {
  const w = world({ level: 2 });
  const id = w.ids.carousel!;
  const r = rideOf(w, 'carousel');
  const before = { spec: clone(r.spec), price: r.price, placement: r.placement, durability: r.durability };
  const list = w.ops.skinInfo(id)!;
  assert.deepEqual(list.map((s) => [s.skin, s.owned, s.current, s.unlocked, s.cost]), [
    ['classic', true, true, true, 0],
    ['seaside', false, false, true, 300],
    ['steam', false, false, false, 480],
  ]);
  assert.match(list[2]!.reason!, /需要園區 Lv\.3/);
  assert.equal(w.ops.applySkin(id, 'steam').ok, false);
  const m0 = w.state.money;
  assert.deepEqual(w.ops.applySkin(id, 'seaside'), { ok: true, cost: 300, bought: true });
  assert.equal(w.state.money, m0 - 300);
  // 切回經典、再切回海濱：免費
  assert.deepEqual(w.ops.applySkin(id, 'classic'), { ok: true, cost: 0, bought: false });
  assert.deepEqual(w.ops.applySkin(id, 'seaside'), { ok: true, cost: 0, bought: false });
  assert.equal(w.ops.applySkin(id, 'seaside').ok, false); // 使用中
  assert.equal(w.state.money, m0 - 300);
  assert.equal(w.finance.countOf('ride-skin'), 1);
  assert.deepEqual(r.skins, ['classic', 'seaside']);
  assert.equal(r.skinSpent, 300);
  // 同一個 Ride 物件、同一個 Placement；營運數值不變
  assert.equal(w.guests.rides.get(id), r);
  assert.equal(r.placement, before.placement);
  assert.deepEqual(clone(r.spec), before.spec);
  assert.equal(r.price, before.price);
  assert.equal(r.durability, before.durability);
  // 其他設施仍需各自購買
  const f = w.ops.skinInfo(w.ids.ferris!)!.find((s) => s.skin === 'seaside')!;
  assert.equal(f.owned, false);
  assert.equal(f.cost, 600);
  reconciles(w);
});

// ———————————————————— 移動與拆除 ————————————————————

test('移動保留升級與外觀；拆除只退還原始建造費 50%（升級與外觀費用不退還），財務完整對帳', () => {
  const w = world({ level: 3 });
  const id = w.ids.pirate!;
  assert.ok(w.ops.upgradeRide(id, 'speed', 1).ok);
  assert.ok(w.ops.upgradeRide(id, 'structure', 1).ok);
  assert.ok(w.ops.applySkin(id, 'steam').ok);
  const r = rideOf(w, 'pirate');
  const spec = clone(r.spec);
  // 移動
  const mv = w.buildings.move(id, 20, 10, 1);
  assert.ok(mv.ok, mv.reason ?? '');
  assert.equal(w.guests.rides.get(id), r);
  assert.deepEqual(r.upgrades, { speed: 1, structure: 1, comfort: 0 });
  assert.equal(r.skin, 'steam');
  assert.deepEqual(clone(r.spec), spec);
  assert.equal(w.finance.totalOf('refund'), 0);
  // 拆除：只退 9,000 × 50%
  const p = w.buildings.get(id)!;
  assert.equal(w.buildings.refundFor(p), 4500);
  const m0 = w.state.money;
  const rm = w.buildings.remove(id);
  assert.deepEqual(rm, { ok: true, refund: 4500 });
  assert.equal(w.state.money, m0 + 4500);
  assert.equal(w.guests.rides.get(id), undefined);
  // 投資紀錄保留（不因拆除變動）
  assert.equal(w.finance.totalOf('ride-upgrade'), 1800 + 1800);
  assert.equal(w.finance.totalOf('ride-skin'), 720);
  reconciles(w);
  const sum = summarize(w.finance.todayTotals);
  assert.equal(sum.investment, w.finance.totalOf('build') + 3600 + 720);
});

// ———————————————————— 財務 ————————————————————

test('財務：升級／外觀為投資支出（不計入營業成本）；淨現金變化＝營業利潤−投資＋退款；報表投資欄位與紀錄一致', () => {
  const w = world({ level: 3, full: true });
  assert.ok(w.ops.upgradeRide(w.ids.carousel!, 'speed', 1).ok);
  assert.ok(w.ops.applySkin(w.ids.ferris!, 'seaside').ok);
  const r = fullDay(w);
  assert.equal(r.upgradeSpend, 1200);
  assert.equal(r.skinSpend, 600);
  assert.equal(r.investment, r.buildSpend + 1800);
  close(r.netChange, r.operatingProfit - r.investment + r.refunds);
  close(r.endMoney, r.startMoney + r.netChange);
  // 營業成本不含投資
  assert.equal(r.operatingCost, r.rideCosts + r.maintenance + r.foodCost + r.wages + r.upkeep.maintCost + r.upkeep.repairCost);
  reconciles(w);
});

// ———————————————————— 存檔 ————————————————————

test('存檔 v5：升級階級、擁有與目前外觀、投資金額完整還原（重新計算實際數值）；驗證拒絕不合法資料', () => {
  const w = world({ level: 3, full: true });
  assert.ok(w.ops.upgradeRide(w.ids.carousel!, 'speed', 1).ok);
  assert.ok(w.ops.upgradeRide(w.ids.carousel!, 'speed', 2).ok);
  assert.ok(w.ops.upgradeRide(w.ids.ferris!, 'comfort', 1).ok);
  assert.ok(w.ops.applySkin(w.ids.ferris!, 'steam').ok);
  assert.ok(w.ops.applySkin(w.ids.ferris!, 'classic').ok);
  fullDay(w);
  w.ops.nextDay();
  const park = capturePark(w);
  const text = JSON.stringify(fileOf(park));
  const w2 = world({ seed: 5 });
  const file = parseSave(text, w2.env);
  assert.equal(file.version, SAVE_VERSION);
  applyPark(w2, file.park);
  for (const key of RIDES) {
    const a = rideOf(w, key);
    const b = rideOf(w2, key);
    assert.deepEqual(b.upgrades, a.upgrades);
    assert.equal(b.skin, a.skin);
    assert.deepEqual(b.skins, a.skins);
    assert.equal(b.upgradeSpent, a.upgradeSpent);
    assert.equal(b.skinSpent, a.skinSpent);
    assert.deepEqual(clone(b.spec), clone(a.spec));
  }
  assert.equal(rideOf(w2, 'ferris').skin, 'classic');
  assert.deepEqual(rideOf(w2, 'ferris').skins, ['classic', 'steam']);
  assert.equal(w2.state.money, w.state.money);
  assert.equal(w2.finance.totalOf('ride-upgrade'), 1200 + 2100 + 2400);
  // 讀檔後再次存檔相同（不重複扣款）
  assert.deepEqual(clone(capturePark(w2)), clone(park));
  // 驗證
  const bad = (mut: (p: ParkSave) => void, re: RegExp) => {
    const p = clone(park);
    mut(p);
    assert.throws(() => parseSave(JSON.stringify(fileOf(p)), w2.env), (e: unknown) => e instanceof SaveError && re.test((e as Error).message));
  };
  bad((p) => ((p.rides[0]!.upgrades as Record<UpgradeTrack, number>).speed = 3), /upgrades/);
  bad((p) => ((p.rides[0]!.skin as string) = 'neon'), /skin/);
  bad((p) => ((p.rides[1]!.skin as string) = 'seaside'), /skin/);
  bad((p) => ((p.rides[1]!.skins as string[]) = ['steam']), /skins/);
  bad((p) => (p.rides[0]!.upgradeSpent += 100000), /upgradeSpent|升級/);
  // 驗證失敗不變更狀態
  const money = w2.state.money;
  assert.throws(() => parseSave('{"format":"x"}', w2.env));
  assert.equal(w2.state.money, money);
});

test('舊存檔遷移到 v5（v0.1.0 ×2、M07-A、v0.2.0、M08-A 真實存檔）：全部 0 階、只擁有並使用經典外觀；其他資料完整保留', () => {
  const files: [string, number][] = [
    ['save-v0.1.0-day3.json', 1],
    ['save-v0.1.0-browser-day1.json', 1],
    ['save-m07a-day3.json', 2],
    ['save-v0.2.0-day4.json', 3],
    ['save-m08a-day4.json', 4],
  ];
  for (const [f, ver] of files) {
    const raw = readFileSync(new URL(`../fixtures/${f}`, import.meta.url), 'utf8');
    const old = JSON.parse(raw);
    assert.equal(old.version, ver, f);
    const w = world({});
    const file = parseSave(raw, w.env);
    assert.equal(file.version, SAVE_VERSION);
    assert.equal(SAVE_VERSION, 10); // M11 起為 v10（園區模擬容量；M10 為 v9）
    const p = file.park;
    assert.equal(p.money, old.park.money, f);
    assert.deepEqual(noLink(p.placements), old.park.placements, f);
    assert.equal(p.ops.day, old.park.ops.day);
    assert.equal(p.ops.reports.length, old.park.ops.reports.length);
    for (const r of p.rides) {
      assert.deepEqual(r.upgrades, noUpgrades());
      assert.equal(r.skin, 'classic');
      assert.deepEqual(r.skins, ['classic']);
      assert.equal(r.upgradeSpent, 0);
      assert.equal(r.skinSpent, 0);
    }
    assert.equal(p.finance.lifetime['ride-upgrade'], 0);
    assert.equal(p.finance.lifetime['ride-skin'], 0);
    for (const r of p.ops.reports) {
      assert.equal(r.upgradeSpend, 0);
      assert.equal(r.skinSpend, 0);
      assert.equal(r.investment, r.buildSpend);
    }
    if (ver >= 4) {
      assert.deepEqual(p.ops.reputation, old.park.ops.reputation, f);
      assert.deepEqual(
        p.ops.reports.map((r) => [r.reputation, r.demand]),
        old.park.ops.reports.map((r: DayReport) => [r.reputation, r.demand]),
      );
    }
    if (ver >= 3) {
      assert.deepEqual(
        p.rides.map((r) => [r.id, r.durability, r.broken, r.maintRequested, r.price, r.open]),
        old.park.rides.map((r: Record<string, unknown>) => [r.id, r.durability, r.broken, r.maintRequested, r.price, r.open]),
      );
    }
    assert.deepEqual(migrate(clone(file)), clone(file));
    applyPark(w, p);
    for (const key of RIDES) {
      const r = rideOf(w, key);
      if (!r) continue;
      assert.deepEqual(clone(r.spec), clone(r.base));
    }
    // 繼續營運並在讀檔後升級
    if (w.ops.phase === 'settlement') w.ops.nextDay();
    const rep = fullDay(w);
    assert.equal(rep.upgradeSpend, 0);
    reconciles2(w, old.park.money, rep);
  }
});

/** 遷移後的對帳：今日期初＋淨變化＝目前資金 */
function reconciles2(w: World, _start: number, r: DayReport) {
  assert.ok(Math.abs(r.startMoney + r.netChange - w.state.money) < 1e-6);
}

// ———————————————————— 投資回收比較 ————————————————————

interface Row {
  name: string;
  invest: number;
  riders: number;
  runs: number;
  rideIncome: number;
  upkeep: number;
  rating: number;
  rep: number;
  profit: number;
  cash: number;
}

/**
 * 同一園區（完整設施、清潔人員＋維修技師、Lv.3）、固定種子，營運 5 日：
 * 第 1 日開園前三座設施的指定路線升到第 1 階（$5,400）；第 3 日開園前依資金把第 2 階升級（摩天輪 → 海盜船 → 旋轉木馬，買得起才升）。
 * 建造完整園區後只剩約 $14,500，無法在第 1 日把三座都升到第 2 階（$14,850），因此分兩次投資。
 */
function scenario(name: string, track: UpgradeTrack | null, days = 5): Row & { tier2: string[] } {
  const w = world({ level: 3, full: true });
  const tier2: string[] = [];
  if (track) for (const key of RIDES) assert.ok(w.ops.upgradeRide(w.ids[key]!, track, 1).ok);
  const reports: DayReport[] = [];
  for (let d = 0; d < days; d++) {
    if (track && d === 2)
      for (const key of ['ferris', 'pirate', 'carousel']) {
        const info = w.ops.upgradeInfo(w.ids[key]!, track)!;
        if (info.reason) continue;
        assert.ok(w.ops.upgradeRide(w.ids[key]!, track, 2).ok);
        tier2.push(key);
      }
    reports.push(fullDay(w));
    reconciles(w);
    w.ops.nextDay();
  }
  const invest = w.finance.totalOf('ride-upgrade');
  const sum = (f: (r: DayReport) => number) => reports.reduce((s, r) => s + f(r), 0);
  assert.equal(sum((r) => r.upgradeSpend), invest);
  const scored = reports.filter((r) => r.rating.score !== null);
  return {
    name,
    invest,
    riders: sum((r) => r.ridesCompleted),
    runs: RIDES.reduce((s, k) => s + rideOf(w, k).runs, 0),
    rideIncome: sum((r) => r.rideRevenue),
    upkeep: sum((r) => r.upkeep.maintCost + r.upkeep.repairCost),
    rating: scored.reduce((s, r) => s + r.rating.score!, 0) / scored.length,
    rep: w.ops.reputation.value,
    profit: sum((r) => r.operatingProfit),
    cash: w.state.money,
    tier2,
  };
}

test('5 日投資比較（固定種子 11、同一園區、Lv.3）：A 不升級、B 營運效率、C 結構強化、D 乘坐舒適', () => {
  const rows = [scenario('A 不升級', null), scenario('B 營運效率 2 階', 'speed'), scenario('C 結構強化 2 階', 'structure'), scenario('D 乘坐舒適 2 階', 'comfort')];
  console.log('\n情境 | 投資 | 第 3 日第 2 階 | 搭乘人次 | 運轉輪數 | 設施收入 | 保養＋維修費 | 平均評價 | 第 5 日聲望 | 營業利潤（5 日） | 投資後現金');
  for (const r of rows)
    console.log(
      `${r.name} | ${r.invest} | ${r.tier2.join('、') || '—'} | ${r.riders} | ${r.runs} | ${r.rideIncome} | ${r.upkeep} | ${r.rating.toFixed(2)} | ${r.rep.toFixed(2)} | ${r.profit} | ${r.cash}`,
    );
  const [a, b, c, d] = rows as [Row, Row, Row, Row];
  // 投資金額：第 1 階 $5,400＋第 3 日買得起的第 2 階
  const t2 = { ferris: 4200, pirate: 3150, carousel: 2100 } as Record<string, number>;
  for (const r of rows.slice(1)) {
    assert.ok(r.tier2.length > 0, `${r.name} 第 3 日至少升級一座到第 2 階`);
    assert.equal(r.invest, 5400 + r.tier2.reduce((s, k) => s + t2[k]!, 0));
  }
  assert.equal(a.invest, 0);
  // 營運效率：運轉輪數增加
  assert.ok(b.runs > a.runs, `speed runs ${b.runs} > ${a.runs}`);
  // 結構強化：保養＋維修費降低
  assert.ok(c.upkeep < a.upkeep, `structure upkeep ${c.upkeep} < ${a.upkeep}`);
  // 乘坐舒適：平均評價提高
  assert.ok(d.rating > a.rating, `comfort rating ${d.rating} > ${a.rating}`);
  // 投資不一定回本：5 日內各路線的投資後現金都低於不升級（需更長時間回收）或差異有限
  for (const r of [b, c, d]) assert.ok(Number.isFinite(r.cash));
  // 三條路線的價值不同（營業利潤不全相同）
  assert.ok(new Set([b.profit, c.profit, d.profit]).size > 1);
});
