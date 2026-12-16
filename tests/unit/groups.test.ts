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
import { createRng, DEFAULT_GUEST_CONFIG, type GuestConfig } from '../../src/guests/guestConfig.ts';
import { GUEST_PROFILES, type ProfileKey } from '../../src/guests/guestProfiles.ts';
import {
  AGE_CLASSES,
  diversifyFamily,
  drawAgeTraits,
  drawComposition,
  expectedGroupSize,
  GROUP_RULES,
  GROUP_TYPES,
  scoreGroupCandidates,
  traitsFor,
  type AgeClass,
  type GroupComposition,
  type GroupType,
} from '../../src/guests/groups.ts';
import { Finance, FINANCE_KINDS, isIncomeKind } from '../../src/economy/Finance.ts';
import { GameClock, ParkOps, type DayReport } from '../../src/economy/ParkOps.ts';
import { RIDE_SPECS } from '../../src/rides/rideConfig.ts';
import { applyPark, capturePark } from '../../src/save/parkSave.ts';
import { migrate, parseSave, SAVE_FORMAT, SAVE_VERSION, type ParkSave, type SaveFile } from '../../src/save/saveFormat.ts';

/**
 * M09-C：群組遊客（固定種子、固定步長）。
 * 測試園區與 M09-B 相同：道路 (15,29)→(15,18)、(8,18)→(24,18)、(15,22)→(22,22)、(11,22)→(14,22)；
 * 遊樂設施：旋轉木馬 (16,14)、摩天輪 (8,15)、海盜船 (20,15)；長椅 (9,19)、(17,23)、(19,23)、(12,23)。
 * 「注入」：測試直接設定遊客的個性、需求或滿意度（與 M09-B 的暈眩注入相同，只改數值，行為依正常決策時機反應）。
 */
type XZ = { x: number; z: number };
type RideKey = 'carousel' | 'ferris' | 'pirate';
interface Opts {
  seed?: number;
  rides?: RideKey[];
  benches?: number;
  shops?: boolean;
  level?: 1 | 2 | 3;
  /** false＝全部單人（M09-B 以前的行為） */
  groups?: boolean;
  config?: Partial<GuestConfig>;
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
  const guests = new GuestManager(buildings, network, layout.entrance, { ...DEFAULT_GUEST_CONFIG, ...o.config }, o.seed ?? 11);
  if (o.groups !== false) guests.setGroupRules(GROUP_RULES);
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
    assert.ok(r.ok, `place ${id}`);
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
  const events: { t: number; e: GuestEvent }[] = [];
  guests.subscribe((e) => events.push({ t: guests.time, e }));
  const env = { map: layout.map, entrance: layout.entrance };
  return { layout, env, state, clock, finance, buildings, network, guests, ops, ids, events, land: layout.land };
}
type World = ReturnType<typeof world>;

function fullDay(w: World): DayReport {
  assert.ok(w.ops.open());
  w.ops.simulateUntil('settlement', 4000);
  assert.equal(w.ops.phase, 'settlement');
  return w.ops.lastReport!;
}

/** 開園但停止隨機生成（只測試指定的群組） */
function openQuiet(w: World): void {
  assert.ok(w.ops.open());
  w.guests.setSpawnRate(1e-9);
}

function reconciles(w: World) {
  let net = 0;
  for (const k of FINANCE_KINDS) net += isIncomeKind(k) ? w.finance.totalOf(k) : -w.finance.totalOf(k);
  assert.ok(Math.abs(50000 + net - w.state.money) < 1e-6, 'money reconciles with ledger');
}

const ofType = <T extends GuestEvent['type']>(w: World, type: T) => w.events.filter((x) => x.e.type === type).map((x) => x.e as Extract<GuestEvent, { type: T }>);
const members = (w: World, groupId: number): Guest[] => w.guests.group(groupId)!.members.map((id) => w.guests.get(id)!);
/** 注入：個性（測試用，與 M09-B 注入暈眩相同只改數值） */
const setProfile = (g: Guest, p: ProfileKey) => {
  (g as { traits: unknown }).traits = traitsFor(GUEST_PROFILES[p], GROUP_RULES.ages[g.age], 0.5);
};
const step = (w: World, seconds: number, each?: () => void) => {
  const dt = w.guests.config.fixedStep;
  for (let t = 0; t < seconds - 1e-9; t += dt) {
    w.ops.step(dt);
    each?.();
  }
};
const lastGroupId = (w: World): number => {
  const e = ofType(w, 'group-spawn').at(-1)!;
  assert.ok(e.groupId !== null);
  return e.groupId!;
};
const file = (park: ParkSave): SaveFile => ({ format: SAVE_FORMAT, version: SAVE_VERSION, gameVersion: '0.4.0', savedAt: '2026-12-12T00:00:00.000Z', revision: 1, saveId: 'test', park });

// —— A. 生成 ——

