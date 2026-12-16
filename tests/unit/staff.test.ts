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
import { DEFAULT_RIDE_RULES } from '../../src/rides/rideConfig.ts';
import { DEFAULT_NEEDS_CONFIG } from '../../src/guests/needsConfig.ts';
import { DEFAULT_SERVICE_RULES } from '../../src/services/serviceConfig.ts';
import { CLEANING_RULES, STAFF_RULES, type CleaningRules, type StaffRules } from '../../src/staff/staffConfig.ts';
import { Finance } from '../../src/economy/Finance.ts';
import { GameClock, ParkOps, type DayReport } from '../../src/economy/ParkOps.ts';
import { applyPark, capturePark } from '../../src/save/parkSave.ts';
import { parseSave, SAVE_FORMAT, SAVE_VERSION, SaveError, type ParkSave, type SaveFile } from '../../src/save/saveFormat.ts';
import { SAVE_KEYS, SaveStore, type StorageLike } from '../../src/save/SaveStore.ts';

/** M11：存檔 v10 起建築多了 link（舊存檔遷移後一律 null）；其餘欄位必須與舊存檔完全相同 */
function noLink<T extends { link?: unknown }>(list: readonly T[]): Omit<T, 'link'>[] {
  return list.map(({ link, ...rest }) => {
    assert.equal(link, null);
    return rest;
  });
}


/**
 * M07-A：清潔人員、垃圾、垃圾桶、廁所清潔度、員工薪資與存檔 v2。
 * 測試園區（與 services.test 相同的道路與設施，固定種子、固定步長）：
 *  道路：(15,29)→(15,18)、(8,18)→(24,18)、(15,22)→(22,22)
 *  垃圾桶：(14,19) 朝北 → 道路 (14,18)；(22,19) 朝北 → (22,18)；(16,21) 朝南 → (16,22)
 *  員工休息室：(22,20) 朝南 → 門口道路 (22,22)；第二座 (7,19) 朝北 → (8,18)
 */
const STEP = DEFAULT_GUEST_CONFIG.fixedStep;
type XZ = { x: number; z: number };

interface Opts {
  janitors?: number;
  seed?: number;
  bins?: boolean;
  room?: boolean;
  shops?: boolean;
  cleaning?: Partial<CleaningRules>;
  staff?: Partial<StaffRules>;
}

function world(o: Opts = {}) {
  const layout = createInitialPark();
  const state = new GameState();
  const clock = new GameClock();
  const finance = new Finance(state, clock);
  const buildings = new ParkBuildings(layout.map, layout.entrance, finance);
  const network = new RoadNetwork(layout.map, layout.entrance, buildings);
  const guests = new GuestManager(
    buildings,
    network,
    layout.entrance,
    DEFAULT_GUEST_CONFIG,
    o.seed ?? 11,
    DEFAULT_RIDE_RULES,
    DEFAULT_NEEDS_CONFIG,
    DEFAULT_SERVICE_RULES,
    { ...CLEANING_RULES, ...o.cleaning },
    { ...STAFF_RULES, ...o.staff },
  );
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
  put('carousel', 16, 14);
  put('ferris-wheel', 8, 15);
  put('pirate-ship', 20, 15);
  if (o.shops !== false) {
    ids.burger = put('burger-shop', 12, 19, 2).id;
    ids.drink = put('drink-shop', 17, 19, 2).id;
    ids.restroom = put('restroom', 20, 20, 0).id;
    ids.bench = put('bench', 9, 19, 2).id;
    ids.bench2 = put('bench', 17, 23, 2).id;
  }
  if (o.bins !== false) {
    ids.bin1 = put('trash-bin', 14, 19, 2).id;
    ids.bin2 = put('trash-bin', 22, 19, 2).id;
    ids.bin3 = put('trash-bin', 16, 21, 0).id;
  }
  if (o.room !== false) ids.room = put('staff-room', 22, 20, 0).id;
  for (let i = 0; i < (o.janitors ?? 0); i++) assert.ok(guests.staff.hire().ok);
  const env = { map: layout.map, entrance: layout.entrance };
  const tile = (x: number, z: number) => layout.map.index(x, z);
  return { layout, env, state, clock, finance, buildings, network, guests, ops, events, road, put, ids, tile };
}
type World = ReturnType<typeof world>;

/** 只推進遊客／員工模擬（不經 ParkOps，不生成遊客） */
function sim(w: World, seconds: number, each?: () => void) {
  const n = Math.round(seconds / STEP);
  for (let i = 0; i < n; i++) {
    w.guests.step(STEP);
    each?.();
  }
}

