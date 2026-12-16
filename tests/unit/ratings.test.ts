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
import { Finance } from '../../src/economy/Finance.ts';
import { GameClock, ParkOps, type DayReport } from '../../src/economy/ParkOps.ts';
import { RIDE_SPECS, type RideSpec } from '../../src/rides/rideConfig.ts';
import { effectiveSpec } from '../../src/rides/rideUpgrades.ts';
import {
  clampRating,
  isValidRatings,
  RATING_BANDS,
  RATING_KEYS,
  RATING_META,
  ratingBand,
  RIDE_EXPERIENCE_NOTES,
  rideExperience,
  rideRatings,
  type RatingBand,
  type RideRatings,
} from '../../src/rides/rideRatings.ts';
import { applyPark, capturePark } from '../../src/save/parkSave.ts';
import { parseSave, SAVE_FORMAT, SAVE_VERSION, type ParkSave, type SaveFile } from '../../src/save/saveFormat.ts';

/**
 * M09-A：遊樂設施體驗評分（樂趣度／刺激度／暈眩度）。
 * 測試園區與 upgrades.test 相同：道路 (15,29)→(15,18)、(8,18)→(24,18)、(15,22)→(22,22)；
 * 旋轉木馬 (16,14)、摩天輪 (8,15)、海盜船 (20,15)；員工休息室 (22,20)。
 */
type XZ = { x: number; z: number };

const EXPECT: Record<string, RideRatings> = {
  carousel: { excitement: 45, intensity: 15, nausea: 10 },
  'ferris-wheel': { excitement: 55, intensity: 20, nausea: 8 },
  'pirate-ship': { excitement: 70, intensity: 65, nausea: 50 },
  // M10 新增設施（規格表設計值）
  'coffee-cups': { excitement: 50, intensity: 25, nausea: 35 },
  'bumper-cars': { excitement: 65, intensity: 35, nausea: 20 },
  'swing-chairs': { excitement: 65, intensity: 45, nausea: 35 },
  'observation-tower': { excitement: 60, intensity: 20, nausea: 10 },
  'drop-tower': { excitement: 80, intensity: 85, nausea: 55 },
  'magic-carpet': { excitement: 72, intensity: 60, nausea: 40 },
  'extreme-flipper': { excitement: 85, intensity: 90, nausea: 80 },
  octopus: { excitement: 70, intensity: 50, nausea: 65 },
  // M10 雲霄飛車（設計值；通過測試後依實測統計修正，見 coaster.test.ts）
  'family-coaster': { excitement: 70, intensity: 35, nausea: 20 },
  'wooden-coaster': { excitement: 85, intensity: 65, nausea: 45 },
  'steel-coaster': { excitement: 92, intensity: 85, nausea: 65 },
  'launch-coaster': { excitement: 95, intensity: 95, nausea: 75 },
};

function world(seed = 11) {
  const layout = createInitialPark();
  const state = new GameState();
  const clock = new GameClock();
  const finance = new Finance(state, clock);
  const buildings = new ParkBuildings(layout.map, layout.entrance, finance);
  const network = new RoadNetwork(layout.map, layout.entrance, buildings);
  const guests = new GuestManager(buildings, network, layout.entrance, DEFAULT_GUEST_CONFIG, seed);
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
  const ids = {
    carousel: put('carousel', 16, 14).id,
    ferris: put('ferris-wheel', 8, 15).id,
    pirate: put('pirate-ship', 20, 15).id,
    room: put('staff-room', 22, 20, 0).id,
  };
  assert.ok(guests.staff.hire('mechanic').ok);
  const env = { map: layout.map, entrance: layout.entrance };
  return { layout, env, state, clock, finance, buildings, network, guests, ops, ids, put, land: layout.land };
}
type World = ReturnType<typeof world>;

const rideOf = (w: World, id: number) => w.guests.rides.get(id)!;
const ratingsOf = (w: World, id: number) => w.guests.rides.ratings(rideOf(w, id));
const file = (park: ParkSave): SaveFile => ({ format: SAVE_FORMAT, version: SAVE_VERSION, gameVersion: '0.3.0', savedAt: '2026-12-12T00:00:00.000Z', revision: 1, saveId: 'test', park });
const save = (w: World) => capturePark(w as never);

