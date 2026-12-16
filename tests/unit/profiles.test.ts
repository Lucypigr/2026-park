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
import type { Guest } from '../../src/guests/Guest.ts';
import { createRng, DEFAULT_GUEST_CONFIG } from '../../src/guests/guestConfig.ts';
import {
  CHOICE_REASON_LABELS,
  drawTraits,
  FIT_RULES,
  fitAdjustment,
  GUEST_PROFILES,
  intensityFit,
  NAUSEA_RULES,
  nauseaGain,
  nauseaLevel,
  PREFERENCE_RULES,
  priceValue,
  PROFILE_KEYS,
  PROFILE_THOUGHTS,
  scoreRide,
  type GuestTraits,
  type ProfileKey,
  type RideChoiceInput,
} from '../../src/guests/guestProfiles.ts';
import { Finance, FINANCE_KINDS, isIncomeKind } from '../../src/economy/Finance.ts';
import { GameClock, ParkOps, type DayReport } from '../../src/economy/ParkOps.ts';
import { ECONOMY } from '../../src/economy/economyConfig.ts';
import { RIDE_SPECS } from '../../src/rides/rideConfig.ts';
import type { RideRatings } from '../../src/rides/rideRatings.ts';
import { applyPark, capturePark } from '../../src/save/parkSave.ts';
import { migrate, parseSave, SAVE_FORMAT, SAVE_VERSION, type ParkSave, type SaveFile } from '../../src/save/saveFormat.ts';

/**
 * M09-B：遊客個性、設施偏好、價值判斷與暈眩（固定種子、固定步長）。
 * 測試園區道路：(15,29)→(15,18)、(8,18)→(24,18)、(15,22)→(22,22)、(11,22)→(14,22)
 * 遊樂設施：旋轉木馬 (16,14)、摩天輪 (8,15)、海盜船 (20,15)；長椅 (9,19)、(17,23)、(19,23)、(12,23)
 */
type XZ = { x: number; z: number };
type RideKey = 'carousel' | 'ferris' | 'pirate';

interface Opts {
  seed?: number;
  rides?: RideKey[];
  benches?: number;
  shops?: boolean;
  /** 歷史最高等級（聲望同時設定） */
  level?: 1 | 2 | 3;
}

const RIDE_AT: Record<RideKey, [string, number, number]> = {
  carousel: ['carousel', 16, 14],
  ferris: ['ferris-wheel', 8, 15],
  pirate: ['pirate-ship', 20, 15],
};
const BENCH_AT: [number, number][] = [
  [9, 19],
  [17, 23],
  [19, 23],
  [12, 23],
];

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
  const road = (a: XZ, b: XZ) => assert.ok(buildings.buildPath(path, a, b).ok);
  const put = (id: string, x: number, z: number, rot: Rotation = 0): Placement => {
    const r = buildings.place(getFacility(id), x, z, rot);
    assert.ok(r.ok, `place ${id} at ${x},${z}: ${r.ok ? '' : r.reason}`);
    return r.ok ? r.placement : (null as never);
  };
  road({ x: 15, z: 29 }, { x: 15, z: 18 });
  road({ x: 8, z: 18 }, { x: 24, z: 18 });
  road({ x: 15, z: 22 }, { x: 22, z: 22 });
  road({ x: 11, z: 22 }, { x: 14, z: 22 });
  const ids: Record<string, number> = {};
  for (const k of o.rides ?? ['carousel', 'ferris', 'pirate']) {
    const [id, x, z] = RIDE_AT[k];
    ids[k] = put(id, x, z).id;
  }
  if (o.shops !== false) {
    ids.burger = put('burger-shop', 12, 19, 2).id;
    ids.drink = put('drink-shop', 17, 19, 2).id;
    ids.restroom = put('restroom', 20, 20, 0).id;
  }
  for (let i = 0; i < (o.benches ?? 0); i++) ids[`bench${i + 1}`] = put('bench', BENCH_AT[i][0], BENCH_AT[i][1], 2).id;
  const level = o.level ?? 1;
  if (level > 1) ops.reputation.restore({ value: level === 3 ? 80 : 65, maxLevel: level, lastDay: 0, history: [] });
  const events: GuestEvent[] = [];
  guests.subscribe((e) => events.push(e));
  const env = { map: layout.map, entrance: layout.entrance };
  return { layout, env, state, clock, finance, buildings, network, guests, ops, ids, events, put, land: layout.land };
}
type World = ReturnType<typeof world>;

function fullDay(w: World): DayReport {
  assert.ok(w.ops.open());
  w.ops.simulateUntil('settlement', 4000);
  assert.equal(w.ops.phase, 'settlement');
  return w.ops.lastReport!;
}

/** 資金＝初始 50,000＋全部財務紀錄（沒有未記帳的資金變動） */
function reconciles(w: World) {
  let net = 0;
  for (const k of FINANCE_KINDS) net += isIncomeKind(k) ? w.finance.totalOf(k) : -w.finance.totalOf(k);
  assert.ok(Math.abs(50000 + net - w.state.money) < 1e-6, 'money reconciles with ledger');
}

const onAdmit = (w: World, fn: (g: Guest) => void) =>
  w.guests.subscribe((e) => {
    if (e.type === 'admit') fn(e.guest);
  });
const ridesOf = (w: World) => w.events.filter((e): e is Extract<GuestEvent, { type: 'ride-end' }> => e.type === 'ride-end');
const ratingOf = (defId: string): RideRatings => RIDE_SPECS[defId].ratings;
const file = (park: ParkSave): SaveFile => ({ format: SAVE_FORMAT, version: SAVE_VERSION, gameVersion: '0.3.0', savedAt: '2026-12-12T00:00:00.000Z', revision: 1, saveId: 'test', park });
const traitsOf = (p: ProfileKey, tol?: number): GuestTraits => {
  const d = GUEST_PROFILES[p];
  return { profile: p, idealIntensity: d.idealIntensity, maxIntensity: d.maxIntensity, nauseaTolerance: tol ?? Math.round((d.toleranceMin + d.toleranceMax) / 2) };
};
const input = (defId: string, o: Partial<RideChoiceInput> = {}): RideChoiceInput => ({
  ratings: ratingOf(defId),
  price: RIDE_SPECS[defId].price,
  basePrice: RIDE_SPECS[defId].price,
  waitSeconds: 0,
  distance: 6,
  typeRidden: 0,
  ...o,
});

// ═══════════ 設定資料 ═══════════