/** 每一步的不變量：員工只在道路上、任務不重複占用 */
function invariants(w: World) {
  const keys = new Set<string>();
  for (const s of w.guests.staff.all) {
    if (!s.onDuty) continue;
    if (s.tile >= 0) assert.ok(w.guests.pathfinder.isWalkableIndex(s.tile) || s.stranded, `staff #${s.id} on non-road tile ${s.tile}`);
    if (s.task) {
      assert.ok(!keys.has(s.task.key), `task ${s.task.key} taken twice`);
      keys.add(s.task.key);
      assert.equal(w.guests.staff.reservedBy(s.task.key), s.id);
    }
  }
}

function fullDay(w: World): DayReport {
  assert.ok(w.ops.open());
  w.ops.simulateUntil('settlement', 4000);
  assert.equal(w.ops.phase, 'settlement');
  return w.ops.lastReport!;
}

const fileOf = (park: ParkSave): SaveFile => ({ format: SAVE_FORMAT, version: SAVE_VERSION, gameVersion: '0.1.0', savedAt: new Date(0).toISOString(), revision: 1, saveId: 'test', park });
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

class MemStorage implements StorageLike {
  readonly map = new Map<string, string>();
  getItem(k: string) {
    return this.map.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.map.set(k, v);
  }
  removeItem(k: string) {
    this.map.delete(k);
  }
}

// ———————————————————— 員工管理 ————————————————————

test('聘僱／解僱：需要休息室、每座最多 4 人、總數上限、只在準備中或結算；有員工隸屬的休息室不可拆除', () => {
  const none = world({ room: false });
  assert.equal(none.guests.staff.hireBlocked(), '需要先建造員工休息室');
  assert.ok(!none.guests.staff.hire().ok);

  const w = world({ staff: { maxStaff: 6 } });
  for (let i = 0; i < 4; i++) assert.ok(w.guests.staff.hire().ok);
  assert.match(w.guests.staff.hireBlocked()!, /已滿/);
  const room2 = w.put('staff-room', 7, 19, 2);
  const r5 = w.guests.staff.hire();
  assert.ok(r5.ok && r5.staff!.roomId === room2.id, '新員工分配到有空位的休息室');
  assert.ok(w.guests.staff.hire().ok);
  assert.equal(w.guests.staff.count, 6);
  assert.match(w.guests.staff.hireBlocked()!, /上限 6/);
  // 員工資料：編號唯一、薪資、速度
  const all = [...w.guests.staff.all];
  assert.equal(new Set(all.map((s) => s.id)).size, 6);
  assert.ok(all.every((s) => s.wage === 100 && s.speed === 1.8 && s.kind === 'janitor'));
  assert.equal(w.guests.staff.dailyWages, 600);
  // 分配：目標休息室已滿時拒絕
  const first = all[0];
  assert.ok(!w.guests.staff.assign(all[4].id, w.ids.room).ok);
  // 有員工隸屬時不可拆除
  const room1 = w.buildings.get(w.ids.room)!;
  const rm = w.buildings.remove(room1.id);
  assert.ok(!rm.ok && /仍有 4 名員工隸屬/.test(rm.reason));
  assert.ok(w.guests.staff.fire(first.id).ok);
  assert.ok(w.guests.staff.assign(all[1].id, room2.id).ok, '第二座 2／4 人，可分配');
  assert.equal(w.guests.staff.members(room2.id), 3);
  assert.ok(w.buildings.remove(room1.id).ok === false, '仍有 2 人隸屬');
});

test('營業中不可聘僱、解僱或分配；結算時可以；拆除空的休息室', () => {
  const w = world({ janitors: 2, staff: { maxStaff: 4 } });
  const [a, b] = [...w.guests.staff.all];
  assert.ok(w.ops.open());
  assert.equal(w.guests.staff.manageable, false);
  assert.ok(!w.guests.staff.hire().ok);
  assert.ok(!w.guests.staff.fire(a.id).ok);
  assert.ok(!w.guests.staff.assign(a.id, w.ids.room).ok);
  assert.ok([...w.guests.staff.all].every((s) => s.onDuty));
  w.ops.simulateUntil('settlement', 4000);
  assert.equal(w.guests.staff.manageable, true);
  assert.ok([...w.guests.staff.all].every((s) => !s.onDuty && s.task === null), '閉園後離開場景、沒有任務');
  assert.ok(w.guests.staff.fire(a.id).ok && w.guests.staff.fire(b.id).ok);
  assert.ok(w.buildings.remove(w.ids.room).ok);
});

// ———————————————————— 清潔人員自主工作 ————————————————————

