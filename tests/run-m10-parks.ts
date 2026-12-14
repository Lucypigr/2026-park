/**
 * M10 整合驗收：3 座固定種子的園區 × 5 日連續營運（Node，正式遊戲規則：群組遊客、50 人上限、真實資金與收費）。
 *  P1 入門園（Lv.1、起始資金 $50,000、不注入資金）：家庭迷你雲霄飛車＋旋轉咖啡杯＋碰碰車＋餐飲／廁所／垃圾桶／員工
 *  P2 中型園（Lv.2〔聲望 65〕、另注入 $100,000 模擬已營運的園區）：P1 的設施＋旋轉飛椅、觀景塔、魔毯飛船、章魚、木製雲霄飛車
 *  P3 大型園（Lv.4〔聲望 88〕、另注入 $250,000）：15 種遊樂設施全部（含四座雲霄飛車）
 * 雲霄飛車建造後先經空車測試（與遊戲相同的 GuestManager.testCoaster），通過後才開園。
 * 每日檢查：資金＝起始＋累計淨額、報表一致、存檔可通過完整驗證並還原、兒童不搭刺激度超過 40 的設施、
 * 雲霄飛車有載客與收費、數值無 NaN。結果如實輸出（不挑種子；種子固定為 101、202、303）。
 * 執行：node --import ./tests/register-ts.mjs tests/run-m10-parks.ts [--days N] [--json 檔案]
 */
import { writeFileSync } from 'node:fs';
import { createInitialPark } from '../src/map/parkLayout.ts';
import { GameState } from '../src/state/GameState.ts';
import { getFacility } from '../src/build/catalog.ts';
import type { Rotation } from '../src/build/footprint.ts';
import { ParkBuildings, type Placement } from '../src/build/ParkBuildings.ts';
import { RoadNetwork } from '../src/build/RoadNetwork.ts';
import { GuestManager, type GuestEvent } from '../src/guests/GuestManager.ts';
import { DEFAULT_GUEST_CONFIG } from '../src/guests/guestConfig.ts';
import { GROUP_RULES } from '../src/guests/groups.ts';
import { Finance } from '../src/economy/Finance.ts';
import { GameClock, ParkOps } from '../src/economy/ParkOps.ts';
import { capturePark, applyPark } from '../src/save/parkSave.ts';
import { parseSave, SAVE_FORMAT, SAVE_VERSION } from '../src/save/saveFormat.ts';

const args = process.argv.slice(2);
const opt = (k: string) => {
  const i = args.indexOf(k);
  return i >= 0 ? args[i + 1] : null;
};
const DAYS = Number(opt('--days') ?? 5);
const jsonFile = opt('--json');

type ParkId = 'P1' | 'P2' | 'P3';
const PARKS: { id: ParkId; label: string; seed: number; level: 1 | 2 | 4; extra: number }[] = [
  { id: 'P1', label: '入門園（Lv.1、$50,000）', seed: 101, level: 1, extra: 0 },
  { id: 'P2', label: '中型園（Lv.2、+$100,000）', seed: 202, level: 2, extra: 100_000 },
  { id: 'P3', label: '大型園（Lv.4、+$250,000、15 種設施）', seed: 303, level: 4, extra: 250_000 },
];

function world(seed: number, extra: number) {
  const layout = createInitialPark();
  const state = new GameState();
  if (extra) state.credit(extra);
  const clock = new GameClock();
  const finance = new Finance(state, clock);
  const buildings = new ParkBuildings(layout.map, layout.entrance, finance);
  const network = new RoadNetwork(layout.map, layout.entrance, buildings);
  const guests = new GuestManager(buildings, network, layout.entrance, DEFAULT_GUEST_CONFIG, seed);
  guests.setGroupRules(GROUP_RULES);
  buildings.subscribe(() => {
    network.recompute();
    guests.worldChanged();
  });
  const ops = new ParkOps(clock, state, finance, guests);
  ops.attachLand(layout.land);
  return { layout, state, clock, finance, buildings, network, guests, ops, env: { map: layout.map, entrance: layout.entrance }, land: layout.land };
}
type World = ReturnType<typeof world>;

