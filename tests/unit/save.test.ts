import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createInitialPark } from '../../src/map/parkLayout.ts';
import { GameState, STARTING_MONEY } from '../../src/state/GameState.ts';
import { getFacility } from '../../src/build/catalog.ts';
import type { Rotation } from '../../src/build/footprint.ts';
import { ParkBuildings } from '../../src/build/ParkBuildings.ts';
import { RoadNetwork } from '../../src/build/RoadNetwork.ts';
import { GuestManager } from '../../src/guests/GuestManager.ts';
import { DEFAULT_GUEST_CONFIG } from '../../src/guests/guestConfig.ts';
import { Finance, FINANCE_KINDS } from '../../src/economy/Finance.ts';
import { GameClock, ParkOps } from '../../src/economy/ParkOps.ts';
import { ECONOMY } from '../../src/economy/economyConfig.ts';
import { applyPark, capturePark } from '../../src/save/parkSave.ts';
import { migrate, newPark, parseSave, SAVE_FORMAT, SAVE_VERSION, SaveError, validateSave, type ParkSave, type SaveFile } from '../../src/save/saveFormat.ts';
import { SAVE_KEYS, SaveStore, type StorageLike } from '../../src/save/SaveStore.ts';

/**
 * M06-B：存檔格式、驗證、還原與本機存檔（主存檔＋備份、多分頁衝突、匯入匯出）。
 * 測試園區與 services.test 相同（固定種子、固定步長）。
 */
const STEP = DEFAULT_GUEST_CONFIG.fixedStep;
type XZ = { x: number; z: number };

function core(seed = 11) {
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
  const env = { map: layout.map, entrance: layout.entrance };
  return { layout, env, state, clock, finance, buildings, network, guests, ops };
}
type Core = ReturnType<typeof core>;

/** 建造測試園區：道路、3 座遊樂設施、漢堡店、飲料店、廁所、2 張長椅、1 棵樹 */
function build(c: Core) {
  const path = getFacility('stone-path');
  const road = (a: XZ, b: XZ) => assert.ok(c.buildings.buildPath(path, a, b).ok);
  const put = (id: string, x: number, z: number, rot: Rotation = 0) => {
    const r = c.buildings.place(getFacility(id), x, z, rot);
    assert.ok(r.ok, `place ${id}`);
    return r.ok ? r.placement.id : -1;
  };
  road({ x: 15, z: 29 }, { x: 15, z: 18 });
  road({ x: 8, z: 18 }, { x: 24, z: 18 });
  road({ x: 15, z: 22 }, { x: 22, z: 22 });
  const ids = {
    carousel: put('carousel', 16, 14),
    wheel: put('ferris-wheel', 8, 15),
    ship: put('pirate-ship', 20, 15),
    burger: put('burger-shop', 12, 19, 2),
    drink: put('drink-shop', 17, 19, 2),
    restroom: put('restroom', 20, 20, 0),
    bench: put('bench', 9, 19, 2),
    bench2: put('bench', 17, 23, 2),
    tree: put('park-tree', 4, 4),
  };
  return ids;
}

function fullDay(c: Core) {
  assert.ok(c.ops.open());
  c.ops.simulateUntil('settlement', 2000);
  assert.equal(c.ops.phase, 'settlement');
}

const fileOf = (park: ParkSave, over: Partial<SaveFile> = {}): SaveFile => ({ format: SAVE_FORMAT, version: SAVE_VERSION, gameVersion: '0.1.0', savedAt: new Date(0).toISOString(), revision: 1, saveId: 'test', park, ...over });
const roundTrip = (c: Core): SaveFile => parseSave(JSON.stringify(fileOf(capturePark(c))), c.env);
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

function placements(c: Core) {
  return [...c.buildings.all].map((p) => ({ id: p.id, def: p.def.id, x: p.x, z: p.z, rot: p.rot, paid: p.paid })).sort((a, b) => a.id - b.id);
}