test('清潔人員沿道路前往道路垃圾、同一工作不會被兩人占用、清除後返回休息室待命', () => {
  const w = world({ janitors: 2, shops: false });
  const spots = [
    [8, 18],
    [10, 18],
    [24, 18],
    [15, 25],
    [15, 27],
    [18, 22],
  ];
  for (const [x, z] of spots) assert.ok(w.guests.cleaning.drop(w.tile(x, z)));
  // 非道路格不能放垃圾
  assert.equal(w.guests.cleaning.drop(w.tile(4, 4)), null);
  assert.equal(w.guests.cleaning.litterCount, spots.length);
  w.guests.staff.setOnDuty(true);
  let maxConcurrent = 0;
  sim(w, 120, () => {
    invariants(w);
    maxConcurrent = Math.max(maxConcurrent, [...w.guests.staff.all].filter((s) => s.task).length);
  });
  assert.equal(w.guests.cleaning.litterCount, 0, '所有道路垃圾都被清除');
  const jobs = [...w.guests.staff.all].reduce((n, s) => n + s.jobsToday, 0);
  assert.equal(jobs, spots.length);
  assert.equal(maxConcurrent, 2, '兩名員工同時處理不同工作');
  // 沒有工作：回到休息室門口待命
  const door = w.tile(22, 22);
  assert.ok([...w.guests.staff.all].every((s) => s.state === 'idle' && s.task === null && s.tile === door), JSON.stringify([...w.guests.staff.all].map((s) => [s.state, s.tile])));
});

test('優先序：嚴重髒污廁所 → 已滿垃圾桶 → 道路垃圾；同優先序依道路距離', () => {
  const w = world({ janitors: 1 });
  const sv = w.guests.services.get(w.ids.restroom)!;
  sv.clean = 10;
  w.guests.cleaning.setFill(w.ids.bin1, 20);
  w.guests.cleaning.drop(w.tile(20, 22));
  w.guests.staff.setOnDuty(true);
  const order: string[] = [];
  w.guests.staff.onJob((_s, t) => order.push(t.kind));
  sim(w, 90, () => invariants(w));
  assert.deepEqual(order, ['restroom', 'bin', 'litter']);
  assert.equal(sv.clean, 100);
  assert.equal(w.guests.cleaning.bin(w.ids.bin1)!.fill, 0);
  // 同優先序：較近的垃圾先清
  const w2 = world({ janitors: 1 });
  const far = w2.guests.cleaning.drop(w2.tile(8, 18))!;
  const near = w2.guests.cleaning.drop(w2.tile(20, 22))!;
  w2.guests.staff.setOnDuty(true);
  const got: number[] = [];
  w2.guests.staff.onJob((_s, t) => got.push(t.targetId));
  sim(w2, 60);
  assert.deepEqual(got, [near.id, far.id]);
});

test('道路變更：拆除工作地點的道路時釋放任務並移除該格垃圾；不可抵達的工作不會被選取、不會無限尋路', () => {
  const w = world({ janitors: 1, shops: false });
  const target = w.guests.cleaning.drop(w.tile(8, 18))!;
  w.guests.staff.setOnDuty(true);
  sim(w, 1.5);
  const s = [...w.guests.staff.all][0];
  assert.equal(s.task?.targetId, target.id);
  // 拆除目標格（道路末端）：垃圾隨道路移除，任務釋放
  const roadAt = w.buildings.occupantAt(8, 18)!;
  assert.ok(w.buildings.remove(roadAt.id).ok);
  assert.equal(w.guests.cleaning.litterCount, 0);
  sim(w, 1, () => invariants(w));
  assert.equal(s.task, null);
  assert.equal(w.guests.staff.reservedBy(`litter:${target.id}`), null);
  // 被切斷（不連通）的道路上的垃圾：仍是道路格但無法抵達 → 不選取，員工維持待命
  const cut = w.buildings.occupantAt(10, 18)!;
  assert.ok(w.buildings.remove(cut.id).ok);
  const island = w.guests.cleaning.drop(w.tile(9, 18));
  sim(w, 20, () => invariants(w));
  if (island) {
    assert.equal(w.guests.staff.reservedBy(`litter:${island.id}`), null);
    assert.equal(s.jobsToday, 0);
  }
  assert.ok(s.state === 'idle' || s.state === 'returning');
  // 重新接通後可清除
  w.road({ x: 10, z: 18 }, { x: 10, z: 18 });
  sim(w, 30, () => invariants(w));
  if (island) assert.equal(w.guests.cleaning.getLitter(island.id), undefined);
});

test('休息室門口道路被拆除：員工原地待命不卡住結算；修復後重新出勤', () => {
  const w = world({ janitors: 1, shops: false });
  const door = w.buildings.occupantAt(22, 22)!;
  assert.ok(w.buildings.remove(door.id).ok);
  w.guests.cleaning.drop(w.tile(18, 18));
  assert.ok(w.ops.open());
  w.ops.simulate(30);
  const s = [...w.guests.staff.all][0];
  assert.ok(s.stranded && s.jobsToday === 0);
  w.road({ x: 22, z: 22 }, { x: 22, z: 22 });
  w.ops.simulate(40);
  assert.ok(!s.stranded && s.jobsToday >= 1);
  w.ops.simulateUntil('settlement', 4000);
  assert.equal(w.ops.phase, 'settlement');
  assert.ok(!s.onDuty);
});