test('A：群組類型比例（以組計 20／25／30／25%）、人數範圍、年齡組成（家庭至少一位成人與一位兒童；情侶兩位成人；朋友同年齡層）', () => {
  const rng = createRng(7);
  const n = 20000;
  const count: Record<GroupType, number> = { solo: 0, couple: 0, friends: 0, family: 0 };
  const ages: Record<AgeClass, number> = { child: 0, teen: 0, adult: 0 };
  let people = 0;
  for (let i = 0; i < n; i++) {
    const c = drawComposition(rng);
    const def = GROUP_RULES.types[c.type];
    count[c.type]++;
    people += c.ages.length;
    assert.ok(c.ages.length >= def.minSize && c.ages.length <= def.maxSize, `${c.type} size ${c.ages.length}`);
    for (const a of c.ages) ages[a]++;
    if (c.type === 'family') {
      assert.equal(c.ages[0], 'adult', '家庭第一位為成人');
      assert.ok(c.ages.includes('child'), '家庭至少一位兒童');
    }
    if (c.type === 'couple') assert.deepEqual(c.ages, ['adult', 'adult']);
    if (c.type === 'friends') assert.ok(c.ages.every((a) => a === c.ages[0]), '朋友同年齡層');
    if (c.type === 'solo') assert.notEqual(c.ages[0], 'child', '兒童不會單獨入園');
  }
  for (const k of GROUP_TYPES) assert.ok(Math.abs(count[k] / n - GROUP_RULES.types[k].share) < 0.015, `${k} ${count[k] / n}`);
  // 期望人數 0.2×1＋0.25×2＋0.3×3＋0.25×4＝2.6
  assert.ok(Math.abs(expectedGroupSize() - 2.6) < 1e-9);
  assert.ok(Math.abs(people / n - 2.6) < 0.03, `平均人數 ${people / n}`);
  assert.ok(ages.child > 0 && ages.teen > 0 && ages.adult > 0);
});

test('A：年齡層只影響個性抽樣與刺激度：兒童上限 ≤ 40、理想 ≤ 25；青少年偏刺激；成人與 M09-B 比例相同；家庭成員不會全部同一個性', () => {
  const rng = createRng(3);
  const tally: Record<AgeClass, Record<ProfileKey, number>> = {
    child: { casual: 0, balanced: 0, thrill: 0 },
    teen: { casual: 0, balanced: 0, thrill: 0 },
    adult: { casual: 0, balanced: 0, thrill: 0 },
  };
  for (const age of AGE_CLASSES) {
    for (let i = 0; i < 6000; i++) {
      const t = drawAgeTraits(age, rng(), rng());
      tally[age][t.profile]++;
      if (age === 'child') {
        assert.ok(t.maxIntensity <= 40, '兒童可接受上限 ≤ 40');
        assert.ok(t.idealIntensity <= 25);
      }
      assert.ok(t.idealIntensity <= t.maxIntensity);
    }
  }
  assert.equal(tally.child.thrill, 0);
  assert.ok(tally.teen.thrill > tally.adult.thrill * 1.4, '青少年較常為刺激型');
  for (const k of ['casual', 'balanced', 'thrill'] as ProfileKey[]) assert.ok(Math.abs(tally.adult[k] / 6000 - GUEST_PROFILES[k].share) < 0.025, `adult ${k}`);
  // 全部相同時第一位成人改為另一種個性
  const ages: AgeClass[] = ['adult', 'adult', 'child'];
  const same = ages.map((a) => traitsFor(GUEST_PROFILES.casual, GROUP_RULES.ages[a], 0.5));
  assert.ok(diversifyFamily(ages, same, [0.5, 0.5, 0.5]));
  assert.equal(same[0].profile, 'balanced');
  assert.equal(same[1].profile, 'casual');
  // 實際生成的家庭（正式入園）沒有全部同個性
  const w = world({ seed: 5, level: 3 });
  fullDay(w);
  w.ops.nextDay();
  fullDay(w); // 兩個營業日，確保樣本足夠
  const fams = ofType(w, 'group-spawn').filter((e) => e.groupType === 'family');
  assert.ok(fams.length >= 5, `families ${fams.length}`);
  for (const f of fams) assert.ok(new Set(f.guests.map((g) => g.traits.profile)).size > 1, '家庭成員個性不全相同');
});

test('A：每位成員是獨立遊客（自己的金錢、需求、個性、內側偏移）；同組成員依序穿過閘道、偏移不重疊；相同種子完全重現', () => {
  const run = () => {
    const w = world({ seed: 21 });
    fullDay(w);
    return w;
  };
  const a = run();
  const b = run();
  const sig = (w: World) => w.events.map((x) => `${x.t.toFixed(3)}:${x.e.type}:${'guest' in x.e ? x.e.guest.id : ''}`).join('|');
  assert.equal(sig(a), sig(b), '相同種子事件序列相同');
  assert.deepEqual(a.ops.lastReport, b.ops.lastReport);
  for (const e of ofType(a, 'group-spawn')) {
    if (e.guests.length < 2) continue;
    const lanes = e.guests.map((g) => g.lane);
    assert.equal(new Set(lanes).size, lanes.length, '內側偏移不重複');
    assert.equal(new Set(e.guests.map((g) => g.look)).size, lanes.length, '外觀各自獨立');
    for (const g of e.guests) assert.equal(g.groupType, e.groupType);
  }
});