/** 記憶體 localStorage（可模擬容量上限與限制） */
class MemStorage implements StorageLike {
  readonly map = new Map<string, string>();
  quota = Infinity;
  broken = false;
  getItem(k: string) {
    if (this.broken) throw new DOMException('denied', 'SecurityError');
    return this.map.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    if (this.broken) throw new DOMException('denied', 'SecurityError');
    let used = 0;
    for (const [key, val] of this.map) if (key !== k) used += val.length;
    if (used + v.length > this.quota) throw new DOMException('full', 'QuotaExceededError');
    this.map.set(k, v);
  }
  removeItem(k: string) {
    this.map.delete(k);
  }
}

test('新遊戲：$50,000、空地、Day 1 準備中、沒有交易與報表；可取代既有遊戲', () => {
  const c = core();
  build(c);
  fullDay(c);
  applyPark(c, newPark(c.env, 123));
  assert.equal(c.state.money, STARTING_MONEY);
  assert.equal(c.state.current.day, 1);
  assert.equal(c.buildings.count, 0);
  assert.equal([...c.guests.rides.all].length, 0);
  assert.equal([...c.guests.services.all].length, 0);
  assert.equal(c.ops.phase, 'preparing');
  assert.equal(c.ops.day, 1);
  assert.equal(c.ops.history.length, 0);
  assert.equal(c.finance.count, 0);
  assert.equal(c.finance.entries.length, 0);
  assert.equal(c.ops.ticketPrice, ECONOMY.ticketPrice);
  assert.equal(c.guests.count, 0);
  // 新遊戲可以正常建造（設施編號從 1 開始）
  const r = c.buildings.place(getFacility('stone-path'), 15, 29, 0);
  assert.ok(r.ok && r.placement.id === 1);
});

test('建造與定價後存檔／讀檔：建築、道路、旋轉、建造費、價格、開放設定、資金與交易完整還原，不重複扣款', () => {
  const a = core();
  const ids = build(a);
  a.buildings.move(ids.tree, 6, 6, 1);
  a.ops.setTicketPrice(14);
  a.ops.setRidePrice(ids.carousel, 7);
  a.ops.setServicePrice(ids.burger, 15);
  a.guests.setRideOpen(ids.ship, false);
  a.guests.setServiceOpen(ids.drink, false);
  const file = roundTrip(a);
  const b = core(99);
  applyPark(b, file.park);
  assert.deepEqual(placements(b), placements(a));
  assert.equal(b.state.money, a.state.money);
  assert.equal(b.finance.count, a.finance.count, '讀檔不產生交易');
  assert.equal(b.finance.totalOf('build'), a.finance.totalOf('build'));
  assert.equal(b.ops.ticketPrice, 14);
  assert.equal(b.guests.rides.get(ids.carousel)!.price, 7);
  assert.equal(b.guests.rides.get(ids.ship)!.open, false);
  assert.equal(b.guests.services.get(ids.burger)!.price, 15);
  assert.equal(b.guests.services.get(ids.drink)!.open, false);
  // 道路連通與占用由建築資料重建
  for (const id of Object.values(ids)) {
    const p = b.buildings.get(id)!;
    assert.equal(b.network.isFacilityConnected(p), a.network.isFacilityConnected(a.buildings.get(id)!), `連通 #${id}`);
  }
  assert.equal(b.buildings.occupantAt(16, 14)?.id, ids.carousel);
  assert.equal(b.buildings.occupantAt(15, 29)?.def.id, 'stone-path');
  assert.equal(b.guests.rides.get(ids.carousel)!.connected, true);
  // 拆除退款依原始建造費（讀檔後只退款一次）
  const before = b.state.money;
  const rm = b.buildings.remove(ids.tree);
  assert.ok(rm.ok);
  assert.equal(b.state.money - before, Math.floor(getFacility('park-tree').cost * 0.5));
  // 下一個設施編號延續
  const r = b.buildings.place(getFacility('park-tree'), 2, 2, 0);
  assert.ok(r.ok && r.placement.id === a.buildings.nextPlacementId);
});