test('設定資料：三種個性（比例 35/40/25、理想刺激度、上限、暈眩耐受度）與權重集中定義，權重合計 1', () => {
  assert.deepEqual(
    PROFILE_KEYS.map((k) => {
      const p = GUEST_PROFILES[k];
      return [p.label, p.share, p.idealIntensity, p.maxIntensity, p.toleranceMin, p.toleranceMax];
    }),
    [
      ['休閒型', 0.35, 15, 55, 20, 45],
      ['均衡型', 0.4, 40, 80, 45, 70],
      ['刺激型', 0.25, 70, 100, 65, 90],
    ],
  );
  const w = PREFERENCE_RULES.weights;
  assert.deepEqual([w.excitement, w.intensity, w.nausea, w.value, w.queue, w.distance], [0.25, 0.3, 0.15, 0.15, 0.1, 0.05]);
  assert.ok(Math.abs(Object.values(w).reduce((a, b) => a + b, 0) - 1) < 1e-9);
  assert.deepEqual([NAUSEA_RULES.recover, NAUSEA_RULES.benchRecover, NAUSEA_RULES.mildAt, NAUSEA_RULES.strongAt, NAUSEA_RULES.severeAt], [0.15, 0.6, 30, 60, 80]);
  assert.deepEqual([FIT_RULES.goodAt, FIT_RULES.poorBelow, FIT_RULES.goodBonus, FIT_RULES.poorPenalty], [80, 50, 3, 3]);
  for (const k of Object.keys(CHOICE_REASON_LABELS)) assert.ok(CHOICE_REASON_LABELS[k as keyof typeof CHOICE_REASON_LABELS]);
});

// ═══════════ A. 個性及偏好 ═══════════

test('A：個性比例符合抽樣分布（20,000 位）、耐受度在各自範圍內；相同種子產生相同特徵', () => {
  const sample = (seed: number) => {
    const rng = createRng(seed);
    return Array.from({ length: 20000 }, () => drawTraits(rng(), rng()));
  };
  const a = sample(4242);
  const n = { casual: 0, balanced: 0, thrill: 0 } as Record<ProfileKey, number>;
  for (const t of a) {
    n[t.profile]++;
    const d = GUEST_PROFILES[t.profile];
    assert.equal(t.idealIntensity, d.idealIntensity);
    assert.equal(t.maxIntensity, d.maxIntensity);
    assert.ok(Number.isInteger(t.nauseaTolerance) && t.nauseaTolerance >= d.toleranceMin && t.nauseaTolerance <= d.toleranceMax, `${t.profile} ${t.nauseaTolerance}`);
  }
  for (const k of PROFILE_KEYS) assert.ok(Math.abs(n[k] / a.length - GUEST_PROFILES[k].share) < 0.015, `${k} ${(n[k] / a.length).toFixed(3)}`);
  // 耐受度涵蓋整個範圍（兩端都會出現）
  for (const k of PROFILE_KEYS) {
    const tols = a.filter((t) => t.profile === k).map((t) => t.nauseaTolerance);
    assert.equal(Math.min(...tols), GUEST_PROFILES[k].toleranceMin);
    assert.equal(Math.max(...tols), GUEST_PROFILES[k].toleranceMax);
  }
  assert.deepEqual(sample(4242).slice(0, 500), a.slice(0, 500));
  // 邊界：亂數 0 → 休閒型最低耐受；接近 1 → 刺激型最高耐受
  assert.deepEqual(drawTraits(0, 0), { profile: 'casual', idealIntensity: 15, maxIntensity: 55, nauseaTolerance: 20 });
  assert.deepEqual(drawTraits(0.999999, 0.999999), { profile: 'thrill', idealIntensity: 70, maxIntensity: 100, nauseaTolerance: 90 });
});

test('A：同一種子的園區產生相同遊客特徵；個性在入園期間不因重新選擇目的地而改變', () => {
  const run = () => {
    const w = world({ seed: 31 });
    const atAdmit = new Map<number, string>();
    const changed: number[] = [];
    let checks = 0;
    w.guests.subscribe((e) => {
      if (e.type === 'admit') atAdmit.set(e.guest.id, JSON.stringify(e.guest.traits));
      else if (e.type === 'ride-end' || e.type === 'arrive' || e.type === 'despawn') {
        checks++;
        if (atAdmit.get(e.guest.id) !== JSON.stringify(e.guest.traits)) changed.push(e.guest.id);
      }
    });
    fullDay(w);
    assert.deepEqual(changed, []);
    assert.ok(checks > 300, `checks ${checks}`);
    return [...atAdmit.values()];
  };
  const a = run();
  assert.ok(a.length > 80);
  assert.deepEqual(run(), a);
});

test('A：偏好評分（條件相同）：休閒型偏好溫和設施；刺激型偏好海盜船且仍可搭溫和設施；分數不含 NaN', () => {
  const casual = { traits: traitsOf('casual'), nausea: 0 };
  const balanced = { traits: traitsOf('balanced'), nausea: 0 };
  const thrill = { traits: traitsOf('thrill'), nausea: 0 };
  const same = { price: 20, basePrice: 20, waitSeconds: 20, distance: 8 };
  const s = (g: typeof casual, d: string) => scoreRide(g, input(d, same));
  // 休閒型：摩天輪、旋轉木馬分數高於海盜船（海盜船 65 也超過休閒型上限 55，實際不會被選擇）
  assert.ok(s(casual, 'carousel').weight > s(casual, 'pirate-ship').weight * 2);
  assert.ok(s(casual, 'ferris-wheel').weight > s(casual, 'pirate-ship').weight * 2);
  // 刺激型：海盜船的選擇權重明顯高於旋轉木馬，但旋轉木馬仍大於 0（只是優先程度較低）
  assert.ok(s(thrill, 'pirate-ship').weight > s(thrill, 'carousel').weight * 2);
  assert.ok(s(thrill, 'carousel').weight > 0);
  assert.equal(s(thrill, 'pirate-ship').reason, 'intensity', '最大加權項：刺激度適配 95 × 0.3');
  // 均衡型介於中間
  const ratio = (g: typeof casual) => s(g, 'pirate-ship').weight / s(g, 'carousel').weight;
  assert.ok(ratio(casual) < ratio(balanced) && ratio(balanced) < ratio(thrill));
  // 刺激度適配：100 − |刺激度 − 理想|
  assert.equal(s(thrill, 'pirate-ship').parts.intensity, 95);
  assert.equal(s(thrill, 'carousel').parts.intensity, 45);
  assert.equal(s(casual, 'carousel').parts.intensity, 100);
  // 所有分數皆為有限值且在 0–100
  for (const g of [casual, balanced, thrill])
    for (const d of Object.keys(RIDE_SPECS)) {
      const r = s(g, d);
      for (const v of Object.values(r.parts)) assert.ok(Number.isFinite(v) && v >= 0 && v <= 100);
      assert.ok(Number.isFinite(r.weight) && r.weight > 0);
    }
  // 已體驗過同類型設施：不加分，權重 × 0.5
  const fresh = scoreRide(thrill, input('pirate-ship', same));
  const again = scoreRide(thrill, input('pirate-ship', { ...same, typeRidden: 1 }));
  assert.ok(Math.abs(fresh.score - again.score - PREFERENCE_RULES.unvisitedBonus) < 1e-9);
  assert.ok(again.weight < fresh.weight * PREFERENCE_RULES.experiencedFactor);
  // 排隊、距離越長分數越低
  assert.ok(scoreRide(thrill, input('pirate-ship', { ...same, waitSeconds: 80 })).score < fresh.score);
  assert.ok(scoreRide(thrill, input('pirate-ship', { ...same, distance: 40 })).score < fresh.score);
  // 決策可重現：相同輸入相同結果；同分時理由依固定順序
  assert.deepEqual(scoreRide(thrill, input('pirate-ship', same)), fresh);
});