test('A：生成間隔 × 期望人數：長期潛在遊客人數維持原基準（不因群組倍增）；人數上限仍為 50 人（以人計）', () => {
  let solo = 0;
  let grouped = 0;
  for (const seed of [11, 23, 37, 51]) {
    const s = world({ seed, groups: false });
    solo += fullDay(s).demand!.potential;
    const g = world({ seed });
    assert.ok(Math.abs(g.guests.spawnInterval - s.guests.spawnInterval * 2.6) < 1e-9);
    let maxIn = 0;
    assert.ok(g.ops.open());
    while (g.ops.phase !== 'settlement') {
      g.ops.step(g.guests.config.fixedStep);
      maxIn = Math.max(maxIn, g.guests.count);
    }
    assert.ok(maxIn <= 50, `max in park ${maxIn}`);
    grouped += g.ops.lastReport!.demand!.potential;
  }
  const ratio = grouped / solo;
  assert.ok(ratio > 0.88 && ratio < 1.12, `潛在客源比 ${ratio.toFixed(3)}（${grouped}／${solo}）`);
});

// —— B. 入園與交易 ——

test('B：整組入園檢查：人數上限不足時整組不入園（以人計入人數上限、另記一組）；不收任何門票', () => {
  const w = world({ config: { maxGuests: 6 } });
  openQuiet(w);
  assert.ok(w.guests.spawnGroupNow({ type: 'family', ages: ['adult', 'adult', 'child', 'child'] }));
  assert.equal(w.guests.count, 4);
  const ticketBefore = w.finance.totalOf('ticket');
  assert.equal(w.guests.spawnGroupNow({ type: 'friends', ages: ['adult', 'adult', 'adult'] }), false);
  assert.equal(w.guests.count, 4, '不會只讓部分成員入園');
  assert.equal(w.finance.totalOf('ticket'), ticketBefore, '不收門票');
  assert.equal(ofType(w, 'turned-away').length, 3, '人數上限以人計');
  assert.equal(ofType(w, 'group-turned-away').length, 1);
  assert.equal(w.ops.demandToday.capacity, 3);
  assert.ok(w.guests.spawnGroupNow({ type: 'couple', ages: ['adult', 'adult'] }));
  assert.equal(w.guests.count, 6);
});

test('B：任一成員付不起門票或不接受價格 → 整組拒絕（每人各計一次拒絕、另記一組）；入園成員各自付自己的門票（一人一筆）', () => {
  const w = world({ seed: 9 });
  openQuiet(w);
  // 參考門票 $10、接受程度 1.0–2.5：$13 時每人約 80% 接受，三人全部接受約一半
  w.ops.setTicketPrice(13);
  let ok = 0;
  let no = 0;
  for (let i = 0; i < 40; i++) {
    const before = w.guests.count;
    const tBefore = w.finance.totalOf('ticket');
    const comp: GroupComposition = { type: 'family', ages: ['adult', 'adult', 'child'] };
    if (w.guests.spawnGroupNow(comp)) {
      ok++;
      assert.equal(w.guests.count - before, 3);
      assert.ok(Math.abs(w.finance.totalOf('ticket') - tBefore - 3 * w.guests.ticketPrice) < 1e-9);
    } else {
      no++;
      assert.equal(w.guests.count, before, '整組拒絕：沒有任何成員入園');
      assert.equal(w.finance.totalOf('ticket'), tBefore, '整組拒絕：不收任何門票');
    }
    // 讓遊客離開空間（不影響入園檢查）
    if (w.guests.count > 40) w.guests.evacuate();
  }
  assert.ok(ok > 0 && no > 0, `admitted ${ok}, rejected ${no}`);
  assert.equal(ofType(w, 'reject').length, no * 3, '拒絕以人計');
  assert.equal(ofType(w, 'group-reject').length, no);
  // 每位入園遊客一筆門票紀錄（guestId 不重複）
  const tickets = w.finance.entries.filter((r) => r.kind === 'ticket');
  assert.equal(tickets.length, ok * 3);
  assert.equal(new Set(tickets.map((r) => r.guestId)).size, tickets.length);
  const r = w.ops.groupsToday;
  assert.equal(r.byType.family.guests, ok * 3);
  assert.equal(r.byType.family.groups, ok);
  assert.equal(r.rejectedGroups, no);
  reconciles(w);
});