function fullDay(w: World): DayReport {
  assert.ok(w.ops.open());
  w.ops.simulateUntil('settlement', 4000);
  assert.equal(w.ops.phase, 'settlement');
  return w.ops.lastReport!;
}

test('設定資料：三座預製設施的樂趣度／刺激度／暈眩度與說明，均在 0–100', () => {
  assert.deepEqual(Object.keys(RIDE_SPECS).sort(), Object.keys(EXPECT).sort());
  for (const [id, want] of Object.entries(EXPECT)) {
    assert.deepEqual(RIDE_SPECS[id].ratings, want, id);
    assert.deepEqual(rideRatings(id), want, id);
    assert.ok(isValidRatings(RIDE_SPECS[id].ratings), id);
    for (const k of RATING_KEYS) assert.ok(RIDE_SPECS[id].ratings[k] >= 0 && RIDE_SPECS[id].ratings[k] <= 100);
    assert.ok(RIDE_EXPERIENCE_NOTES[id], `${id} 缺少體驗說明`);
  }
  assert.equal(RIDE_EXPERIENCE_NOTES.carousel, '低刺激、適合輕鬆搭乘');
  assert.equal(RIDE_EXPERIENCE_NOTES['ferris-wheel'], '低刺激、觀景及休閒');
  assert.equal(RIDE_EXPERIENCE_NOTES['pirate-ship'], '高刺激、較高暈眩感');
  assert.deepEqual(RATING_KEYS.map((k) => RATING_META[k].label), ['樂趣度', '刺激度', '暈眩度']);
  // 非遊樂設施沒有評分
  for (const id of ['burger-shop', 'stone-path', 'bench', 'unknown']) assert.equal(rideRatings(id), null, id);
});

test('程度分級：0–19 極低、20–39 低、40–59 中等、60–79 高、80–100 極高（含邊界與超出範圍）', () => {
  const cases: [number, string][] = [
    [0, '極低'],
    [19, '極低'],
    [19.9, '極低'],
    [20, '低'],
    [39, '低'],
    [40, '中等'],
    [59, '中等'],
    [60, '高'],
    [79, '高'],
    [79.9, '高'],
    [80, '極高'],
    [100, '極高'],
    [-5, '極低'],
    [130, '極高'],
    [Number.NaN, '極低'],
  ];
  for (const [v, label] of cases) assert.equal(ratingBand(v).label, label, String(v));
  assert.deepEqual(RATING_BANDS.map((b) => b.min), [0, 20, 40, 60, 80]);
  assert.deepEqual(RATING_BANDS.map((b) => b.key), ['very-low', 'low', 'medium', 'high', 'very-high']);
  // 分級可調整：傳入自訂分級
  const three: RatingBand[] = [
    { min: 0, key: 'low', label: '低' },
    { min: 50, key: 'medium', label: '中' },
    { min: 90, key: 'high', label: '高' },
  ];
  assert.deepEqual([10, 50, 89, 90].map((v) => ratingBand(v, three).label), ['低', '中', '中', '高']);
  // 限制與合法性
  assert.deepEqual([-1, 0, 33.333, 100, 101, Infinity, Number.NaN].map(clampRating), [0, 0, 33.3, 100, 100, 0, 0]);
  assert.equal(isValidRatings({ excitement: 10, intensity: 20, nausea: 101 }), false);
  assert.equal(isValidRatings({ excitement: 10, intensity: Number.NaN, nausea: 1 }), false);
  assert.equal(isValidRatings({ excitement: 10, intensity: 20 }), false);
  assert.equal(isValidRatings(null), false);
});