test('結算後存檔：讀檔不重複結算、不重複扣維護費；報表、評價與累計統計延續；之後的交易歸入下一日', () => {
  const a = core();
  const ids = build(a);
  fullDay(a);
  const day1 = a.ops.lastReport!;
  assert.ok(day1.admissions > 20);
  const file = roundTrip(a);
  assert.equal(file.park.ops.phase, 'settlement');
  assert.equal(file.park.ops.settledDay, 1);

  const b = core(5);
  applyPark(b, file.park);
  assert.equal(b.ops.phase, 'settlement');
  assert.equal(b.state.money, a.state.money);
  assert.equal(b.finance.countOf('maintenance'), 1);
  // 結算階段推進模擬不會再次結算
  b.ops.simulate(10);
  assert.equal(b.finance.countOf('maintenance'), 1);
  assert.equal(b.ops.history.length, 1);
  assert.deepEqual(b.ops.lastReport, day1);
  assert.deepEqual(b.ops.rating, day1.rating);
  assert.deepEqual(b.ops.complaints(), [...day1.complaints]);
  // 遊樂設施與商店的累計統計
  for (const id of [ids.carousel, ids.wheel, ids.ship]) {
    const ra = a.guests.rides.get(id)!;
    const rb = b.guests.rides.get(id)!;
    assert.deepEqual([rb.served, rb.revenue, rb.runs, rb.cost], [ra.served, ra.revenue, ra.runs, ra.cost]);
  }
  const sa = a.guests.services.get(ids.burger)!;
  const sb = b.guests.services.get(ids.burger)!;
  assert.deepEqual([sb.uses, sb.revenue, sb.cost], [sa.uses, sa.revenue, sa.cost]);
  // 結算後建造：歸入 Day 2，Day 1 報表不變
  const r = b.buildings.place(getFacility('park-tree'), 2, 2, 0);
  assert.ok(r.ok);
  assert.equal(b.finance.entries.at(-1)!.day, 2);
  assert.deepEqual(b.ops.lastReport, day1);
  // 下一日 → 營業 → 結算：每日只扣一次維護費
  assert.ok(b.ops.nextDay());
  fullDay(b);
  assert.equal(b.finance.countOf('maintenance'), 2);
  assert.equal(b.ops.history.length, 2);
  assert.equal(b.ops.history[1]!.day, 2);
  assert.equal(b.ops.history[1]!.buildSpend, getFacility('park-tree').cost);
  assert.equal(b.ops.history[1]!.startMoney, day1.endMoney);
  assert.equal(b.ops.history[1]!.endMoney, b.state.money);
  // 對帳
  assert.equal(STARTING_MONEY + b.finance.net, b.state.money);
});

test('讀檔還原亂數狀態：從同一份存檔繼續的兩個遊戲產生完全相同的下一日', () => {
  const a = core();
  build(a);
  fullDay(a);
  a.ops.nextDay();
  const file = roundTrip(a);
  const run = () => {
    const c = core(Math.floor(Math.random() * 1e6));
    applyPark(c, clone(file.park));
    fullDay(c);
    return { money: c.state.money, report: c.ops.lastReport, count: c.finance.count };
  };
  const x = run();
  const y = run();
  assert.deepEqual(x, y);
  assert.ok(x.report!.admissions > 20);
});

test('財務：交易編號延續；超過 400 筆最近紀錄上限時，今日與累計金額仍正確', () => {
  const a = core();
  build(a);
  // 大量建造與拆除（產生超過 400 筆交易）
  const tree = getFacility('stone-path');
  for (let i = 0; i < 230; i++) {
    const r = a.buildings.place(tree, 1, 1, 0);
    assert.ok(r.ok);
    assert.ok(a.buildings.remove(r.placement.id).ok);
  }
  assert.ok(a.finance.count > 400);
  assert.equal(a.finance.entries.length, 400);
  const file = roundTrip(a);
  const b = core();
  applyPark(b, file.park);
  assert.equal(b.finance.count, a.finance.count);
  assert.equal(b.finance.entries.length, 400);
  assert.deepEqual(b.finance.entries, a.finance.entries);
  for (const k of FINANCE_KINDS) {
    assert.equal(b.finance.totalOf(k), a.finance.totalOf(k), k);
    assert.equal(b.finance.todayTotals[k], a.finance.todayTotals[k], k);
    assert.equal(b.finance.todayCounts[k], a.finance.todayCounts[k], k);
  }
  b.buildings.place(tree, 1, 1, 0);
  assert.equal(b.finance.entries.at(-1)!.id, a.finance.count + 1);
  // 營業並結算：今日報表的建造支出為全部（含已淘汰的舊紀錄）
  fullDay(b);
  const rep = b.ops.lastReport!;
  assert.equal(rep.buildSpend, a.finance.todayTotals.build + tree.cost);
  assert.equal(rep.refunds, a.finance.todayTotals.refund);
});