test('B：家庭入園需要每位成員都有可接受的設施：只有海盜船（刺激度 65）時兒童沒有可搭乘設施 → 整組以「刺激度不合」拒絕', () => {
  const w = world({ rides: ['pirate'] });
  openQuiet(w);
  assert.equal(w.guests.spawnGroupNow({ type: 'family', ages: ['adult', 'adult', 'child'] }), false);
  assert.equal(ofType(w, 'reject').filter((e) => e.reason === 'intensity').length, 3);
  assert.equal(w.ops.rejectReasonsToday.intensity, 3);
  assert.equal(w.finance.totalOf('ticket'), 0);
});

// —— C. 行為 ——

/** 每步檢查：移動中的群組成員只走道路格；等待同伴的成員停在道路格上 */
function roadCheck(w: World): () => void {
  const pf = w.guests.pathfinder;
  return () => {
    for (const g of w.guests.all) {
      if (g.state === 'walking' || (g.state === 'leaving' && !g.exiting) || g.state === 'group-wait') {
        if (g.nextTile >= 0) assert.ok(pf.isWalkableIndex(g.nextTile), `guest ${g.id} heading off-road`);
        if (g.state === 'group-wait' && g.routeIndex >= g.route.length) assert.ok(pf.isWalkable(Math.floor(g.x), Math.floor(g.z)), `guest ${g.id} waiting off-road`);
      }
    }
  };
}

test('C：家庭一起移動：同一共同目的地、領隊等待落後成員、成員保持間距；只走道路；決策只在全員集合時進行', () => {
  const w = world({ seed: 4 });
  openQuiet(w);
  assert.ok(w.guests.spawnGroupNow({ type: 'family', ages: ['adult', 'adult', 'child', 'child'] }));
  const gid = lastGroupId(w);
  const grp = w.guests.group(gid)!;
  const check = roadCheck(w);
  let samples = 0;
  let close = 0;
  let travelSamples = 0;
  let sameTarget = 0;
  let decisions = 0;
  step(w, 120, () => {
    check();
    const g = w.guests.group(gid);
    if (!g || g.departing) return;
    if (g.decisions !== decisions) {
      decisions = g.decisions;
      // 決策當下全員都有目的地（同一設施）
      const ms = members(w, gid);
      const walking = ms.filter((m) => m.state === 'walking');
      if (walking.length === ms.length) {
        sameTarget++;
        assert.ok(walking.every((m) => m.targetId === g.target), '共同目的地');
      }
    }
    const ms = members(w, gid);
    const leader = w.guests.get(g.leader)!;
    const moving = ms.filter((m) => m.state === 'walking' && m.targetId === g.target && m.routeIndex < m.route.length);
    if (moving.length === ms.length && leader.state === 'walking') {
      travelSamples++;
      const far = Math.max(...ms.map((m) => Math.hypot(m.x - leader.x, m.z - leader.z)));
      samples++;
      if (far <= GROUP_RULES.maxGap + 0.6) close++;
      // 不完全重疊：任兩位同行成員位置或內側偏移不同
      for (let i = 0; i < ms.length; i++) for (let j = i + 1; j < ms.length; j++) assert.ok(Math.hypot(ms[i].x - ms[j].x, ms[i].z - ms[j].z) > 1e-3 || ms[i].lane !== ms[j].lane);
    }
  });
  assert.ok(grp.decisions >= 1, '至少一次群組決策');
  assert.ok(sameTarget >= 1);
  assert.ok(travelSamples > 30, `travel samples ${travelSamples}`);
  assert.ok(close / samples > 0.95, `成員保持在領隊附近 ${(close / samples).toFixed(3)}`);
});

test('C：部分搭乘：家長搭海盜船時兒童不搭（刺激度上限 ≤ 40），在出口附近等待；不占排隊空間；下乘後重新集合；每人只付一次', () => {
  const w = world({ seed: 8, rides: ['carousel', 'pirate'] });
  openQuiet(w);
  assert.ok(w.guests.spawnGroupNow({ type: 'family', ages: ['adult', 'adult', 'child'] }));
  const gid = lastGroupId(w);
  const [p1, p2, kid] = members(w, gid);
  // 注入：兩位家長為刺激型（可搭海盜船），兒童的上限本來就 ≤ 40
  setProfile(p1, 'thrill');
  setProfile(p2, 'thrill');
  for (const m of [p1, p2, kid]) m.visitGoal = 4;
  const pirate = w.ids.pirate;
  const exit = w.guests.rides.get(pirate)!.placement;
  let kidWaitedAtPirate = false;
  let partial = false;
  const check = roadCheck(w);
  step(w, 260, () => {
    check();
    const g = w.guests.group(gid);
    if (!g) return;
    if (g.state === 'partial') partial = true;
    if (g.target === pirate && kid.state === 'group-wait' && (p1.rideId === pirate || p2.rideId === pirate)) {
      kidWaitedAtPirate = true;
      // 等待中的兒童不在排隊中
      assert.ok(!w.guests.rides.get(pirate)!.queue.includes(kid));
      // 在海盜船附近（出口道路格附近）
      assert.ok(Math.hypot(kid.x - (exit.x + 1), kid.z - (exit.z + 1)) < 6, 'kid waits near the ride');
    }
  });
  assert.ok(kidWaitedAtPirate, '兒童在海盜船外等待');
  assert.ok(partial, '群組狀態出現「部分成員搭乘中」');
  const rides = ofType(w, 'ride-end');
  assert.ok(rides.some((e) => e.placement.id === pirate && e.guest === p1), '家長搭乘海盜船');
  assert.ok(!rides.some((e) => e.guest === kid && e.placement.id === pirate), '兒童從不搭海盜船');
  // 每人每輪只付一次
  const fares = ofType(w, 'fare');
  const keys = fares.map((f) => `${f.guest.id}:${f.placement.id}`);
  assert.equal(new Set(keys).size, keys.length, '同一設施每人只付一次（同一座不重複搭乘）');
  reconciles(w);
});