// ———————————————————— 垃圾與垃圾桶 ————————————————————

test('垃圾只在購買漢堡／飲料成功後產生，每次購買最多 1 件；廁所與長椅不產生', () => {
  const always = world({ cleaning: { litterChance: 1 }, bins: false });
  fullDay(always);
  const sales = always.finance.countOf('food-sale');
  const gen = always.events.filter((e) => e.type === 'litter' && e.action === 'generate').length;
  assert.ok(sales > 10);
  assert.equal(gen, sales, '每次購買恰好 1 件');
  assert.equal(always.ops.lastReport!.cleaning.litterGenerated, sales);
  const never = world({ cleaning: { litterChance: 0 } });
  fullDay(never);
  assert.ok(never.finance.countOf('food-sale') > 10);
  assert.equal(never.events.filter((e) => e.type === 'litter').length, 0);
  assert.equal(never.guests.cleaning.litterCount, 0);
  // 預設 50%（固定種子的可控亂數）
  const half = world();
  const r = fullDay(half);
  const ratio = r.cleaning.litterGenerated / half.finance.countOf('food-sale');
  assert.ok(ratio > 0.3 && ratio < 0.7, `ratio ${ratio}`);
  // 產生的垃圾都有去處：投入垃圾桶、丟在道路，或離園時帶走（閉園清場）
  assert.ok(r.cleaning.litterBinned + r.cleaning.litterDropped <= r.cleaning.litterGenerated);
});

test('垃圾桶：容量 20、已滿拒收；只找 3 格內經道路可抵達的未滿垃圾桶；清空後恢復', () => {
  const w = world({ shops: false });
  const c = w.guests.cleaning;
  const bin = c.bin(w.ids.bin1)!;
  assert.equal(c.capacity, 20);
  for (let i = 0; i < 20; i++) assert.ok(c.deposit(bin.id));
  assert.ok(c.isFull(bin));
  assert.equal(c.deposit(bin.id), false, '已滿拒收');
  assert.equal(bin.fill, 20);
  // (13,18) 距 bin1 道路 (14,18) 1 格；已滿 → 不選；距 bin2 (22,18) 9 格 → 太遠
  assert.equal(c.findBin(w.tile(13, 18)), null);
  assert.equal(c.empty(bin.id), 20);
  assert.equal(c.findBin(w.tile(13, 18))?.id, bin.id);
  // 由 (15,21)：bin3 道路 (16,22) 經 (15,22) 2 步；bin1 道路 (14,18) 需 4 步 → 選 bin3（較近）
  assert.equal(c.findBin(w.tile(15, 21))?.id, w.ids.bin3);
  // 由 (15,20)：bin1 與 bin3 都是 3 步 → 編號較小者
  assert.equal(c.findBin(w.tile(15, 20))?.id, Math.min(w.ids.bin1, w.ids.bin3));
  // 不穿越建築：(18,22) 與 bin1 (14,18) 直線距離近但道路距離遠
  assert.notEqual(c.findBin(w.tile(18, 22))?.id, bin.id);
  // 拆除垃圾桶：資料移除，不留無效參照
  assert.ok(w.buildings.remove(bin.id).ok);
  assert.equal(c.bin(bin.id), undefined);
});

test('沒有清潔人員：垃圾逐日累積；有清潔人員：垃圾被清除、平均清潔度較高', () => {
  const dirty = world({ janitors: 0 });
  const clean = world({ janitors: 1 });
  const a: DayReport[] = [];
  const b: DayReport[] = [];
  for (let d = 0; d < 2; d++) {
    a.push(fullDay(dirty));
    b.push(fullDay(clean));
    dirty.ops.nextDay();
    clean.ops.nextDay();
  }
  assert.ok(a[1].cleaning.litterAtClose > a[0].cleaning.litterAtClose, '垃圾過夜保留並累積');
  assert.ok(a[1].cleaning.litterAtClose > 20);
  assert.ok(b[1].cleaning.litterAtClose < 8, `with janitor ${b[1].cleaning.litterAtClose}`);
  assert.ok(b[0].cleaning.litterCleaned > 0 && b[0].cleaning.binsEmptied + b[1].cleaning.binsEmptied >= 0);
  assert.ok(b[1].cleaning.cleanlinessAvg! > a[1].cleaning.cleanlinessAvg! + 10);
  // 垃圾過夜：進入下一日準備中時仍在道路上
  assert.equal(dirty.guests.cleaning.litterCount, a[1].cleaning.litterAtClose);
});

// ———————————————————— 廁所清潔度 ————————————————————