test('驗證：拒絕損毀 JSON、不支援的版本、缺欄位、非有限數字、錯誤座標／旋轉／重疊／入口、未知設施、重複編號與不一致的財務或結算狀態', () => {
  const a = core();
  const ids = build(a);
  fullDay(a);
  a.ops.nextDay();
  const good = fileOf(capturePark(a));
  const env = a.env;
  assert.doesNotThrow(() => validateSave(clone(good), env));
  const expectErr = (mut: (f: any) => void, code: SaveError['code'], label: string) => {
    const f = clone(good) as any;
    mut(f);
    assert.throws(
      () => parseSave(JSON.stringify(f), env),
      (e: unknown) => e instanceof SaveError && e.code === code,
      label,
    );
  };
  assert.throws(() => parseSave('{"format":"tiny-park', env), (e: unknown) => e instanceof SaveError && e.code === 'corrupt');
  assert.throws(() => parseSave('[]', env), (e: unknown) => e instanceof SaveError && e.code === 'invalid');
  expectErr((f) => (f.version = SAVE_VERSION + 1), 'unsupported', '較新版本');
  expectErr((f) => (f.version = 0), 'unsupported', '沒有遷移的舊版本');
  expectErr((f) => (f.format = 'other'), 'invalid', '格式');
  expectErr((f) => delete f.park.money, 'invalid', '缺少資金');
  expectErr((f) => delete f.park.finance, 'invalid', '缺少財務');
  expectErr((f) => (f.park.money = 'lots'), 'invalid', '字串資金');
  expectErr((f) => (f.park.money = null), 'invalid', 'null 資金');
  expectErr((f) => (f.park.money += 1), 'invalid', '資金與財務不一致');
  expectErr((f) => (f.park.land.width = 32), 'invalid', '地圖範圍不符');
  expectErr((f) => (f.park.land.owned = [9, 10, 13]), 'invalid', '缺少初始地塊');
  expectErr((f) => (f.park.land.owned = [9, 10, 13, 14, 0]), 'invalid', '不相連的地塊');
  expectErr((f) => (f.park.land.mapVersion = 1), 'invalid', '地圖設定版本'); // M11 起為 2（v1 只能經遷移讀入）
  expectErr((f) => (f.park.land.mapVersion = 3), 'invalid', '地圖設定版本');
  expectErr((f) => (f.park.placements[0].x = 64), 'invalid', '超出範圍'); // M11 起最大地圖 x −32..63
  expectErr((f) => (f.park.placements[0].x = 1.5), 'invalid', '非整數座標');
  expectErr((f) => (f.park.placements[0].rot = 4), 'invalid', '旋轉');
  expectErr((f) => (f.park.placements[0].type = 'ufo'), 'invalid', '未知設施');
  expectErr((f) => (f.park.placements[1].id = f.park.placements[0].id), 'invalid', '重複編號');
  expectErr((f) => (f.park.placements[0].id = f.park.nextFacilityId), 'invalid', '編號超過 nextId');
  expectErr((f) => {
    const p = f.park.placements.find((x: any) => x.id === ids.tree);
    p.x = 16;
    p.z = 14;
  }, 'invalid', '與旋轉木馬重疊');
  expectErr((f) => {
    const p = f.park.placements.find((x: any) => x.id === ids.tree);
    p.x = 15;
    p.z = 30;
  }, 'invalid', '入口上');
  expectErr((f) => {
    const p = f.park.placements.find((x: any) => x.id === ids.tree);
    p.x = 16;
    p.z = 29;
  }, 'invalid', '入口通道');
  expectErr((f) => (f.park.placements[0].paid = -5), 'invalid', '負的建造費');
  expectErr((f) => f.park.rides.pop(), 'invalid', '缺少設施設定');
  expectErr((f) => (f.park.rides[0].id = ids.tree), 'invalid', '設定對應到非遊樂設施');
  expectErr((f) => (f.park.rides[0].price = 101), 'invalid', '票價超出範圍');
  expectErr((f) => (f.park.services.find((s: any) => s.id === ids.restroom).price = 5), 'invalid', '免費設施收費');
  expectErr((f) => (f.park.ops.phase = 'open'), 'invalid', '營業中不可存檔');
  expectErr((f) => (f.park.ops.settledDay = f.park.ops.day), 'invalid', '準備中卻已結算今日');
  expectErr((f) => (f.park.ops.settledDay = 0), 'invalid', '已結算日不一致');
  expectErr((f) => (f.park.ops.minute = 700), 'invalid', '時間與階段');
  expectErr((f) => (f.park.ops.speed = 3), 'invalid', '速度');
  expectErr((f) => (f.park.ops.reports = []), 'invalid', '缺少報表');
  expectErr((f) => (f.park.ops.reports[0].admissions = 'x'), 'invalid', '報表欄位');
  expectErr((f) => (f.park.ops.startMoney += 10), 'invalid', '期初資金不一致');
  expectErr((f) => (f.park.finance.nextId += 1), 'invalid', '交易編號與筆數不一致');
  expectErr((f) => (f.park.finance.recent[3].id = f.park.finance.recent[2].id), 'invalid', '交易編號重複');
  expectErr((f) => (f.park.finance.recent[0].amount = -f.park.finance.recent[0].amount), 'invalid', '交易正負號');
  expectErr((f) => (f.park.finance.today.build = f.park.finance.lifetime.build + 1), 'invalid', '今日超過累計');
  expectErr((f) => (f.park.guests.rngState = -1), 'invalid', '亂數狀態');
  expectErr((f) => (f.savedAt = 'yesterday'), 'invalid', '存檔時間');
  // 驗證失敗時不變更遊戲狀態（parse 在 apply 之前丟出）
  const money = a.state.money;
  const count = a.buildings.count;
  const bad = clone(good) as any;
  bad.park.placements[0].x = 99;
  assert.throws(() => applyPark(a, parseSave(JSON.stringify(bad), env).park));
  assert.equal(a.state.money, money);
  assert.equal(a.buildings.count, count);
});