test('A：混合園區 3 個種子：刺激型搭海盜船的比例 > 均衡型 > 休閒型（0）；刺激型仍會搭溫和設施；超過上限的設施從未被搭乘', () => {
  const share = { casual: [0, 0], balanced: [0, 0], thrill: [0, 0] } as Record<ProfileKey, [number, number]>;
  let violations = 0;
  for (const seed of [11, 23, 37]) {
    const w = world({ seed });
    fullDay(w);
    for (const e of ridesOf(w)) {
      const k = e.guest.traits.profile;
      share[k][1]++;
      if (e.placement.def.id === 'pirate-ship') share[k][0]++;
      if (ratingOf(e.placement.def.id).intensity > e.guest.traits.maxIntensity) violations++;
    }
    reconciles(w);
  }
  const r = (k: ProfileKey) => share[k][0] / share[k][1];
  console.log(`  海盜船占各類型搭乘：休閒 ${(r('casual') * 100).toFixed(1)}%・均衡 ${(r('balanced') * 100).toFixed(1)}%・刺激 ${(r('thrill') * 100).toFixed(1)}%`);
  assert.equal(violations, 0);
  assert.equal(share.casual[0], 0, '休閒型（上限 55）不搭海盜船（65）');
  assert.ok(r('thrill') > r('balanced'), `thrill ${r('thrill')} > balanced ${r('balanced')}`);
  assert.ok(r('balanced') > 0.2);
  assert.ok(share.thrill[1] - share.thrill[0] > 50, '刺激型仍搭旋轉木馬／摩天輪');
});

test('A：刺激度上限是硬性條件：海盜船刺激度改為 85 時均衡型（上限 80）完全不搭，刺激型照常', () => {
  const saved = RIDE_SPECS['pirate-ship'].ratings;
  try {
    (RIDE_SPECS['pirate-ship'] as { ratings: RideRatings }).ratings = { ...saved, intensity: 85 };
    const w = world({ seed: 23 });
    fullDay(w);
    const pirate = ridesOf(w).filter((e) => e.placement.def.id === 'pirate-ship');
    assert.ok(pirate.length > 20);
    assert.ok(pirate.every((e) => e.guest.traits.profile === 'thrill'));
  } finally {
    (RIDE_SPECS['pirate-ship'] as { ratings: RideRatings }).ratings = saved;
  }
});

test('A：新園區只有旋轉木馬：三種類型都能入園並搭乘（刺激型不會因沒有高刺激設施被拒絕），收支一致', () => {
  const w = world({ rides: ['carousel'], seed: 5 });
  const r = fullDay(w);
  assert.equal(r.rejectReasons.intensity, 0);
  for (const k of PROFILE_KEYS) {
    assert.ok(r.profiles!.admitted[k] > 5, `${k} admitted`);
    assert.ok(r.profiles!.rides[k] > 5, `${k} rides`);
  }
  // 刺激型搭旋轉木馬適配 45（< 50）：搭乘加分 8 − 3，並出現「想玩更刺激」的想法
  const thrillRide = ridesOf(w).find((e) => e.guest.traits.profile === 'thrill')!;
  assert.ok(thrillRide.guest.thoughts.some((t) => t.text === PROFILE_THOUGHTS.wantMore) || thrillRide.guest.thoughts.length === 5);
  reconciles(w);
});

// ═══════════ B. 價格及營運 ═══════════

test('B：價格價值隨票價提高而降低；免費與基準票價 0 不出現除以零、NaN 或無限值', () => {
  const q = 80;
  const vals = [0, 10, 20, 30, 40, 60, 100].map((p) => priceValue(q, p, 20));
  for (let i = 1; i < vals.length; i++) assert.ok(vals[i] <= vals[i - 1], `${vals.join(',')}`);
  assert.ok(vals[1] > vals[3]);
  assert.equal(priceValue(q, 0, 20), 100, '免費＝最高價值（限制在 100）');
  assert.equal(priceValue(q, 20, 20), 80, '基準票價＝感知品質');
  assert.equal(priceValue(q, 60, 20), 0, '3 倍票價：價值 0');
  for (const [p, b] of [
    [0, 0],
    [10, 0],
    [NaN, 20],
    [Infinity, 20],
    [-5, 20],
  ] as const) {
    const v = priceValue(q, p, b);
    assert.ok(Number.isFinite(v) && v >= 0 && v <= 100, `${p}/${b} → ${v}`);
  }
  const free = scoreRide({ traits: traitsOf('thrill'), nausea: 0 }, input('pirate-ship', { price: 0, basePrice: 0 }));
  assert.ok(Number.isFinite(free.score) && Number.isFinite(free.weight));
  const broken = scoreRide({ traits: traitsOf('thrill'), nausea: NaN }, input('pirate-ship', { waitSeconds: NaN, distance: NaN }));
  assert.ok(Number.isFinite(broken.score) && Number.isFinite(broken.weight));
  // 票價提高 → 感知價值與偏好分數降低
  const g = { traits: traitsOf('balanced'), nausea: 0 };
  assert.ok(scoreRide(g, input('pirate-ship', { price: 26 })).score < scoreRide(g, input('pirate-ship', { price: 20 })).score);
});