test('C：部分搭乘時，等待中的成員出現迫切需求（注入飢餓）→ 自己先去漢堡店購買再回來等待；群組不會因此分散或卡住', () => {
  const w = world({ seed: 8, rides: ['carousel', 'pirate'] });
  openQuiet(w);
  assert.ok(w.guests.spawnGroupNow({ type: 'friends', ages: ['adult', 'adult', 'adult'] }));
  const gid = lastGroupId(w);
  const [a, b, c] = members(w, gid);
  // 注入：兩位刺激型（可搭海盜船），一位休閒型（海盜船超過上限）
  setProfile(a, 'thrill');
  setProfile(b, 'thrill');
  setProfile(c, 'casual');
  for (const m of [a, b, c]) {
    m.visitGoal = 4;
    Object.assign(m.needs, { hunger: 90, hydration: 90, bladder: 90, energy: 90 });
  }
  const pirate = w.ids.pirate;
  let injected = false;
  let cWentToBurger = false;
  let othersRiding = false;
  const check = roadCheck(w);
  step(w, 300, () => {
    check();
    const g = w.guests.group(gid);
    if (!g) return;
    if (!injected && c.state === 'group-wait' && (a.rideId === pirate || b.rideId === pirate)) {
      c.needs.hunger = 5;
      injected = true;
    }
    if (injected && c.targetId === w.ids.burger && (a.rideId === pirate || b.rideId === pirate)) {
      cWentToBurger = true;
      othersRiding = true;
    }
  });
  assert.ok(injected, '出現部分搭乘並注入飢餓');
  assert.ok(cWentToBurger && othersRiding, '其他成員搭乘時，飢餓的成員自己前往漢堡店');
  const buys = ofType(w, 'service').filter((e) => e.placement.id === w.ids.burger);
  assert.equal(buys.length, 1, '只有該成員購買一次');
  assert.equal(buys[0].guest, c);
  assert.ok(c.needs.hunger > 30, '飢餓已恢復');
  assert.ok(w.guests.stats.groupDetours >= 1);
  // 之後群組仍在一起（或已一起離園）
  const g = w.guests.group(gid);
  if (g) assert.equal(g.members.length, 3, '沒有成員脫隊');
  reconciles(w);
});

test('C：迫切需求帶領全組：一位成員非常飢餓（注入）→ 全組前往漢堡店；只有需要的成員購買（一筆交易、不強迫消費），其他人附近等待', () => {
  const w = world({ seed: 12 });
  openQuiet(w);
  assert.ok(w.guests.spawnGroupNow({ type: 'friends', ages: ['adult', 'adult', 'adult'] }));
  const gid = lastGroupId(w);
  const ms = members(w, gid);
  for (const m of ms) Object.assign(m.needs, { hunger: 90, hydration: 90, bladder: 90, energy: 90 });
  ms[1].needs.hunger = 5;
  let target: number | null = null;
  step(w, 60, () => {
    const g = w.guests.group(gid);
    if (g && target === null && g.decisions > 0) target = g.target;
  });
  assert.equal(target, w.ids.burger, '第一個共同目的地是漢堡店');
  const buys = ofType(w, 'service').filter((e) => e.placement.id === w.ids.burger);
  assert.equal(buys.length, 1, '只有飢餓的成員購買一次');
  assert.equal(buys[0].guest, ms[1]);
  assert.equal(w.finance.entries.filter((r) => r.kind === 'food-sale').length, 1, '一筆交易');
  reconciles(w);
});

test('C：成員不開心 → 全組一起提早離園：只有該成員計入提早離園；其他成員一起離開；群組參照不阻擋離園', () => {
  const w = world({ seed: 13 });
  openQuiet(w);
  assert.ok(w.guests.spawnGroupNow({ type: 'couple', ages: ['adult', 'adult'] }));
  const gid = lastGroupId(w);
  const [a, b] = members(w, gid);
  b.satisfaction = 5;
  step(w, 90);
  const leaves = ofType(w, 'group-leave');
  assert.equal(leaves.length, 1);
  assert.equal(leaves[0].reason, 'mood');
  const gone = ofType(w, 'despawn');
  assert.deepEqual(gone.map((e) => e.guest.id).sort(), [a.id, b.id].sort(), '兩人都離園');
  assert.ok(gone.every((e) => e.reason === 'left'));
  assert.equal(ofType(w, 'early-leave').length, 1);
  assert.equal(ofType(w, 'early-leave')[0].guest, b);
  assert.equal(w.guests.group(gid), undefined, '群組已移除');
  const dt = Math.abs(gone[0] && gone[1] ? w.events.find((x) => x.e === gone[0])!.t - w.events.find((x) => x.e === gone[1])!.t : 0);
  assert.ok(dt < 10, `一起離開（相差 ${dt.toFixed(1)} 秒）`);
});

