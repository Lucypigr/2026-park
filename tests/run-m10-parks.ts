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
import type { GuestEvent } from '../src/guests/GuestManager.ts';
import { PARKS, world, build } from './m10-parks-lib.ts';
import { capturePark, applyPark } from '../src/save/parkSave.ts';
import { parseSave, SAVE_FORMAT, SAVE_VERSION } from '../src/save/saveFormat.ts';

const args = process.argv.slice(2);
const opt = (k: string) => {
  const i = args.indexOf(k);
  return i >= 0 ? args[i + 1] : null;
};
const DAYS = Number(opt('--days') ?? 5);
const jsonFile = opt('--json');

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