test('B：海盜船票價 $20 → $26（在價格接受範圍內）：同種子的海盜船搭乘占比下降；鎖價與付款一致', () => {
  const pirateShare = (price: number) => {
    let p = 0;
    let all = 0;
    for (const seed of [11, 23, 37]) {
      const w = world({ seed });
      w.ops.setRidePrice(w.ids.pirate, price);
      fullDay(w);
      for (const e of ridesOf(w)) {
        if (e.guest.traits.profile === 'casual') continue;
        all++;
        if (e.placement.def.id === 'pirate-ship') p++;
      }
      // 每一筆票價收入都使用排隊時鎖定的價格
      const fares = w.events.filter((e): e is Extract<GuestEvent, { type: 'fare' }> => e.type === 'fare' && e.placement.def.id === 'pirate-ship');
      assert.ok(fares.every((f) => f.amount === price));
      reconciles(w);
    }
    return p / all;
  };
  const base = pirateShare(20);
  const high = pirateShare(26);
  console.log(`  均衡＋刺激型的海盜船占比：$20 ${(base * 100).toFixed(1)}% → $26 ${(high * 100).toFixed(1)}%`);
  assert.ok(high < base, `${high} < ${base}`);
});

test('B：只有海盜船：休閒型以「沒有符合刺激度接受範圍的設施」拒絕（單一原因、不收門票）；財務一致', () => {
  const w = world({ rides: ['pirate'], seed: 9 });
  const r = fullDay(w);
  assert.ok(r.rejectReasons.intensity > 10);
  assert.equal(r.profiles!.admitted.casual, 0);
  assert.equal(r.profiles!.rejectedIntensity, r.rejectReasons.intensity);
  assert.equal(r.rejected, Object.values(r.rejectReasons).reduce((a, b) => a + b, 0), '每次拒絕只計入一個原因');
  assert.equal(r.demand!.potential, r.demand!.admitted + r.demand!.rejected + r.demand!.capacity + r.demand!.unreachable);
  assert.equal(r.ticketRevenue, r.admissions * w.ops.ticketPrice, '拒絕入園不產生門票收入');
  assert.equal(w.events.filter((e) => e.type === 'reject').length, r.rejected);
  reconciles(w);
});

test('B：故障、停止營運、斷路的設施不會被選擇；價格超過接受程度與金錢不足仍照既有規則排除', () => {
  const w = world({ seed: 13 });
  assert.ok(w.ops.open());
  w.ops.simulate(40);
  // 停止海盜船：之後沒有遊客加入海盜船隊伍
  assert.ok(w.guests.setRideOpen(w.ids.pirate, false));
  const mark = w.events.length;
  w.ops.simulate(60);
  const joined = w.events.slice(mark).filter((e) => e.type === 'arrive' && e.placement.id === w.ids.pirate);
  assert.equal(joined.length, 0);
  // 旋轉木馬故障：不會被選擇
  const cr = w.guests.rides.get(w.ids.carousel)!;
  w.guests.rides.restoreCondition(w.ids.carousel, { durability: 5, broken: true, maintRequested: false, breakdowns: cr.breakdowns, maints: cr.maints, repairs: cr.repairs, upkeep: cr.upkeep });
  const mark2 = w.events.length;
  w.ops.simulate(30);
  assert.equal(w.events.slice(mark2).filter((e) => e.type === 'arrive' && e.placement.id === w.ids.carousel).length, 0);
  // 價格超過所有人的接受程度：沒有人加入（只剩摩天輪可搭）
  w.ops.setRidePrice(w.ids.ferris, 100);
  const mark3 = w.events.length;
  w.ops.simulate(30);
  assert.equal(w.events.slice(mark3).filter((e) => e.type === 'arrive' && e.placement.id === w.ids.ferris).length, 0);
  w.ops.simulateUntil('settlement', 4000);
  reconciles(w);
});

// ═══════════ C. 暈眩與休息 ═══════════

test('C：暈眩增加量公式；高耐受度增加較少；適配修正 +3／0／−3 的邊界', () => {
  assert.ok(Math.abs(nauseaGain(50, 20) - 50 * (0.15 + 0.6 * 0.8)) < 1e-9);
  assert.ok(Math.abs(nauseaGain(50, 90) - 50 * (0.15 + 0.6 * 0.1)) < 1e-9);
  assert.ok(nauseaGain(50, 20) > nauseaGain(50, 90) * 2);
  assert.equal(nauseaGain(0, 50), 0);
  assert.ok(nauseaGain(100, 0) <= 100);
  assert.equal(nauseaGain(NaN, 50), 0);
  assert.deepEqual([80, 79.9, 50, 49.9].map((f) => fitAdjustment(f)), [3, 0, 0, -3]);
  assert.equal(intensityFit(65, 70), 95);
  assert.deepEqual([0, 29.9, 30, 59.9, 60, 79.9, 80, 100].map((v) => nauseaLevel(v)), ['normal', 'normal', 'mild', 'mild', 'strong', 'strong', 'severe', 'severe']);
});

/**
 * 逐步檢查（固定步長）：暈眩只在完成搭乘（已付款）的那一步增加，增加量＝公式；
 * 其他步依狀態恢復：搭乘中 0、坐在長椅 0.6／秒、其他 0.15／秒；永遠在 0–100。
 */
function stepCheck(w: World, seconds: number, inject?: (g: Guest) => void) {
  const dt = w.guests.config.fixedStep;
  let rideEnds = 0;
  let benchSteps = 0;
  let idleSteps = 0;
  let ridingSteps = 0;
  const ended = new Map<number, string>();
  const off = w.guests.subscribe((e) => {
    if (e.type === 'ride-end') ended.set(e.guest.id, e.placement.def.id);
    if (e.type === 'admit' && inject) inject(e.guest);
  });
  for (let t = 0; t < seconds; t += dt) {
    const before = new Map<number, number>();
    for (const g of w.guests.all) before.set(g.id, g.nausea);
    ended.clear();
    w.ops.step(dt);
    for (const g of w.guests.all) {
      const b = before.get(g.id);
      if (b === undefined) continue;
      assert.ok(g.nausea >= 0 && g.nausea <= 100);
      const d = ended.get(g.id);
      if (d) {
        rideEnds++;
        const expected = Math.min(100, b + nauseaGain(ratingOf(d).nausea, g.traits.nauseaTolerance));
        // 完成搭乘後同一步回到道路決策：再扣除一步的一般恢復
        assert.ok(Math.abs(g.nausea - Math.max(0, expected - NAUSEA_RULES.recover * dt)) < 1e-9, `ride gain ${b} → ${g.nausea}`);
        continue;
      }
      const riding = g.state === 'boarding' || g.state === 'riding' || g.state === 'exiting-ride';
      const bench = g.state === 'service' && g.svcPhase === 'using' && w.guests.services.get(g.svcId!)?.spec.kind === 'bench';
      const rate = riding ? 0 : bench ? NAUSEA_RULES.benchRecover : NAUSEA_RULES.recover;
      if (b > 0) {
        if (riding) ridingSteps++;
        else if (bench) benchSteps++;
        else idleSteps++;
      }
      assert.ok(Math.abs(g.nausea - Math.max(0, b - rate * dt)) < 1e-9, `${g.state} ${b} → ${g.nausea}`);
    }
  }
  off();
  return { rideEnds, benchSteps, idleSteps, ridingSteps };
}