test('C：領隊離開（被移除）→ 改由其他成人帶隊，群組繼續；只剩兒童時一起離園，不會被留下', () => {
  const w = world({ seed: 14 });
  openQuiet(w);
  assert.ok(w.guests.spawnGroupNow({ type: 'family', ages: ['adult', 'adult', 'child', 'child'] }));
  const gid = lastGroupId(w);
  const [p1, p2, k1, k2] = members(w, gid);
  step(w, 8);
  const despawn = (g: Guest) => (w.guests as unknown as { despawn(g: Guest, r: string): void }).despawn(g, 'blocked');
  assert.equal(w.guests.group(gid)!.leader, p1.id);
  despawn(p1);
  assert.equal(w.guests.group(gid)!.leader, p2.id, '第二位成人接任領隊');
  const before = w.guests.group(gid)!.decisions;
  step(w, 40);
  assert.ok(w.guests.group(gid)!.decisions > before, '群組繼續決策');
  despawn(p2);
  const g = w.guests.group(gid)!;
  assert.ok(g.departing, '只剩兒童：一起離園');
  step(w, 120);
  const kids = ofType(w, 'despawn').filter((e) => e.guest === k1 || e.guest === k2);
  assert.equal(kids.length, 2, '兩位兒童都已離園');
  assert.ok(kids.every((e) => e.reason === 'left'));
});

test('C：多日營運（A／B／C 配置）：兒童從不搭乘超過自己上限的設施；兒童一定與同組成人／青少年一起離園；沒有永久卡住、閉園不需強制清除', () => {
  for (const [rides, benches, seed] of [
    [['carousel', 'ferris'], 0, 31],
    [['carousel', 'ferris', 'pirate'], 0, 32],
    [['carousel', 'ferris', 'pirate'], 4, 33],
  ] as [RideKey[], number, number][]) {
    const w = world({ seed, rides, benches, level: 3 });
    const origin = new Map<number, number>();
    const leftAt = new Map<number, { t: number; age: AgeClass }[]>();
    w.guests.subscribe((e) => {
      if (e.type === 'group-spawn' && e.groupId !== null) for (const g of e.guests) origin.set(g.id, e.groupId);
      if (e.type === 'despawn') {
        const gid = origin.get(e.guest.id);
        if (gid !== undefined) {
          const list = leftAt.get(gid) ?? [];
          list.push({ t: w.guests.time, age: e.guest.age });
          leftAt.set(gid, list);
        }
      }
    });
    for (let d = 0; d < 2; d++) {
      if (d) w.ops.nextDay();
      const r = fullDay(w);
      assert.equal(r.evacuated, 0, `${seed} day ${d + 1} 沒有清場逾時`);
      assert.equal(r.abnormalLeaves, 0, `${seed} 沒有受困逾時或被清除`);
    }
    for (const e of ofType(w, 'ride-end')) {
      const rt = RIDE_SPECS[e.placement.def.id].ratings;
      assert.ok(rt.intensity <= e.guest.traits.maxIntensity, '不搭乘超過上限的設施');
      if (e.guest.age === 'child') assert.ok(rt.intensity <= 40);
    }
    for (const [gid, list] of leftAt) {
      for (const c of list.filter((x) => x.age === 'child')) {
        assert.ok(
          list.some((x) => x.age !== 'child' && Math.abs(x.t - c.t) < 15),
          `group ${gid}: child left with an adult/teen`,
        );
      }
    }
    reconciles(w);
  }
});

test('C：受困成員（所在道路被拆除）不會讓群組永久卡住：等待上限後其他成員繼續；受困者逾時清除', () => {
  const w = world({ seed: 15 });
  openQuiet(w);
  assert.ok(w.guests.spawnGroupNow({ type: 'friends', ages: ['adult', 'adult', 'adult'] }));
  const gid = lastGroupId(w);
  const ms = members(w, gid);
  step(w, 6);
  // 拆除第三位成員所在的道路格（與其他人分開）
  const victim = ms[2];
  let removed = false;
  step(w, 30, () => {
    if (removed || victim.state !== 'walking' || victim.tile < 0) return;
    const t = w.guests.pathfinder.coord(victim.tile);
    if (t.z < 27) return;
    const occ = w.buildings.occupantAt(t.x, t.z);
    if (occ && occ.def.isPath) {
      removed = w.buildings.remove(occ.id).ok;
    }
  });
  assert.ok(removed, '已拆除道路');
  step(w, 200);
  const g = w.guests.group(gid);
  // 受困者已被清除（逾時）或脫離群組；其他成員仍在群組或已一起離園
  assert.ok(!g || !g.members.includes(victim.id) || victim.state !== 'waiting', '受困成員不再阻擋群組');
  assert.ok(ofType(w, 'despawn').some((e) => e.guest === victim && e.reason === 'timeout') || victim.groupId === null);
});