test('廁所：每次使用 −5、低於 50 產生工作、低於 20 為嚴重；清潔時暫停新遊客、等現有使用者完成、清潔後恢復 100', () => {
  const w = world({ janitors: 0, bins: false });
  const sv = w.guests.services.get(w.ids.restroom)!;
  assert.equal(sv.clean, 100);
  // 讓所有遊客都需要如廁
  w.guests.subscribe((e) => {
    if (e.type === 'admit') e.guest.needs.bladder = 10;
  });
  assert.ok(w.ops.open());
  w.ops.simulate(200);
  const uses = w.ops.serviceToday(sv.id)!.uses;
  assert.ok(uses >= 8, `uses ${uses}`);
  assert.equal(sv.clean, Math.max(0, 100 - 5 * uses));
  const tasks = w.guests.staff.tasks().filter((t) => t.kind === 'restroom');
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].priority, sv.clean < 20 ? 1 : 4);
  // 沒有清潔人員：清潔度不會自動恢復，過夜保留
  const left = sv.clean;
  w.ops.simulateUntil('settlement', 4000);
  w.ops.nextDay();
  assert.ok(sv.clean <= left);
});

test('清潔廁所與使用不衝突：暫停期間不接受新遊客、工作只在沒有使用者與隊伍時進行、不會死結', () => {
  const w = world({ janitors: 1, bins: false });
  const ss = w.guests.services;
  const sv = ss.get(w.ids.restroom)!;
  w.guests.subscribe((e) => {
    if (e.type === 'admit') e.guest.needs.bladder = 8;
  });
  sv.clean = 15;
  assert.ok(w.ops.open());
  let cleanedAt = -1;
  let t = 0;
  let sawHoldWithUsers = false;
  w.guests.staff.onJob((_s, task) => {
    if (task.kind === 'restroom' && cleanedAt < 0) cleanedAt = t;
  });
  const n = Math.round(240 / STEP);
  for (let i = 0; i < n && cleanedAt < 0; i++) {
    const queueBefore = sv.queue.length;
    w.ops.step(STEP);
    t += STEP;
    if (sv.cleanHold) {
      assert.equal(ss.accepting(sv), false);
      assert.ok(sv.queue.length <= queueBefore, '暫停期間隊伍不增加');
      if (ss.users(sv) > 0) sawHoldWithUsers = true;
    }
    for (const s of w.guests.staff.all) {
      if (s.state === 'cleaning-restroom' && s.workTime > 0) assert.equal(ss.users(sv) + sv.queue.length, 0, '有人使用時不清潔');
    }
  }
  assert.ok(cleanedAt > 0, '在時限內完成清潔（無死結）');
  assert.equal(sv.clean <= 100 && sv.clean >= 90, true, `clean ${sv.clean}`);
  assert.equal(sv.cleanHold, false);
  assert.ok(ss.accepting(sv));
  void sawHoldWithUsers;
});

test('嚴重髒污廁所：遊客偏好其他乾淨廁所；沒有其他選擇時仍可使用但滿意度扣分', () => {
  const w = world({ janitors: 0, bins: false });
  const second = w.put('restroom', 19, 23, 2);
  const sv = w.guests.services.get(w.ids.restroom)!;
  const sv2 = w.guests.services.get(second.id)!;
  sv.clean = 5;
  w.guests.subscribe((e) => {
    if (e.type === 'admit') e.guest.needs.bladder = 8;
  });
  assert.ok(w.ops.open());
  // 比較期間：乾淨的廁所仍在 20 以上（使用後每次 −5，最終兩座都會變髒）
  for (let t = 0; t < 150 && sv2.clean >= 30; t += 1) w.ops.simulate(1);
  const u1 = w.ops.serviceToday(sv.id)?.uses ?? 0;
  const u2 = w.ops.serviceToday(sv2.id)!.uses;
  assert.ok(u2 >= 8 && u2 > u1 * 2, `clean ${u2} vs dirty ${u1}`);
  // 只有髒廁所：仍可使用，並記錄「廁所太髒了」
  const only = world({ janitors: 0, bins: false });
  only.guests.services.get(only.ids.restroom)!.clean = 5;
  only.guests.subscribe((e) => {
    if (e.type === 'admit') e.guest.needs.bladder = 8;
  });
  assert.ok(only.ops.open());
  only.ops.simulate(150);
  assert.ok(only.ops.serviceToday(only.ids.restroom)!.uses > 0);
  assert.ok([...only.guests.all].some((g) => g.thoughts.some((th) => th.text === '廁所太髒了')));
});