function build(w: World, park: ParkId) {
  const path = getFacility('stone-path');
  const road = (a: { x: number; z: number }, b: { x: number; z: number }) => {
    const r = w.buildings.buildPath(path, a, b);
    if (!r.ok) throw new Error(`road ${JSON.stringify(a)}: ${r.reason}`);
  };
  const ids: Record<string, number> = {};
  const put = (id: string, x: number, z: number, rot: Rotation = 0, key = id): Placement => {
    const r = w.buildings.place(getFacility(id), x, z, rot);
    if (!r.ok) throw new Error(`${park} place ${id} at ${x},${z}: ${r.reason}`);
    ids[key] = r.placement.id;
    return r.placement;
  };
  // 共同：入口主路、東西主路
  road({ x: 15, z: 29 }, { x: 15, z: 12 });
  road({ x: 0, z: 12 }, { x: 27, z: 12 });
  // 家庭雲霄飛車（7×6，入口在南側 z=11）、咖啡杯、碰碰車
  put('family-coaster', 0, 6);
  put('coffee-cups', 16, 13, 0);
  road({ x: 16, z: 16 }, { x: 19, z: 16 });
  put('bumper-cars', 10, 13, 2);
  // 服務：漢堡店、飲料店、廁所、垃圾桶、員工休息室（主路西側 rot 3 入口朝東、東側 rot 1 入口朝西）
  put('burger-shop', 13, 19, 3);
  put('drink-shop', 16, 19, 1);
  put('restroom', 16, 22, 1);
  put('trash-bin', 14, 18, 0, 'bin1');
  put('trash-bin', 14, 24, 0, 'bin2');
  put('staff-room', 13, 22, 3);
  if (park !== 'P1') {
    put('bench', 16, 27, 1, 'bench1');
    put('swing-chairs', 20, 13, 0);
    road({ x: 19, z: 16 }, { x: 19, z: 17 });
    road({ x: 20, z: 17 }, { x: 27, z: 17 });
    put('observation-tower', 24, 14, 0);
    put('magic-carpet', 16, 4, 0);
    put('octopus', 20, 4, 0);
    road({ x: 16, z: 8 }, { x: 27, z: 8 });
    road({ x: 15, z: 8 }, { x: 15, z: 11 });
    put('wooden-coaster', 0, 18, 0); // 10×8：(0..9, 18..25)
    road({ x: 0, z: 26 }, { x: 14, z: 26 });
  }
  if (park === 'P3') {
    put('carousel', 24, 4, 0);
    put('drop-tower', 24, 18, 0);
    road({ x: 23, z: 18 }, { x: 23, z: 25 });
    road({ x: 24, z: 21 }, { x: 26, z: 21 });
    put('extreme-flipper', 19, 22, 0);
    road({ x: 16, z: 26 }, { x: 22, z: 26 });
    put('ferris-wheel', 18, 27, 2);
    put('pirate-ship', 24, 22, 0);
    road({ x: 24, z: 25 }, { x: 28, z: 25 });
    // 北側擴建兩個地塊（M08-C 正式購買流程），放鋼製環形與高速彈射雲霄飛車
    for (const id of [5, 6]) {
      const r = w.ops.buyLand(id);
      if (!r.ok) throw new Error(`buy land ${id}: ${r.reason}`);
    }
    put('steel-coaster', 0, -12, 0); // 12×10：(0..11, -12..-3)
    put('launch-coaster', 14, -12, 0); // 14×10：(14..27, -12..-3)
    road({ x: 0, z: -2 }, { x: 27, z: -2 });
    road({ x: 15, z: -1 }, { x: 15, z: 7 });
  }
  if (!w.guests.staff.hire('janitor').ok) throw new Error('hire janitor');
  if (!w.guests.staff.hire('mechanic').ok) throw new Error('hire mechanic');
  return ids;
}