test('C：閉園：群組一起離園（等待仍在搭乘的成員）；清場在原有時間內完成；成員各自的評價樣本（不另加群組平均）', () => {
  const w = world({ seed: 16, level: 3, benches: 2 });
  const r = fullDay(w);
  assert.equal(r.evacuated, 0);
  assert.equal(w.guests.count, 0);
  assert.equal([...w.guests.groupList].length, 0, '沒有殘留群組');
  // 評價＝每位正常離園遊客的平均（群組不額外加權）
  assert.ok(r.rating.score !== null);
  const g = r.groups!;
  const satSum = GROUP_TYPES.reduce((a, k) => a + g.byType[k].satisfactionSum, 0);
  const left = GROUP_TYPES.reduce((a, k) => a + g.byType[k].left, 0);
  assert.equal(left, r.guestsLeft);
  assert.ok(Math.abs(satSum / left - r.rating.score!) < 1e-6, '評價＝個人滿意度平均');
  assert.ok(g.groupLeaves.closing + g.groupLeaves.goal + g.groupLeaves.mood + g.groupLeaves.nausea > 0);
});

test('C：暫停與倍速：相同種子以 1×／2×／4× 推進得到完全相同的群組結果（固定步長）', () => {
  const run = (speed: 1 | 2 | 4) => {
    const w = world({ seed: 17 });
    assert.ok(w.ops.open());
    w.ops.setSpeed(speed);
    let guard = 0;
    while (w.ops.phase !== 'settlement' && guard++ < 100000) w.ops.advance(1 / 30);
    return w.ops.lastReport!;
  };
  const a = run(1);
  assert.deepEqual(run(2).groups, a.groups);
  assert.deepEqual(run(4).groups, a.groups);
});

test('C：群組計分（純函式）：家庭／情侶重視共同體驗；朋友接受部分參加；一位成員不適合不會讓群組完全沒有選擇', () => {
  const both = { id: 1, service: false, members: [{ member: 1, weight: 0.6 }, { member: 2, weight: 0.6 }] };
  const half = { id: 2, service: false, members: [{ member: 1, weight: 1 }] };
  const couple = scoreGroupCandidates('couple', 2, [both, half]);
  assert.deepEqual(couple.map((c) => c.id), [1], '情侶：需要兩人都願意');
  const friends = scoreGroupCandidates('friends', 2, [both, half]);
  assert.equal(friends.length, 2, '朋友：部分參加也可以');
  const fam = scoreGroupCandidates('family', 4, [
    { id: 3, service: false, members: [{ member: 1, weight: 1 }] },
    { id: 4, service: false, members: [{ member: 1, weight: 0.5 }, { member: 2, weight: 0.5 }, { member: 3, weight: 0.5 }] },
  ]);
  assert.deepEqual(fam.map((c) => c.id), [4], '家庭：只有一人想去的設施不列入');
  // 沒有任何設施達到最低參與比例：放寬（不會永久卡住）
  const relax = scoreGroupCandidates('couple', 2, [half]);
  assert.deepEqual(relax.map((c) => c.id), [2]);
  // 共同體驗分數較高
  const f2 = scoreGroupCandidates('family', 4, [
    { id: 5, service: false, members: [1, 2, 3, 4].map((m) => ({ member: m, weight: 0.5 })) },
    { id: 6, service: false, members: [1, 2].map((m) => ({ member: m, weight: 1 })) },
  ]);
  assert.ok(f2.find((c) => c.id === 5)!.score > f2.find((c) => c.id === 6)!.score);
});

// —— D. 統計與存檔 ——

test('D：每日群組統計與報表一致（人數、組數、搭乘、門票／設施／餐飲收入、離園、提早離園）；入園與拒絕不重複計算', () => {
  const w = world({ seed: 19, level: 3, benches: 2 });
  for (let d = 0; d < 2; d++) {
    if (d) w.ops.nextDay();
    const r = fullDay(w);
    const g = r.groups!;
    const sum = (f: 'guests' | 'rides' | 'left' | 'ticket' | 'ride' | 'food' | 'groups') => GROUP_TYPES.reduce((a, k) => a + g.byType[k][f], 0);
    assert.equal(sum('guests'), r.admissions);
    assert.equal(sum('rides'), r.ridesCompleted);
    assert.equal(sum('left'), r.guestsLeft);
    assert.ok(Math.abs(sum('ticket') - r.ticketRevenue) < 1e-6);
    assert.ok(Math.abs(sum('ride') - r.rideRevenue) < 1e-6);
    assert.ok(Math.abs(sum('food') - r.foodRevenue) < 1e-6);
    assert.equal(g.earlyLeave.mood + g.earlyLeave.nausea, r.earlyLeaves);
    assert.equal(AGE_CLASSES.reduce((a, k) => a + g.ages[k], 0), r.admissions);
    assert.equal(g.byType.solo.groups, g.byType.solo.guests);
    assert.ok(sum('groups') < sum('guests'), '組數少於人數');
    assert.equal(r.demand!.potential, r.admissions + r.rejected + r.demand!.capacity + r.demand!.unreachable, '客源以人計');
    assert.ok(g.waitAvg !== null && g.waitAvg >= 0);
  }
  reconciles(w);
});