test('共用評分介面：預製設施用設定值；自訂設施的實測值優先並限制範圍；介面資料不含平均或品質分數', () => {
  assert.deepEqual(rideRatings({ defId: 'pirate-ship' }), EXPECT['pirate-ship']);
  assert.deepEqual(rideRatings({ defId: 'pirate-ship', measured: null }), EXPECT['pirate-ship']);
  // 未來自訂軌道設施：由軌道統計算出 measured（此處以固定值代表），不需要 RIDE_SPECS
  assert.deepEqual(rideRatings({ defId: 'custom-coaster', measured: { excitement: 82.46, intensity: 140, nausea: -3 } }), { excitement: 82.5, intensity: 100, nausea: 0 });
  assert.equal(rideRatings({ defId: 'custom-coaster' }), null);
  const exp = rideExperience('pirate-ship')!;
  assert.deepEqual(Object.keys(exp).sort(), ['lines', 'note', 'ratings']);
  assert.deepEqual(
    exp.lines.map((l) => [l.key, l.label, l.value, l.band.label]),
    [
      ['excitement', '樂趣度', 70, '高'],
      ['intensity', '刺激度', 65, '高'],
      ['nausea', '暈眩度', 50, '中等'],
    ],
  );
  assert.equal(exp.note, '高刺激、較高暈眩感');
  assert.deepEqual(rideExperience('carousel')!.lines.map((l) => l.band.label), ['中等', '極低', '極低']);
  assert.deepEqual(rideExperience('ferris-wheel')!.lines.map((l) => l.band.label), ['中等', '低', '極低']);
  assert.equal(rideExperience('burger-shop'), null);
  // 回傳的是複本：修改不影響設定資料
  const r = rideRatings('carousel') as { excitement: number };
  r.excitement = 99;
  assert.equal(RIDE_SPECS.carousel.ratings.excitement, 45);
});

test('已建設施：評分依類型；新建、移動、升級（三條路線）與外觀更換後不變，升級效果照常', () => {
  const w = world();
  assert.deepEqual(ratingsOf(w, w.ids.carousel), EXPECT.carousel);
  assert.deepEqual(ratingsOf(w, w.ids.ferris), EXPECT['ferris-wheel']);
  assert.deepEqual(ratingsOf(w, w.ids.pirate), EXPECT['pirate-ship']);
  // 新建第二座
  const extra = w.put('carousel', 2, 4, 1);
  assert.deepEqual(ratingsOf(w, extra.id), EXPECT.carousel);
  // 移動
  assert.ok(w.buildings.move(w.ids.carousel, 2, 10, 2).ok);
  assert.deepEqual(ratingsOf(w, w.ids.carousel), EXPECT.carousel);
  // 升級與外觀
  const ship = rideOf(w, w.ids.pirate);
  assert.ok(w.guests.rides.setUpgrades(w.ids.pirate, { speed: 2, structure: 2, comfort: 2 }));
  assert.ok(w.guests.rides.setSkins(w.ids.pirate, 'steam', ['classic', 'seaside', 'steam']));
  assert.deepEqual(ratingsOf(w, w.ids.pirate), EXPECT['pirate-ship']);
  assert.ok(ship.spec.duration < ship.base.duration && ship.spec.wear < ship.base.wear, '升級仍影響運轉時間與磨損');
  assert.deepEqual(ship.spec.ratings, EXPECT['pirate-ship'], 'effectiveSpec 保留原始評分');
  // effectiveSpec 對所有升級組合都不改變評分
  for (const id of Object.keys(RIDE_SPECS)) {
    for (const t of [0, 1, 2]) assert.deepEqual(effectiveSpec(RIDE_SPECS[id], { speed: t, structure: t, comfort: t }).ratings, RIDE_SPECS[id].ratings);
  }
  // 營運一天後（耐久下降、可能故障／維修）仍不變
  fullDay(w);
  for (const [id, want] of [
    [w.ids.carousel, EXPECT.carousel],
    [w.ids.ferris, EXPECT['ferris-wheel']],
    [w.ids.pirate, EXPECT['pirate-ship']],
  ] as const)
    assert.deepEqual(ratingsOf(w, id), want);
});