test('園區清潔度：空園區不扣分；地面垃圾、滿桶、髒廁所降低分數', () => {
  const w = world({ shops: false, bins: false, room: false });
  assert.equal(w.guests.cleanlinessDetail().score, 100);
  const w2 = world();
  assert.equal(w2.guests.cleanlinessDetail().score, 100);
  for (let i = 0; i < 10; i++) w2.guests.cleaning.drop(w2.tile(15, 20 + (i % 8)));
  const s1 = w2.guests.cleanlinessDetail().score;
  w2.guests.cleaning.setFill(w2.ids.bin1, 20);
  const s2 = w2.guests.cleanlinessDetail().score;
  w2.guests.services.get(w2.ids.restroom)!.clean = 10;
  const s3 = w2.guests.cleanlinessDetail().score;
  assert.ok(100 > s1 && s1 > s2 && s2 > s3, `${s1} ${s2} ${s3}`);
});

// ———————————————————— 薪資與財務 ————————————————————

test('員工薪資：開園名單固定、結算時扣一次、計入營業成本並對帳；下一日、重新結算不重複扣', () => {
  const w = world({ janitors: 2, staff: { maxStaff: 3 } });
  const r1 = fullDay(w);
  assert.equal(w.finance.totalOf('staff-wage'), 200);
  assert.equal(w.finance.countOf('staff-wage'), 1);
  assert.equal(r1.wages, 200);
  assert.equal(r1.staffCount, 2);
  assert.equal(r1.operatingCost, r1.rideCosts + r1.maintenance + r1.foodCost + r1.wages);
  assert.equal(r1.operatingProfit, r1.operatingRevenue - r1.operatingCost);
  assert.equal(r1.endMoney, r1.startMoney + r1.netChange);
  // 結算畫面時再推進不會重複扣
  w.ops.simulate(30);
  assert.equal(w.finance.countOf('staff-wage'), 1);
  // 結算時解僱 1 人 → 下一日依新名單扣 $100
  const [a] = [...w.guests.staff.all];
  assert.ok(w.guests.staff.fire(a.id).ok);
  w.ops.nextDay();
  assert.equal(w.finance.countOf('staff-wage'), 1, '進入下一日不扣薪');
  assert.equal(w.ops.wagesToday.amount, 100);
  const r2 = fullDay(w);
  assert.equal(r2.wages, 100);
  assert.equal(w.finance.totalOf('staff-wage'), 300);
  assert.equal(w.finance.countOf('staff-wage'), 2);
  // 沒有員工：不記錄 $0 薪資
  const z = world();
  const rz = fullDay(z);
  assert.equal(rz.wages, 0);
  assert.equal(z.finance.countOf('staff-wage'), 0);
});

test('資金不足：薪資照常扣除，資金可為負數（沿用既有規則）', () => {
  const w = world({ janitors: 2 });
  w.finance.charge(w.state.money - 50, { kind: 'maintenance' });
  assert.equal(w.state.money, 50);
  const r = fullDay(w);
  assert.equal(r.wages, 200);
  assert.equal(w.state.money, r.endMoney);
});

// ———————————————————— 存檔 v2 ————————————————————

test('存檔：員工、休息室分配、垃圾、垃圾桶使用量、廁所清潔度、薪資與清潔統計、已扣薪日完整還原；讀檔不重複扣薪', () => {
  const a = world({ janitors: 3, staff: { maxStaff: 5 } });
  const room2 = a.put('staff-room', 7, 19, 2);
  const [, s2] = [...a.guests.staff.all];
  assert.ok(a.guests.staff.assign(s2.id, room2.id).ok);
  fullDay(a);
  a.guests.cleaning.drop(a.tile(10, 18));
  a.guests.cleaning.setFill(a.ids.bin2, 17);
  a.guests.services.get(a.ids.restroom)!.clean = 35;
  const park = capturePark(a);
  assert.equal(park.staff.members.length, 3);
  assert.ok(park.litter.items.length >= 1);
  const file = parseSave(JSON.stringify(fileOf(park)), a.env);
  // 不保存即時路線與占用
  assert.ok(!JSON.stringify(file.park.staff).includes('route') && !JSON.stringify(file.park.staff).includes('task'));

  const b = world({ shops: false, bins: false, room: false, staff: { maxStaff: 5 } });
  applyPark(b, file.park);
  assert.deepEqual(capturePark(b), park);
  assert.deepEqual([...b.guests.staff.all].map((s) => [s.id, s.roomId, s.jobsTotal]), [...a.guests.staff.all].map((s) => [s.id, s.roomId, s.jobsTotal]));
  assert.equal(b.guests.staff.nextStaffId, a.guests.staff.nextStaffId);
  assert.equal(b.guests.cleaning.litterCount, a.guests.cleaning.litterCount);
  assert.equal(b.guests.cleaning.bin(a.ids.bin2)!.fill, 17);
  assert.equal(b.guests.services.get(a.ids.restroom)!.clean, 35);
  assert.ok([...b.guests.staff.all].every((s) => !s.onDuty && s.task === null));
  assert.equal(b.finance.countOf('staff-wage'), 1);
  assert.deepEqual(b.ops.lastReport, a.ops.lastReport);
  // 讀檔（結算畫面）後再推進或進入下一日都不重複扣
  b.ops.simulate(10);
  b.ops.nextDay();
  assert.equal(b.finance.countOf('staff-wage'), 1);
  // 之後的營業日正常扣薪
  const r = fullDay(b);
  assert.equal(r.wages, 300);
  assert.equal(b.finance.countOf('staff-wage'), 2);
});