test('D：存檔 v8：報表的群組統計完整保存並重新載入；不保存群組或個別遊客；統計不一致的存檔被拒絕', () => {
  assert.equal(SAVE_VERSION, 10); // M11 起為 v10（園區模擬容量；M10 為 v9）
  const w = world({ seed: 22 });
  fullDay(w);
  const park = capturePark(w as never);
  const raw = JSON.stringify(file(park));
  assert.ok(!/"leader"|"groupId"|"willing"|"groupWaitTime"|"groupType"/.test(raw), '不保存執行期群組與遊客的群組資料');
  const w2 = world({ seed: 22 });
  applyPark(w2 as never, parseSave(raw, w2.env).park);
  assert.deepEqual(capturePark(w2 as never), park);
  assert.deepEqual(w2.ops.history.map((r) => r.groups), w.ops.history.map((r) => r.groups));
  // 竄改：家庭人數 +1 → 與入園人數不一致
  const bad = JSON.parse(raw) as SaveFile;
  (bad.park.ops.reports[0].groups as { byType: Record<string, { guests: number }> }).byType.family.guests += 1;
  assert.throws(() => parseSave(JSON.stringify(bad), w2.env), /類型人數合計/);
  const bad2 = JSON.parse(raw) as SaveFile;
  (bad2.park.ops.reports[0].groups as { earlyLeave: { mood: number } }).earlyLeave.mood += 1;
  assert.throws(() => parseSave(JSON.stringify(bad2), w2.env), /提早離園/);
  // 讀檔後繼續營運：之後的報表有群組統計
  w2.ops.nextDay();
  const r2 = fullDay(w2);
  assert.ok(r2.groups && r2.groups.byType.family.guests + r2.groups.byType.couple.guests > 0);
});

const FIXTURES = ['save-v0.1.0-day3.json', 'save-v0.1.0-browser-day1.json', 'save-m07a-day3.json', 'save-v0.2.0-day4.json', 'save-m08a-day4.json', 'save-m08b-day4.json', 'save-v0.3.0-day4.json'];

test('D：七個舊版本真實存檔遷移到 v8：舊報表的群組統計為 null（無資料）；其餘資料與遷移到 v7 完全相同；v0.3.0 存檔讀檔後繼續營運產生群組統計', () => {
  for (const name of FIXTURES) {
    const text = readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8');
    const v7 = migrate(JSON.parse(text), undefined, 7) as { park: { ops: { reports: Record<string, unknown>[] } } };
    const v8 = migrate(JSON.parse(text), undefined, 8) as typeof v7 & { version: number };
    assert.equal(v8.version, 8, name);
    for (const r of v8.park.ops.reports) assert.equal(r.groups, null, `${name} groups null`);
    const strip = (r: Record<string, unknown>) => {
      const { groups: _g, ...rest } = r;
      return rest;
    };
    assert.deepEqual(v8.park.ops.reports.map(strip), v7.park.ops.reports.map(strip), name);
    const { ops: o8, ...rest8 } = v8.park as unknown as Record<string, unknown>;
    const { ops: o7, ...rest7 } = v7.park as unknown as Record<string, unknown>;
    assert.deepEqual(rest8, rest7, name);
    const { reports: _a, ...ops8 } = o8 as Record<string, unknown>;
    const { reports: _b, ...ops7 } = o7 as Record<string, unknown>;
    assert.deepEqual(ops8, ops7, name);
  }
  // v0.3.0 真實存檔：讀檔 → 繼續營運一天 → 群組統計
  const text = readFileSync(new URL('../fixtures/save-v0.3.0-day4.json', import.meta.url), 'utf8');
  const w = world({ shops: false, rides: [] });
  const park = parseSave(text, w.env).park;
  applyPark(w as never, park);
  assert.ok(w.ops.history.every((r) => r.groups === null));
  if (w.ops.phase === 'settlement') w.ops.nextDay();
  const r = fullDay(w);
  assert.ok(r.groups !== null);
  const again = capturePark(w as never);
  const w3 = world({ shops: false, rides: [] });
  applyPark(w3 as never, parseSave(JSON.stringify(file(again)), w3.env).park);
  assert.deepEqual(w3.ops.history.map((x) => x.groups), w.ops.history.map((x) => x.groups));
});