test('C：逐步驗證：只有完成搭乘才增加暈眩（每次搭乘一次）；排隊／取消／未付款不增加；搭乘中不恢復、長椅 0.6／秒取代一般 0.15／秒', () => {
  const w = world({ seed: 17, benches: 4 });
  assert.ok(w.ops.open());
  // 部分遊客入園即帶有暈眩（測試注入），涵蓋各狀態的恢復速度
  const s = stepCheck(w, 300, (g) => {
    if (g.id % 2 === 0) g.nausea = 20 + (g.id % 7) * 10;
  });
  assert.ok(s.rideEnds > 60, `ride ends ${s.rideEnds}`);
  assert.ok(s.benchSteps > 100, `bench steps ${s.benchSteps}`);
  assert.ok(s.ridingSteps > 100, `riding steps ${s.ridingSteps}`);
  assert.ok(s.idleSteps > 1000);
  // 離開隊伍（取消、逾時）不增加：leave-ride 事件的遊客暈眩沒有跳升已由逐步檢查涵蓋
  w.ops.simulateUntil('settlement', 4000);
  reconciles(w);
});

test('C：高耐受度與低耐受度的遊客搭同一設施的反應不同（實際模擬）', () => {
  const w = world({ seed: 19 });
  const gains: { tol: number; gain: number }[] = [];
  const before = new Map<number, number>();
  w.guests.subscribe((e) => {
    if (e.type === 'arrive' && e.placement.def.id === 'pirate-ship') before.set(e.guest.id, e.guest.nausea);
    if (e.type === 'ride-end' && e.placement.def.id === 'pirate-ship') {
      const b = before.get(e.guest.id);
      if (b !== undefined) gains.push({ tol: e.guest.traits.nauseaTolerance, gain: e.guest.nausea - b });
    }
  });
  fullDay(w);
  const lo = gains.filter((x) => x.tol < 60);
  const hi = gains.filter((x) => x.tol >= 75);
  assert.ok(lo.length > 5 && hi.length > 5, `${lo.length}/${hi.length}`);
  const avg = (l: typeof gains) => l.reduce((s, x) => s + x.gain, 0) / l.length;
  assert.ok(avg(lo) > avg(hi) + 3, `low tol ${avg(lo)} > high tol ${avg(hi)}`);
});

test('C：輕微不適降低高暈眩設施意願、明顯不適避開暈眩度 > 30 的設施、嚴重不適不選新設施', () => {
  const g0 = { traits: traitsOf('thrill'), nausea: 0 };
  const g40 = { traits: traitsOf('thrill'), nausea: 40 };
  const p0 = scoreRide(g0, input('pirate-ship'));
  const p40 = scoreRide(g40, input('pirate-ship'));
  assert.ok(p40.weight < p0.weight * NAUSEA_RULES.mildFactor, '輕微不適：海盜船（暈眩度 50）權重 × 0.5 且暈眩適配下降');
  const c0 = scoreRide(g0, input('carousel'));
  const c40 = scoreRide(g40, input('carousel'));
  assert.ok(c40.weight > c0.weight * NAUSEA_RULES.mildFactor, '旋轉木馬（暈眩度 10）不套用 × 0.5');
  // 實際模擬：入園時注入暈眩
  const w = world({ seed: 29 });
  const bad: string[] = [];
  onAdmit(w, (g) => {
    if (g.id % 3 === 0) g.nausea = 70;
    else if (g.id % 3 === 1) g.nausea = 90;
  });
  w.guests.subscribe((e) => {
    if (e.type !== 'arrive' || !w.guests.rides.isRide(e.placement)) return;
    const rn = ratingOf(e.placement.def.id).nausea;
    // 抵達時的暈眩值 ≤ 決策時（只會下降）：抵達時仍 ≥ 門檻表示決策時一定也 ≥ 門檻
    if (e.guest.nausea >= NAUSEA_RULES.severeAt) bad.push(`severe joined ${e.placement.def.id}`);
    if (e.guest.nausea >= NAUSEA_RULES.strongAt && rn > NAUSEA_RULES.strongMaxRideNausea) bad.push(`strong joined ${e.placement.def.id}`);
  });
  fullDay(w);
  assert.deepEqual(bad, []);
  // 沒有長椅：嚴重不適的遊客無法合理恢復 → 提早離園（原因：暈眩）
  const early = w.events.filter((e): e is Extract<GuestEvent, { type: 'early-leave' }> => e.type === 'early-leave');
  assert.ok(early.some((e) => e.reason === 'nausea'));
  const r = w.ops.lastReport!;
  assert.equal(r.profiles!.nauseaLeave, early.filter((e) => e.reason === 'nausea').length);
  assert.ok(r.profiles!.nauseaLeave <= r.earlyLeaves);
  assert.ok(r.complaints.some((c) => c.reason === 'nausea'), '頭暈不適列入不滿原因');
  reconciles(w);
});

test('C：（注入）前往遊樂設施途中變成嚴重／明顯不適 → 抵達時不加入排隊，改為重新決策（休息）', () => {
  for (const [n, label] of [
    [88, 'severe'],
    [66, 'strong'],
  ] as const) {
    const w = world({ seed: 11, benches: 4 });
    assert.ok(w.ops.open());
    w.ops.simulate(150);
    // 前往暈眩度 > 30 的海盜船途中的遊客
    let g: Guest | undefined;
    for (let i = 0; i < 400 && !g; i++) {
      g = [...w.guests.all].find((x) => x.state === 'walking' && x.targetId === w.ids.pirate);
      if (!g) w.ops.simulate(0.5);
    }
    assert.ok(g, `walker to pirate (${label})`);
    const target = g!.targetId;
    g!.nausea = n;
    const joined: GuestEvent[] = [];
    const off = w.guests.subscribe((e) => {
      if (e.type === 'arrive' && e.guest === g && e.placement.id === target) joined.push(e);
    });
    w.ops.simulate(40);
    off();
    assert.equal(joined.length, 0, `${label}: did not join the pirate ship queue`);
    assert.ok(g!.state !== 'riding' || g!.rideId !== target);
  }
});