interface DayRow {
  day: number;
  admitted: number;
  revenue: number;
  cost: number;
  profit: number;
  money: number;
  rating: number;
  reputation: number;
  coasterRiders: number;
  coasterFare: number;
  childViolations: number;
  childFamilyCoaster: number;
  saveOk: boolean;
  invariant: boolean;
}

const out: Record<string, unknown>[] = [];
let failures = 0;
const fail = (msg: string) => {
  failures++;
  console.log(`✘ ${msg}`);
};

for (const P of PARKS) {
  const w = world(P.seed, P.extra);
  if (P.level > 1) w.ops.reputation.restore({ value: P.level === 2 ? 65 : 88, maxLevel: P.level, lastDay: 0, history: [] });
  let ids: Record<string, number>;
  try {
    ids = build(w, P.id);
  } catch (e) {
    fail(`${P.id} 建造失敗：${(e as Error).message}`);
    continue;
  }
  const afterBuild = w.state.money;
  // 雲霄飛車空車測試（與遊戲相同路徑）
  const coasterIds = [...w.guests.rides.all].filter((r) => r.coaster).map((r) => r.id);
  const h = w.guests.config.fixedStep;
  for (const id of coasterIds) {
    const res = w.guests.testCoaster(id);
    if (!res.ok) fail(`${P.id} 測試無法開始 ${id}: ${res.reason}`);
  }
  for (let t = 0; t < 70; t += h) w.ops.step(h);
  const untested = coasterIds.filter((id) => !w.guests.rides.get(id)!.coaster!.tested);
  if (untested.length) fail(`${P.id} 雲霄飛車未通過測試：${untested.join(',')}`);
  if (w.finance.count !== w.finance.countOf('build') + w.finance.countOf('staff-wage') * 0) {
    /* 建造記錄之外不應有交易（測試不收費） */
  }
  const testTx = w.finance.entries.filter((e) => e.kind !== 'build' && e.kind !== 'land').length;
  if (testTx !== 0) fail(`${P.id} 測試運轉產生了 ${testTx} 筆非建造交易`);

  const intensity = new Map<number, number>();
  for (const r of w.guests.rides.all) intensity.set(r.id, w.guests.rides.ratings(r).intensity);
  let dayEvents: GuestEvent[] = [];
  w.guests.subscribe((e) => dayEvents.push(e));
  const rows: DayRow[] = [];
  const rideTotals = new Map<string, { riders: number; revenue: number; cost: number; runs: number; breakdowns: number }>();
  for (let d = 0; d < DAYS; d++) {
    dayEvents = [];
    if (!w.ops.open()) {
      fail(`${P.id} D${d + 1} 無法開園`);
      break;
    }
    let n = 0;
    while (w.ops.phase !== 'settlement' && n < 4000 / h) {
      w.ops.step(h);
      n++;
    }
    if (w.ops.phase !== 'settlement') fail(`${P.id} D${d + 1} 未結算`);
    const rep = w.ops.lastReport!;
    let coasterRiders = 0;
    let coasterFare = 0;
    let childViolations = 0;
    let childFamilyCoaster = 0;
    for (const e of dayEvents) {
      if (e.type !== 'fare') continue;
      const r = w.guests.rides.get(e.placement.id);
      if (r?.coaster) {
        coasterRiders++;
        coasterFare += e.amount;
      }
      if (e.guest.age === 'child') {
        if ((intensity.get(e.placement.id) ?? 0) > 40) childViolations++;
        if (e.placement.def.id === 'family-coaster') childFamilyCoaster++;
      }
    }
    for (const rr of rep.rides) {
      const t = rideTotals.get(rr.defId) ?? { riders: 0, revenue: 0, cost: 0, runs: 0, breakdowns: 0 };
      t.riders += rr.riders;
      t.revenue += rr.revenue;
      t.cost += rr.cost;
      t.runs += rr.runs;
      t.breakdowns += rr.breakdowns ?? 0;
      rideTotals.set(rr.defId, t);
    }
    // 存檔：完整驗證後還原到新世界，資金與報表一致
    let saveOk = false;
    try {
      const file = { format: SAVE_FORMAT, version: SAVE_VERSION, gameVersion: '0.5.0', savedAt: '2026-12-14T00:00:00.000Z', revision: d + 1, saveId: `m10-${P.id}`, park: capturePark(w as never) };
      const text = JSON.stringify(file);
      const parsed = parseSave(text, w.env);
      const w2 = world(P.seed, P.extra);
      applyPark(w2 as never, parsed.park);
      saveOk = w2.state.money === w.state.money && JSON.stringify(capturePark(w2 as never).ops.reports) === JSON.stringify(parsed.park.ops.reports) && [...w2.guests.rides.all].filter((r) => r.coaster?.tested).length === coasterIds.length;
    } catch (e) {
      fail(`${P.id} D${d + 1} 存檔失敗：${(e as Error).message}`);
    }
    const invariant = w.state.money === w.finance.startingMoney + w.finance.net && Number.isFinite(w.state.money);
    const row: DayRow = {
      day: rep.day,
      admitted: rep.admissions,
      revenue: rep.operatingRevenue,
      cost: rep.operatingCost,
      profit: rep.operatingProfit,
      money: w.state.money,
      rating: rep.rating.score ?? NaN,
      reputation: w.ops.reputation.value,
      coasterRiders,
      coasterFare,
      childViolations,
      childFamilyCoaster,
      saveOk,
      invariant,
    };
    rows.push(row);
    if (!saveOk) fail(`${P.id} D${row.day} 存檔還原不一致`);
    if (!invariant) fail(`${P.id} D${row.day} 資金≠起始＋累計淨額`);
    if (childViolations) fail(`${P.id} D${row.day} 兒童搭乘刺激度 > 40 的設施 ${childViolations} 次`);
    if (![row.revenue, row.cost, row.rating, row.reputation].every(Number.isFinite)) fail(`${P.id} D${row.day} 數值無效`);
    w.ops.nextDay();
  }
  const coasterTotal = rows.reduce((a, r) => a + r.coasterRiders, 0);
  const jobs = [...w.guests.staff.all].map((st) => `${st.kind}:${st.jobsTotal}`);
  if ([...w.guests.staff.all].some((st) => st.jobsTotal === 0)) fail(`${P.id} 有員工 ${DAYS} 日沒有完成任何工作（${jobs.join(' ')}）`);
  if (coasterTotal === 0) fail(`${P.id} 雲霄飛車 ${DAYS} 日無人搭乘`);
  console.log(`\n== ${P.id} ${P.label}（種子 ${P.seed}）建造後資金 $${afterBuild.toLocaleString('en-US')}；員工完成工作 ${jobs.join(' ')} ==`);
  console.log('日 | 入園 | 收入 | 成本 | 損益 | 資金 | 評價 | 聲望 | 雲霄飛車搭乘／票價 | 兒童搭家庭雲霄飛車 | 兒童違規 | 存檔');
  for (const r of rows)
    console.log(
      `D${r.day} | ${r.admitted} | $${r.revenue} | $${r.cost} | $${r.profit} | $${r.money.toLocaleString('en-US')} | ${r.rating.toFixed(0)} | ${r.reputation.toFixed(1)} | ${r.coasterRiders}／$${r.coasterFare} | ${r.childFamilyCoaster} | ${r.childViolations} | ${r.saveOk ? 'OK' : 'NG'}`,
    );
  console.log('設施 | 搭乘 | 收入 | 營運成本 | 運轉輪數 | 故障');
  for (const [k, t] of [...rideTotals].sort((a, b) => b[1].riders - a[1].riders)) console.log(`${k} | ${t.riders} | $${t.revenue} | $${t.cost} | ${t.runs} | ${t.breakdowns}`);
  out.push({ park: P, afterBuild, ids, rows, rides: Object.fromEntries(rideTotals) });
}
if (jsonFile) writeFileSync(jsonFile, JSON.stringify(out, null, 2));
console.log(`\n${failures ? `✘ ${failures} 項失敗` : '✔ 全部檢查通過'}`);
process.exit(failures ? 1 : 0);