test('M09-B：評分只透過遊客偏好影響營運（刺激度超過上限拒絕入園、不收門票），不直接產生資金；還原後同一種子完全相同', () => {
  const run = () => {
    const w = world(7);
    const r1 = fullDay(w);
    w.ops.nextDay();
    const r2 = fullDay(w);
    const rides = [...w.guests.rides.all].map((r) => [r.id, r.served, r.revenue, r.runs, r.cost, r.durability, r.repairs, r.maints]);
    // 資金只來自門票與票價（評分不直接產生收入）：設施收入＝各設施累計收入
    for (const r of [r1, r2]) assert.equal(r.rideRevenue, r.rides.reduce((s, x) => s + x.revenue, 0));
    for (const r of [r1, r2]) assert.equal(r.ticketRevenue, r.admissions * w.ops.ticketPrice);
    return { r1, r2, rides, json: JSON.stringify({ r1, r2, rides, money: w.state.money, finance: w.finance.lifetime }) };
  };
  const baseline = run();
  assert.ok(baseline.rides.every((r) => (r[1] as number) > 0), '三座設施都有搭乘');
  assert.equal(baseline.r1.rejectReasons.intensity, 0, '設計值下所有類型都有可接受的設施');
  const saved = Object.fromEntries(Object.entries(RIDE_SPECS).map(([id, s]) => [id, s.ratings]));
  try {
    // 全部設施刺激度 100：只有刺激型（上限 100）能入園；其他類型以「刺激度不合」拒絕，不收門票
    for (const s of Object.values(RIDE_SPECS)) (s as { ratings: RideRatings } & RideSpec).ratings = { excitement: 100, intensity: 100, nausea: 100 };
    const hot = run();
    assert.ok(hot.r1.rejectReasons.intensity > 0);
    assert.equal(hot.r1.profiles!.admitted.casual + hot.r1.profiles!.admitted.balanced, 0);
    assert.equal(hot.r1.profiles!.admitted.thrill, hot.r1.admissions);
    assert.equal(hot.r1.ticketRevenue, hot.r1.admissions * 10, '拒絕入園不產生門票收入');
    // 暈眩度 100：自然遊玩中出現明顯不適
    assert.ok(hot.r1.profiles!.highNausea > 0);
  } finally {
    for (const [id, r] of Object.entries(saved)) (RIDE_SPECS[id] as { ratings: RideRatings }).ratings = r;
  }
  assert.deepEqual(RIDE_SPECS['pirate-ship'].ratings, EXPECT['pirate-ship']);
  assert.equal(run().json, baseline.json, '還原評分後結果與原本完全相同（可重現）');
});

test('存檔：M09-B 起為 v7（新增每日遊客類型統計），仍不保存評分；讀檔與 M08-B 真實存檔遷移後評分正確，升級／外觀／土地／聲望保留', () => {
  assert.equal(SAVE_VERSION, 10); // M11 起為 v10（園區模擬容量；M10 為 v9）
  const w = world();
  assert.ok(w.guests.rides.setUpgrades(w.ids.pirate, { speed: 1, structure: 0, comfort: 1 }));
  fullDay(w);
  const raw = JSON.stringify(file(save(w)));
  assert.ok(!/"excitement"|"ratings"/.test(raw), '存檔不含評分欄位');
  const parsed = JSON.parse(raw) as { park: { rides: Record<string, unknown>[]; placements: Record<string, unknown>[] } };
  for (const r of [...parsed.park.rides, ...parsed.park.placements]) for (const k of ['ratings', 'excitement', 'intensity', 'nausea']) assert.ok(!(k in r), `設施資料不含 ${k}`);
  const w2 = world();
  applyPark(w2 as never, parseSave(raw, w2.env).park);
  for (const id of [w.ids.carousel, w.ids.ferris, w.ids.pirate]) assert.deepEqual(ratingsOf(w2, id), ratingsOf(w, id));
  assert.deepEqual(rideOf(w2, w.ids.pirate).upgrades, { speed: 1, structure: 0, comfort: 1 });
  // M08-B（v5）真實存檔
  const fixture = readFileSync(new URL('../fixtures/save-m08b-day4.json', import.meta.url), 'utf8');
  const old = JSON.parse(fixture);
  const w3 = world();
  const p = parseSave(fixture, w3.env).park;
  applyPark(w3 as never, p);
  const rides = [...w3.guests.rides.all];
  assert.equal(rides.length, old.park.rides.length);
  for (const r of rides) assert.deepEqual(w3.guests.rides.ratings(r), EXPECT[r.placement.def.id], r.placement.def.id);
  assert.deepEqual(
    rides.map((r) => [r.id, r.upgrades, r.skin, r.durability, r.price]),
    old.park.rides.map((r: { id: number; upgrades: unknown; skin: string; durability: number; price: number }) => [r.id, r.upgrades, r.skin, r.durability, r.price]),
  );
  assert.deepEqual(w3.ops.reputation.snapshot(), old.park.ops.reputation);
  assert.deepEqual(w3.land.ownedIds(), [9, 10, 13, 14]);
  assert.equal(w3.state.money, old.park.money);
});