test('C：高暈眩但體力充足的遊客仍會主動找長椅休息；坐到暈眩值下降後離開並出現「舒服多了」；長椅恢復速度 0.6／秒', () => {
  const w = world({ seed: 37, benches: 4 });
  const injected = new Set<number>();
  onAdmit(w, (g) => {
    if (g.id % 4 === 0) {
      g.nausea = 72;
      g.needs.energy = 100;
      injected.add(g.id);
    }
  });
  const rests = new Map<number, number>();
  const benchDone: { id: number; from: number; to: number; energy: number }[] = [];
  w.guests.subscribe((e) => {
    if (e.type === 'nausea-rest') rests.set(e.guest.id, e.guest.needs.energy);
    if (e.type === 'service' && e.kind === 'bench' && injected.has(e.guest.id)) benchDone.push({ id: e.guest.id, from: 0, to: e.guest.nausea, energy: e.guest.needs.energy });
  });
  fullDay(w);
  const restedInjected = [...rests.keys()].filter((id) => injected.has(id));
  assert.ok(restedInjected.length >= injected.size * 0.6, `${restedInjected.length}/${injected.size} injected guests went to rest`);
  assert.ok([...rests.values()].some((en) => en > 60), '體力仍高也會因暈眩去休息');
  assert.ok(benchDone.length > 3);
  // 休息後下降到 restTarget 附近（坐下時 ≥ 60：至少坐 (60−20)/0.6 秒，最多 restMax）
  assert.ok(benchDone.every((b) => b.to <= 72 - NAUSEA_RULES.benchRecover * 5 + 1e-6));
  const relieved = w.events.filter((e) => e.type === 'service' && e.kind === 'bench' && e.guest.thoughts.some((t) => t.text === PROFILE_THOUGHTS.relieved));
  assert.ok(relieved.length > 0);
  const r = w.ops.lastReport!;
  assert.equal(r.profiles!.nauseaRest, rests.size, '因暈眩去休息：每人只計一次');
  assert.equal(w.guests.stats.nauseaRest, rests.size);
  reconciles(w);
});

test('C：嚴重不適但長椅全滿 → 原地休息再找（最多 3 次）→ 仍沒有座位就提早離園；不會無限等待', () => {
  const w = world({ seed: 41, benches: 1 });
  const sick = new Set<number>();
  onAdmit(w, (g) => {
    if (g.id <= 12) {
      g.nausea = 95;
      sick.add(g.id);
    }
  });
  assert.ok(w.ops.open());
  w.ops.simulate(150);
  for (const id of sick) {
    const g = w.guests.get(id);
    if (g) assert.ok(g.restMisses <= NAUSEA_RULES.restTries, `misses ${g.restMisses}`);
  }
  const early = w.events.filter((e): e is Extract<GuestEvent, { type: 'early-leave' }> => e.type === 'early-leave' && sick.has(e.guest.id));
  const used = new Set(w.events.filter((e) => e.type === 'service' && e.kind === 'bench' && sick.has(e.guest.id)).map((e) => (e as { guest: Guest }).guest.id));
  // 每位嚴重不適的遊客不是用到長椅，就是因暈眩提早離園（或已恢復到嚴重以下）
  assert.ok(early.some((e) => e.reason === 'nausea'), 'some leave early for nausea');
  assert.ok(used.size >= 1);
  w.ops.simulateUntil('settlement', 4000);
  assert.equal(w.ops.phase, 'settlement');
  reconciles(w);
});

test('C：前往長椅途中長椅被移除或道路斷開 → 重新決策（不卡住）；閉園時休息中的遊客離園，已付款搭乘照常完成，結算不卡住', () => {
  const w = world({ seed: 43, benches: 2 });
  onAdmit(w, (g) => {
    g.nausea = 75;
  });
  assert.ok(w.ops.open());
  let walker: Guest | undefined;
  for (let i = 0; i < 600 && !walker; i++) {
    w.ops.simulate(0.1);
    walker = [...w.guests.all].find((g) => g.state === 'walking' && g.targetId === w.ids.bench2);
  }
  assert.ok(walker, 'someone walks to bench 2');
  // 移除長椅（無人使用中才可移除）
  const removed = w.buildings.remove(w.ids.bench2);
  assert.ok(removed.ok, removed.ok ? '' : removed.reason);
  w.ops.simulate(2);
  assert.notEqual(walker!.targetId, w.ids.bench2, 're-decided');
  // 斷開長椅 1 的道路：(9,18)–(14,18) 拆除後長椅 1 與摩天輪失去連通
  let walker1: Guest | undefined;
  for (let i = 0; i < 600 && !walker1; i++) {
    w.ops.simulate(0.1);
    walker1 = [...w.guests.all].find((g) => g.state === 'walking' && g.targetId === w.ids.bench1);
  }
  if (walker1) {
    for (let x = 9; x <= 13; x++) {
      const occ = w.buildings.occupantAt(x, 18);
      if (occ?.def.isPath) assert.ok(w.buildings.remove(occ.id).ok);
    }
    w.ops.simulate(3);
    assert.notEqual(walker1.state === 'walking' ? walker1.targetId : null, w.ids.bench1, 're-decided after disconnect');
  }
  // 閉園：坐在長椅上的遊客離園；已付款乘客完成本輪
  w.ops.debugSetMinute(ECONOMY.closeMinute - 1);
  const paid = w.events.filter((e) => e.type === 'fare').length;
  w.ops.simulateUntil('settlement', 4000);
  assert.equal(w.ops.phase, 'settlement');
  assert.equal(w.ops.lastReport!.evacuated, 0, '沒有遊客卡在長椅導致強制清除');
  assert.ok(w.events.filter((e) => e.type === 'fare').length >= paid);
  reconciles(w);
});