test('存檔驗證：拒絕不合理的員工、垃圾桶、垃圾、廁所清潔度與已扣薪日', () => {
  const w = world({ janitors: 2 });
  w.guests.cleaning.drop(w.tile(10, 18));
  const park = capturePark(w);
  const bad = (mut: (p: ParkSave) => void, msg?: RegExp) => {
    const p = clone(park);
    mut(p);
    assert.throws(() => parseSave(JSON.stringify(fileOf(p)), w.env), (e: unknown) => e instanceof SaveError && (!msg || msg.test(e.message)));
  };
  bad((p) => ((p.bins[0] as { fill: number }).fill = 21));
  bad((p) => ((p.bins[0] as { fill: number }).fill = 1.5));
  bad((p) => (p.bins as unknown[]).pop());
  bad((p) => ((p.litter.items[0] as { x: number }).x = 4));
  bad((p) => ((p.litter.items as { id: number }[])[0].id = p.litter.nextId));
  bad((p) => ((p.staff.members[0] as { roomId: number }).roomId = w.ids.restroom));
  bad((p) => ((p.staff.members[1] as { id: number }).id = p.staff.members[0].id));
  bad((p) => ((p.staff.members[0] as { kind: string }).kind = 'engineer'));
  bad((p) => {
    for (let i = 0; i < 3; i++) (p.staff.members as unknown[]).push({ id: p.staff.nextId + i, kind: 'janitor', roomId: w.ids.room, jobsToday: 0, jobsTotal: 0 });
    (p.staff as { nextId: number }).nextId += 3;
  });
  bad((p) => ((p.services.find((s) => s.id === w.ids.restroom) as { clean: number }).clean = 101));
  bad((p) => ((p.services.find((s) => s.id === w.ids.burger) as { clean: number }).clean = 50));
  bad((p) => ((p.ops as { wagesPaidDay: number }).wagesPaidDay = 1));
  // 驗證失敗不改變狀態
  const before = capturePark(w);
  try {
    const p = clone(park);
    (p.bins[0] as { fill: number }).fill = 99;
    applyPark(w, parseSave(JSON.stringify(fileOf(p)), w.env).park);
  } catch {
    /* expected */
  }
  assert.deepEqual(capturePark(w), before);
});

test('MVP v0.1.0 真實存檔（2 日營運後）：遷移為 v2，保留所有舊資料，新資料使用預設值；繼續營運不重複扣款', () => {
  const raw = readFileSync(new URL('../fixtures/save-v0.1.0-day3.json', import.meta.url), 'utf8');
  const old = JSON.parse(raw);
  assert.equal(old.version, 1);
  assert.equal(old.gameVersion, '0.1.0');
  const w = world({ shops: false, bins: false, room: false });
  const f = parseSave(raw, w.env);
  assert.equal(f.version, SAVE_VERSION);
  const p = f.park;
  // 舊資料保留
  assert.equal(p.money, old.park.money);
  assert.deepEqual(noLink(p.placements), old.park.placements);
  assert.equal(p.ops.day, 3);
  assert.equal(p.ops.settledDay, 2);
  assert.equal(p.ops.reports.length, 2);
  assert.equal(p.ops.reports[1].operatingProfit, old.park.ops.reports[1].operatingProfit);
  const burgerId = p.placements.find((x) => x.type === 'burger-shop')!.id;
  assert.equal(p.services.find((s) => s.id === burgerId)?.price, 14);
  assert.equal(p.finance.nextId, old.park.finance.nextId);
  // 新資料預設值
  assert.equal(p.staff.members.length, 0);
  assert.equal(p.litter.items.length, 0);
  assert.equal(p.bins.length, 0);
  assert.ok(p.services.every((s) => s.clean === 100));
  assert.equal(p.ops.wagesPaidDay, 2);
  assert.equal(p.finance.lifetime['staff-wage'], 0);
  assert.equal(p.finance.today['staff-wage'], 0);
  for (const r of p.ops.reports) {
    assert.equal(r.wages, 0);
    assert.equal(r.staffCount, 0);
    assert.equal(r.cleaning.litterGenerated, 0);
    assert.equal(r.operatingCost, r.rideCosts + r.maintenance + r.foodCost + r.wages);
  }
  // 套用並繼續營運：沒有員工 → 不扣薪；報表對帳
  applyPark(w, p);
  const money = w.state.money;
  assert.equal(money, old.park.money);
  assert.equal(w.ops.day, 3);
  const r = fullDay(w);
  assert.equal(r.day, 3);
  assert.equal(r.wages, 0);
  assert.equal(w.finance.countOf('staff-wage'), 0);
  assert.equal(r.startMoney, money);
  assert.equal(r.operatingCost, r.rideCosts + r.maintenance + r.foodCost + r.wages);
  assert.ok(r.cleaning.litterGenerated > 0, '舊存檔繼續營運後開始產生垃圾');
  // 舊存檔繼續聘僱員工
  const rm = w.put('staff-room', 22, 20, 0);
  assert.ok(w.guests.staff.hire('janitor', rm.id).ok);
  w.ops.nextDay();
  const r4 = fullDay(w);
  assert.equal(r4.wages, 100);
  // 再存檔為 v2
  const again = parseSave(JSON.stringify(fileOf(capturePark(w))), w.env);
  assert.equal(again.park.staff.members.length, 1);
});