test('版本遷移機制：依序套用遷移函式，缺少遷移或較新版本時拒絕', () => {
  const table = {
    0: (d: Record<string, unknown>) => ({ ...d, a: 1 }),
    1: (d: Record<string, unknown>) => ({ ...d, b: (d.a as number) + 1 }),
  };
  const out = migrate({ format: SAVE_FORMAT, version: 0 }, table, 2);
  assert.deepEqual(out, { format: SAVE_FORMAT, version: 2, a: 1, b: 2 });
  assert.throws(() => migrate({ format: SAVE_FORMAT, version: 3 }, table, 2), (e: unknown) => e instanceof SaveError && e.code === 'unsupported');
  assert.throws(() => migrate({ format: SAVE_FORMAT, version: 0 }, {}, 2), (e: unknown) => e instanceof SaveError && e.code === 'unsupported');
  assert.equal(migrate({ format: SAVE_FORMAT, version: SAVE_VERSION }).version, SAVE_VERSION);
});

test('本機存檔：主存檔＋備份輪替、讀回驗證、損毀時由備份還原、容量不足與儲存受限不破壞既有存檔', () => {
  const c = core();
  build(c);
  const mem = new MemStorage();
  const store = new SaveStore(mem, c.env);
  assert.equal(store.read('main').status, 'empty');
  const w1 = store.write(capturePark(c));
  assert.ok(w1.ok);
  assert.equal(store.read('backup').status, 'empty');
  c.ops.setTicketPrice(20);
  const w2 = store.write(capturePark(c));
  assert.ok(w2.ok && w1.ok);
  const main = store.read('main');
  const backup = store.read('backup');
  assert.ok(main.status === 'ok' && backup.status === 'ok');
  assert.equal(main.file.park.ops.ticketPrice, 20);
  assert.equal(backup.file.park.ops.ticketPrice, ECONOMY.ticketPrice);
  assert.equal(main.file.revision, backup.file.revision + 1);
  assert.equal(main.file.saveId, store.knownSaveId);

  // 主存檔損毀 → 讀取回報錯誤，備份仍可用；確認後由備份還原
  mem.map.set(SAVE_KEYS.main, mem.map.get(SAVE_KEYS.main)!.slice(0, 200));
  const broken = store.read('main');
  assert.ok(broken.status === 'error' && broken.code === 'corrupt');
  // 存檔時不以損毀的主存檔覆蓋備份
  c.ops.setTicketPrice(25);
  const w3 = store.write(capturePark(c));
  assert.ok(w3.ok);
  const b3 = store.read('backup');
  assert.ok(b3.status === 'ok' && b3.file.park.ops.ticketPrice === ECONOMY.ticketPrice);
  mem.map.set(SAVE_KEYS.main, '{oops');
  const rb = store.restoreBackup();
  assert.ok(rb.ok);
  const restored = store.read('main');
  assert.ok(restored.status === 'ok' && restored.file.park.ops.ticketPrice === ECONOMY.ticketPrice);

  // 容量不足：寫入失敗，原有主存檔與備份不受影響
  const before = new Map(mem.map);
  mem.quota = [...mem.map.values()].reduce((s, v) => s + v.length, 0) - 100;
  c.ops.setTicketPrice(30);
  const w4 = store.write(capturePark(c));
  assert.ok(!w4.ok && w4.reason === 'quota');
  const m4 = store.read('main');
  assert.ok(m4.status === 'ok' && m4.file.park.ops.ticketPrice === ECONOMY.ticketPrice);
  assert.ok(store.read('backup').status === 'ok');
  mem.quota = Infinity;
  assert.equal(mem.map.get(SAVE_KEYS.main), before.get(SAVE_KEYS.main));

  // 儲存受限（隱私模式等）
  mem.broken = true;
  const w5 = store.write(capturePark(c));
  assert.ok(!w5.ok);
  mem.broken = false;
  const none = new SaveStore(null, c.env);
  const w6 = none.write(capturePark(c));
  assert.ok(!w6.ok && w6.reason === 'unavailable');
  assert.equal(none.exportText(), null);
});