test('C：暫停（速度 0）與背景分頁（不推進）期間暈眩不變；1×／4× 倍速與固定步長的結果一致', () => {
  const make = () => {
    const w = world({ seed: 47, benches: 2 });
    onAdmit(w, (g) => {
      g.nausea = 50 + (g.id % 5) * 8;
    });
    assert.ok(w.ops.open());
    return w;
  };
  const a = make();
  const b = make();
  const frame = 1 / 60;
  assert.ok(a.ops.setSpeed(1));
  for (let i = 0; i < 1200; i++) a.ops.advance(frame); // 20 模擬秒
  assert.ok(b.ops.setSpeed(4));
  for (let i = 0; i < 300; i++) b.ops.advance(frame); // 20 模擬秒
  const snap = (w: World) => [...w.guests.all].map((g) => [g.id, g.state, g.nausea.toFixed(9), g.satisfaction.toFixed(9), g.x.toFixed(6), g.z.toFixed(6)]);
  assert.ok(Math.abs(a.guests.time - b.guests.time) < 1e-6);
  assert.deepEqual(snap(a), snap(b));
  // 暫停
  const before = snap(a);
  assert.ok(a.ops.setSpeed(0));
  for (let i = 0; i < 600; i++) a.ops.advance(frame);
  assert.deepEqual(snap(a), before);
  // 背景分頁：Game 不呼叫 advance（等同不推進）；回到前景每影格最多計入 maxFrameSeconds，不追趕
  assert.ok(a.ops.setSpeed(1));
  const t0 = a.guests.time;
  a.ops.advance(30);
  assert.ok(a.guests.time - t0 <= ECONOMY.maxFrameSeconds + 1e-6);
});

// ═══════════ D. 滿意度、報表及存檔 ═══════════

test('D：暈眩扣分有冷卻：明顯不適 −3、嚴重不適 −5，共用同一原因冷卻（45 秒），兩段不疊加；想法不另外扣分', () => {
  const w = world({ seed: 53, rides: ['carousel'], benches: 4 });
  let target: Guest | undefined;
  onAdmit(w, (g) => {
    if (!target) target = g;
  });
  assert.ok(w.ops.open());
  while (!target) w.ops.simulate(0.5);
  const g = target;
  const lost0 = g.mood.lost.nausea ?? 0;
  // 保持嚴重不適 100 秒：扣分時間點 0、45、90 秒 → 3 次 × 5
  for (let t = 0; t < 100; t += 0.5) {
    g.nausea = 90;
    w.ops.simulate(0.5);
    if (!w.guests.get(g.id)) break;
  }
  const severe = (g.mood.lost.nausea ?? 0) - lost0;
  assert.ok(severe <= 15 + 1e-9 && severe >= 10 - 1e-9, `severe lost ${severe}`);
  // 改為明顯不適：仍在冷卻內不扣；冷卻結束才 −3（不會同時 −3 與 −5）
  const g2 = [...w.guests.all].find((x) => x.id !== g.id && (x.mood.lost.nausea ?? 0) === 0);
  if (g2) {
    for (let t = 0; t < 50; t += 0.5) {
      g2.nausea = 65;
      w.ops.simulate(0.5);
      if (!w.guests.get(g2.id)) break;
    }
    const l = g2.mood.lost.nausea ?? 0;
    assert.ok(l === 3 || l === 6, `strong lost ${l}`);
  }
  // 「太刺激了」等想法只是想法：不在扣分原因中
  assert.ok(!('tooIntense' in g.mood.lost));
});

test('D：個人偏好影響搭乘後滿意度（休閒型搭摩天輪 +11、刺激型搭旋轉木馬 +5）；舒適升級與基礎加分各只計算一次', () => {
  const w = world({ seed: 59, level: 3 });
  assert.ok(w.ops.upgradeRide(w.ids.carousel, 'comfort', 1).ok);
  const last = new Map<number, number>();
  const deltas: { profile: ProfileKey; defId: string; d: number; prev: number }[] = [];
  w.guests.subscribe((e) => {
    if (e.type === 'ride-end') deltas.push({ profile: e.guest.traits.profile, defId: e.placement.def.id, d: e.guest.satisfaction - last.get(e.guest.id)!, prev: last.get(e.guest.id)! });
  });
  assert.ok(w.ops.open());
  const dt = w.guests.config.fixedStep;
  for (let t = 0; t < 200; t += dt) {
    for (const g of w.guests.all) last.set(g.id, g.satisfaction);
    w.ops.step(dt);
  }
  const check = (p: ProfileKey, d: string, expect: number) => {
    const xs = deltas.filter((x) => x.profile === p && x.defId === d && x.prev + expect <= 100);
    assert.ok(xs.length > 0, `${p} ${d}`);
    for (const x of xs) assert.ok(Math.abs(x.d - expect) < 1e-9, `${p} ${d}: ${x.d} ≠ ${expect}`);
  };
  check('casual', 'ferris-wheel', 8 + 3); // 適配 95
  check('thrill', 'carousel', 8 + 2 - 3); // 舒適第 1 階 +2、適配 45
  check('balanced', 'pirate-ship', 8 + 0); // 適配 75
  check('thrill', 'pirate-ship', 8 + 3); // 適配 95
});

test('D：每日遊客類型統計與入園／搭乘／拒絕／提早離園一致；評價＝正常離園遊客最終滿意度平均；聲望每日只更新一次', () => {
  const w = world({ seed: 61, benches: 2 });
  const finals: number[] = [];
  w.guests.subscribe((e) => {
    if (e.type === 'despawn' && e.reason === 'left') finals.push(e.guest.satisfaction);
  });
  const reports: DayReport[] = [];
  for (let d = 0; d < 2; d++) {
    finals.length = 0;
    const r = fullDay(w);
    reports.push(r);
    const p = r.profiles!;
    assert.equal(PROFILE_KEYS.reduce((s, k) => s + p.admitted[k], 0), r.admissions);
    assert.equal(PROFILE_KEYS.reduce((s, k) => s + p.rides[k], 0), r.ridesCompleted);
    assert.equal(p.rejectedIntensity, r.rejectReasons.intensity);
    assert.ok(p.nauseaLeave <= r.earlyLeaves);
    assert.ok(p.peakNauseaAvg !== null && p.peakNauseaAvg >= 0 && p.peakNauseaAvg <= 100);
    assert.ok(Math.abs(r.rating.score! - finals.reduce((a, b) => a + b, 0) / finals.length) < 1e-9);
    assert.equal(r.rating.samples, finals.length);
    // 結算畫面：今日統計＝剛結算的報表
    assert.deepEqual(w.ops.profilesToday, p);
    w.ops.nextDay();
    // 新的一天歸零
    assert.equal(PROFILE_KEYS.reduce((s, k) => s + w.ops.profilesToday.admitted[k], 0), 0);
  }
  assert.equal(w.ops.reputation.history.length, 2, '聲望每個營業日只結算一次');
  assert.deepEqual(
    w.ops.reputation.history.map((h) => h.day),
    [1, 2],
  );
  reconciles(w);
});