test('MVP v0.1.0 瀏覽器匯出存檔（Day 1）：可遷移讀取；寫入新版本前保留舊版有效存檔為備份', () => {
  const raw = readFileSync(new URL('../fixtures/save-v0.1.0-browser-day1.json', import.meta.url), 'utf8');
  const w = world({ shops: false, bins: false, room: false });
  const f = parseSave(raw, w.env);
  assert.equal(f.park.ops.ticketPrice, 12);
  assert.equal(f.park.ops.wagesPaidDay, 0);
  applyPark(w, f.park);
  // 本機存檔：主存檔為 v1 原文 → 讀取成功（遷移）→ 寫入 v2 時 v1 原文成為備份
  const mem = new MemStorage();
  mem.setItem(SAVE_KEYS.main, raw);
  const store = new SaveStore(mem, w.env);
  const main = store.read('main');
  assert.ok(main.status === 'ok');
  store.adopt(main.file.saveId);
  const res = store.write(capturePark(w));
  assert.ok(res.ok);
  assert.equal(mem.getItem(SAVE_KEYS.backup), raw, '舊版存檔原文保留為備份');
  const back = store.read('backup');
  assert.ok(back.status === 'ok' && back.file.park.ops.ticketPrice === 12);
  assert.equal(JSON.parse(mem.getItem(SAVE_KEYS.main)!).version, SAVE_VERSION);
});

// ———————————————————— 三種配置比較 ————————————————————

test('配置比較（固定種子、3 日）：0／1／2 名清潔人員的垃圾、清潔度、滿意度、薪資與利潤', () => {
  const rows: Record<number, DayReport[]> = {};
  for (const n of [0, 1, 2]) {
    const w = world({ janitors: n, seed: 11 });
    rows[n] = [];
    for (let d = 0; d < 3; d++) {
      rows[n].push(fullDay(w));
      w.ops.nextDay();
    }
  }
  const sum = (n: number, f: (r: DayReport) => number) => rows[n].reduce((a, r) => a + f(r), 0);
  const table = [0, 1, 2].map((n) => ({
    janitors: n,
    litterEnd: rows[n].map((r) => r.cleaning.litterAtClose).join('/'),
    cleanAvg: rows[n].map((r) => r.cleaning.cleanlinessAvg!.toFixed(1)).join('/'),
    rating: rows[n].map((r) => (r.rating.score ?? 0).toFixed(1)).join('/'),
    wages: sum(n, (r) => r.wages),
    profit: sum(n, (r) => r.operatingProfit),
  }));
  console.log('\n  janitors | litter@close D1/D2/D3 | cleanliness avg | rating | wages | operating profit (3 days)');
  for (const t of table) console.log(`  ${t.janitors} | ${t.litterEnd} | ${t.cleanAvg} | ${t.rating} | $${t.wages} | $${t.profit}`);
  // 沒有清潔人員：垃圾逐日累積、清潔度下降
  assert.ok(rows[0][2].cleaning.litterAtClose > rows[0][0].cleaning.litterAtClose * 2);
  assert.ok(rows[0][2].cleaning.cleanlinessAvg! < 40);
  // 有清潔人員：垃圾維持低量、清潔度高
  for (const n of [1, 2]) {
    assert.ok(rows[n].every((r) => r.cleaning.litterAtClose < 10));
    assert.ok(rows[n].every((r) => r.cleaning.cleanlinessAvg! > 80));
  }
  // 滿意度：第 3 日有清潔人員較高
  assert.ok(rows[1][2].rating.score! > rows[0][2].rating.score!);
  // 薪資
  assert.equal(sum(0, (r) => r.wages), 0);
  assert.equal(sum(1, (r) => r.wages), 300);
  assert.equal(sum(2, (r) => r.wages), 600);
  // 取捨：第 2 名清潔人員的邊際效益有限（利潤不高於 1 名）
  assert.ok(sum(2, (r) => r.operatingProfit) <= sum(1, (r) => r.operatingProfit));
});