test('多分頁：舊分頁不會自動覆寫其他分頁較新的存檔；玩家確認後才可覆寫', () => {
  const c = core();
  build(c);
  const mem = new MemStorage();
  const tabA = new SaveStore(mem, c.env);
  const tabB = new SaveStore(mem, c.env);
  assert.ok(tabA.write(capturePark(c)).ok);
  // 分頁 B 讀取 A 的存檔
  const m = tabB.read('main');
  assert.ok(m.status === 'ok');
  tabB.adopt(m.file.saveId);
  // A 繼續存檔 → B 的存檔已過期
  c.ops.setTicketPrice(33);
  assert.ok(tabA.write(capturePark(c)).ok);
  assert.ok(tabB.conflict());
  c.ops.setTicketPrice(5);
  const wb = tabB.write(capturePark(c));
  assert.ok(!wb.ok && wb.reason === 'conflict');
  const still = tabA.read('main');
  assert.ok(still.status === 'ok' && still.file.park.ops.ticketPrice === 33, '較新的存檔未被覆寫');
  // 從未讀取存檔的新分頁也不得覆寫既有存檔
  const tabC = new SaveStore(mem, c.env);
  assert.ok(!tabC.write(capturePark(c)).ok);
  // 玩家確認覆寫
  const forced = tabB.write(capturePark(c), { force: true });
  assert.ok(forced.ok);
  assert.ok(tabA.conflict(), '現在換 A 過期');
  assert.equal(tabB.conflict(), null);
});