test('D：存檔 v7：新存檔重新載入後報表（含遊客類型統計）、資金、設施完全保留；不保存個別遊客；統計不一致的存檔被拒絕', () => {
  // M09-C 起最新存檔格式為 v8（v7 的遊客類型統計檢查不變）
  assert.equal(SAVE_VERSION, 10); // M11 起為 v10（園區模擬容量；M10 為 v9）
  const w = world({ seed: 67, benches: 2 });
  fullDay(w);
  w.ops.nextDay();
  fullDay(w);
  const park = capturePark(w as never);
  const raw = JSON.stringify(file(park));
  assert.ok(!/"traits"|"peakNausea"|"choiceReason"/.test(raw), '不保存個別遊客的個性與暈眩');
  const w2 = world({ seed: 67, benches: 2 });
  applyPark(w2 as never, parseSave(raw, w2.env).park);
  assert.deepEqual(capturePark(w2 as never), park);
  assert.deepEqual(w2.ops.history.map((r) => r.profiles), w.ops.history.map((r) => r.profiles));
  assert.equal(w2.state.money, w.state.money);
  // 讀檔後繼續營運：統計照常
  w2.ops.nextDay();
  const r3 = fullDay(w2);
  assert.ok(r3.profiles && r3.admissions > 0);
  // 竄改統計：入園人數不一致 → 拒絕
  const bad = JSON.parse(raw) as SaveFile;
  const rep = bad.park.ops.reports[0] as { profiles: { admitted: { casual: number } } };
  rep.profiles.admitted.casual += 1;
  assert.throws(() => parseSave(JSON.stringify(bad), w.env), /與入園人數不一致/);
});

const FIXTURES = ['save-v0.1.0-day3.json', 'save-v0.1.0-browser-day1.json', 'save-m07a-day3.json', 'save-v0.2.0-day4.json', 'save-m08a-day4.json', 'save-m08b-day4.json', 'save-v0.3.0-day4.json'];

test('D：七個舊版本真實存檔遷移到 v7：舊報表的遊客類型統計為 null（無資料）、拒絕原因「刺激度不合」為 0；其餘資料與遷移到 v6 完全相同', () => {
  for (const name of FIXTURES) {
    const text = readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8');
    const v6 = migrate(JSON.parse(text), undefined, 6) as { park: { ops: { reports: Record<string, unknown>[] } } };
    // 只遷移到 v7 檢查本步驟（M09-C 起最新版本為 v8，v7→v8 由 groups.test.ts 檢查）
    const v7 = migrate(JSON.parse(text), undefined, 7) as typeof v6;
    assert.equal((v7 as unknown as { version: number }).version, 7, name);
    const strip = (r: Record<string, unknown>) => {
      const { profiles: _p, rejectReasons, ...rest } = r as { profiles?: unknown; rejectReasons: Record<string, number> };
      const { intensity: _i, ...reasons } = rejectReasons;
      return { ...rest, rejectReasons: reasons };
    };
    for (const r of v7.park.ops.reports) {
      assert.equal(r.profiles, null, `${name} profiles null`);
      assert.equal((r.rejectReasons as Record<string, number>).intensity, 0, `${name} intensity 0`);
    }
    assert.deepEqual(v7.park.ops.reports.map(strip), v6.park.ops.reports.map(strip), name);
    const { ops: o7, ...rest7 } = v7.park as unknown as Record<string, unknown>;
    const { ops: o6, ...rest6 } = v6.park as unknown as Record<string, unknown>;
    assert.deepEqual(rest7, rest6, `${name} other data unchanged`);
    const { reports: _r7, ...ops7 } = o7 as Record<string, unknown>;
    const { reports: _r6, ...ops6 } = o6 as Record<string, unknown>;
    assert.deepEqual(ops7, ops6, `${name} ops unchanged`);
    // 完整驗證通過
    const w = world({ rides: [], shops: false });
    assert.doesNotThrow(() => parseSave(text, w.env), name);
  }
});

test('D：v0.3.0 真實存檔：資金、土地、升級／外觀、票價、耐久度、員工、聲望與等級、財務完整保留；讀檔後營運產生遊客類型統計並可再存讀', () => {
  const text = readFileSync(new URL('../fixtures/save-v0.3.0-day4.json', import.meta.url), 'utf8');
  const old = JSON.parse(text) as { version: number; gameVersion: string; park: ParkSave & Record<string, unknown> };
  assert.equal(old.version, 6);
  assert.equal(old.gameVersion, '0.3.0');
  const w = world({ rides: [], shops: false });
  const park = parseSave(text, w.env).park;
  applyPark(w as never, park);
  assert.equal(w.state.money, old.park.money);
  assert.deepEqual(w.land.ownedIds(), old.park.land.owned);
  assert.deepEqual(
    [...w.guests.rides.all].map((r) => [r.id, r.upgrades, r.skin, r.price, r.durability, r.maintRequested]),
    old.park.rides.map((r) => [r.id, r.upgrades, r.skin, r.price, r.durability, r.maintRequested]),
  );
  assert.equal([...w.guests.staff.all].length, old.park.staff.members.length);
  assert.equal(w.ops.reputation.value, old.park.ops.reputation.value);
  assert.equal(w.ops.reputation.maxLevel, old.park.ops.reputation.maxLevel);
  assert.equal(w.ops.day, old.park.ops.day);
  assert.equal(w.finance.totalOf('land'), 8000);
  assert.ok(w.ops.history.every((r) => r.profiles === null), '舊報表：無資料');
  // 讀檔後營運一天
  const r = fullDay(w);
  assert.ok(r.profiles !== null && r.admissions > 0);
  assert.equal(PROFILE_KEYS.reduce((s, k) => s + r.profiles!.admitted[k], 0), r.admissions);
  // 新舊報表混合的存檔可再存讀
  const raw = JSON.stringify(file(capturePark(w as never)));
  const w2 = world({ rides: [], shops: false });
  applyPark(w2 as never, parseSave(raw, w2.env).park);
  assert.deepEqual(
    w2.ops.history.map((x) => x.profiles === null),
    w.ops.history.map((x) => x.profiles === null),
  );
  assert.equal(w2.state.money, w.state.money);
});