test('匯入／匯出：匯出最新有效存檔，匯入前完整驗證，取代後保留原存檔為備份；匯入失敗不影響目前存檔', () => {
  const a = core();
  build(a);
  fullDay(a);
  const mem = new MemStorage();
  const store = new SaveStore(mem, a.env);
  assert.ok(store.write(capturePark(a)).ok);
  const exp = store.exportText()!;
  assert.ok(exp && exp.text.length > 1000);

  // 另一個裝置（另一份儲存空間）匯入
  const b = core();
  const mem2 = new MemStorage();
  const store2 = new SaveStore(mem2, b.env);
  assert.ok(store2.write(capturePark(b)).ok);
  const parsed = store2.parse(exp.text);
  assert.ok(parsed.status === 'ok');
  assert.equal(parsed.file.park.ops.day, 1);
  assert.equal(parsed.file.park.money, a.state.money);
  // 失敗的匯入：不變更任何存檔
  const prev = mem2.map.get(SAVE_KEYS.main);
  for (const bad of ['not json', '{"format":"tiny-park-tycoon-save","version":99}', JSON.stringify({ ...JSON.parse(exp.text), park: { ...JSON.parse(exp.text).park, money: -1 } }), 'x'.repeat(3 * 1024 * 1024)]) {
    const r = store2.parse(bad);
    assert.equal(r.status, 'error');
  }
  assert.equal(mem2.map.get(SAVE_KEYS.main), prev);
  // 確認匯入
  const imp = store2.importFile(parsed.file);
  assert.ok(imp.ok);
  const nb = store2.read('backup');
  assert.ok(nb.status === 'ok' && nb.raw === prev, '原存檔保留為備份');
  applyPark(b, imp.ok ? imp.file.park : (null as never));
  assert.equal(b.state.money, a.state.money);
  assert.deepEqual(placements(b), placements(a));
  assert.deepEqual(b.ops.history, a.ops.history);
  // 匯出 → 匯入的內容一致
  const exp2 = store2.exportText()!;
  assert.deepEqual(JSON.parse(exp2.text).park, JSON.parse(exp.text).park);
});

test('重複讀檔：不重複建立設施紀錄或事件監聽；遊客與隊伍清除；營業中不可擷取存檔', () => {
  const a = core();
  const ids = build(a);
  const file = roundTrip(a);
  let events = 0;
  a.guests.subscribe(() => events++);
  assert.ok(a.ops.open());
  a.ops.simulate(60);
  assert.ok(a.guests.count > 0);
  assert.throws(() => capturePark(a), /準備中或結算/);
  for (let i = 0; i < 5; i++) applyPark(a, clone(file.park));
  assert.equal(a.guests.count, 0);
  assert.equal([...a.guests.rides.all].length, 3);
  assert.equal([...a.guests.services.all].length, 5);
  assert.equal(a.buildings.count, file.park.placements.length);
  assert.equal(a.ops.phase, 'preparing');
  assert.equal(a.guests.spawning, false);
  for (const id of [ids.carousel, ids.wheel, ids.ship]) {
    const r = a.guests.rides.get(id)!;
    assert.equal(r.queue.length + r.boarders.length, 0);
    assert.equal(r.phase, 'idle');
  }
  // 讀檔後正常營運一天：結算一次，資金對帳
  events = 0;
  fullDay(a);
  assert.ok(events > 0);
  assert.equal(a.finance.countOf('maintenance'), 1);
  assert.equal(STARTING_MONEY + a.finance.net, a.state.money);
});

test('讀檔後的時間與營運：準備中不前進、沒有離線收益；營業日、時鐘與速度還原', () => {
  const a = core();
  build(a);
  fullDay(a);
  a.ops.nextDay();
  a.ops.setSpeed(4);
  const file = roundTrip(a);
  const b = core();
  applyPark(b, file.park);
  const money = b.state.money;
  b.ops.advance(0.5);
  b.ops.simulate(120);
  assert.equal(b.state.money, money, '準備中不產生收入');
  assert.equal(b.ops.day, 2);
  assert.equal(b.ops.minute, ECONOMY.openMinute);
  assert.equal(b.ops.speed, 4);
  assert.equal(b.guests.count, 0);
  assert.equal(b.state.current.day, 2);
  void STEP;
});
