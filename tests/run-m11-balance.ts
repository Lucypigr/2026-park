/**
 * M11 容量平衡比較：沿用 M10 三座固定種子測試園區（P1／P2／P3，配置與 run-m10-parks.ts 相同），
 * 同一種子分別以園區容量 50／100／150 連續營運 N 日（預設 5 日），正式遊戲規則（群組遊客、真實資金與收費、
 * 雲霄飛車先空車測試）。不調整客源、群組比例、維修成本或任何數值；結果如實輸出。
 *
 * 記錄：潛在客源與入園、容量不足未入園、各設施人次／滿座率／平均排隊時間／放棄、平均停留、滿意度（評價）與聲望、
 * 營業收入／成本／損益、尖峰在園人數、模擬耗時（每模擬秒毫秒）與記憶體（heapUsed 尖峰）。
 * 每日另檢查：資金＝起始＋累計淨額、報表合計一致、數值有效。
 *
 * 執行：node --import ./tests/register-ts.mjs tests/run-m11-balance.ts [--days N] [--json 檔案] [--caps 50,100,150]
 */
import { writeFileSync } from 'node:fs';
import { PARKS, world, build } from './m10-parks-lib.ts';

const args = process.argv.slice(2);
const opt = (k: string) => {
  const i = args.indexOf(k);
  return i >= 0 ? args[i + 1] : null;
};
const DAYS = Number(opt('--days') ?? 5);
const CAPS = (opt('--caps') ?? '50,100,150').split(',').map(Number);
const jsonFile = opt('--json');

let failures = 0;
const fail = (msg: string) => {
  failures++;
  console.log(`✘ ${msg}`);
};

interface DayRow {
  day: number;
  potential: number;
  admitted: number;
  capacityTurned: number;
  rejected: number;
  peak: number;
  stay: number | null;
  rating: number | null;
  reputation: number;
  revenue: number;
  cost: number;
  profit: number;
  ridesCompleted: number;
  simMsPerSec: number;
}
interface RideAgg {
  riders: number;
  runs: number;
  seats: number;
  waitSum: number;
  waitN: number;
  waitMax: number;
  abandons: number;
  revenue: number;
  cost: number;
}

const results: Record<string, unknown>[] = [];
const summary: string[] = [];

for (const P of PARKS) {
  for (const cap of CAPS) {
    const w = world(P.seed, P.extra);
    if (P.level > 1) w.ops.reputation.restore({ value: P.level === 2 ? 65 : 88, maxLevel: P.level, lastDay: 0, history: [] });
    const set = w.ops.setCapacity(cap);
    if (!set.ok) {
      fail(`${P.id} 容量 ${cap}：${set.reason}`);
      continue;
    }
    build(w, P.id);
    const h = w.guests.config.fixedStep;
    for (const r of w.guests.rides.all) if (r.coaster) w.guests.testCoaster(r.id);
    for (let t = 0; t < 70; t += h) w.ops.step(h);
    const rows: DayRow[] = [];
    const rides = new Map<string, RideAgg>();
    let heapPeak = 0;
    global.gc?.();
    for (let d = 0; d < DAYS; d++) {
      if (!w.ops.open()) {
        fail(`${P.id}/${cap} D${d + 1} 無法開園`);
        break;
      }
      let peak = 0;
      let simTime = 0;
      let wall = 0;
      let n = 0;
      while (w.ops.phase !== 'settlement' && n < 4000 / h) {
        const t0 = performance.now();
        w.ops.step(h);
        wall += performance.now() - t0;
        simTime += h;
        n++;
        if (w.guests.count > peak) peak = w.guests.count;
        if ((n & 1023) === 0) heapPeak = Math.max(heapPeak, process.memoryUsage().heapUsed);
      }
      heapPeak = Math.max(heapPeak, process.memoryUsage().heapUsed);
      if (w.ops.phase !== 'settlement') fail(`${P.id}/${cap} D${d + 1} 未結算`);
      const rep = w.ops.lastReport!;
      if (peak > cap) fail(`${P.id}/${cap} D${rep.day} 尖峰 ${peak} 超過容量`);
      if (w.state.money !== w.finance.startingMoney + w.finance.net) fail(`${P.id}/${cap} D${rep.day} 資金≠起始＋累計淨額`);
      const sumRides = rep.rides.reduce((a, r) => a + r.revenue, 0);
      if (sumRides !== rep.rideRevenue) fail(`${P.id}/${cap} D${rep.day} 設施收入合計不一致`);
      if (rep.operatingProfit !== rep.operatingRevenue - rep.operatingCost) fail(`${P.id}/${cap} D${rep.day} 損益不一致`);
      const dm = rep.demand!;
      if (dm.potential !== dm.admitted + dm.rejected + dm.capacity + dm.unreachable) fail(`${P.id}/${cap} D${rep.day} 客源合計不一致`);
      for (const rr of rep.rides) {
        const a = rides.get(rr.defId) ?? { riders: 0, runs: 0, seats: 0, waitSum: 0, waitN: 0, waitMax: 0, abandons: 0, revenue: 0, cost: 0 };
        a.riders += rr.riders;
        a.runs += rr.runs;
        a.revenue += rr.revenue;
        a.cost += rr.cost + rr.upkeep;
        if (rr.queue) {
          a.seats += rr.queue.seats;
          if (rr.queue.waitAvg !== null) {
            a.waitSum += rr.queue.waitAvg * rr.riders;
            a.waitN += rr.riders;
          }
          a.waitMax = Math.max(a.waitMax, rr.queue.waitMax);
          a.abandons += rr.queue.abandons;
        }
        rides.set(rr.defId, a);
      }
      rows.push({
        day: rep.day,
        potential: dm.potential,
        admitted: dm.admitted,
        capacityTurned: dm.capacity,
        rejected: dm.rejected,
        peak,
        stay: rep.stay?.avg ?? null,
        rating: rep.rating.score,
        reputation: w.ops.reputation.value,
        revenue: rep.operatingRevenue,
        cost: rep.operatingCost,
        profit: rep.operatingProfit,
        ridesCompleted: rep.ridesCompleted,
        simMsPerSec: wall / simTime,
      });
      w.ops.nextDay();
    }
    const sum = (k: keyof DayRow) => rows.reduce((a, r) => a + ((r[k] as number) ?? 0), 0);
    const stayRows = rows.filter((r) => r.stay !== null);
    const ratingRows = rows.filter((r) => r.rating !== null);
    const tot = {
      potential: sum('potential'),
      admitted: sum('admitted'),
      capacityTurned: sum('capacityTurned'),
      rejected: sum('rejected'),
      peak: Math.max(...rows.map((r) => r.peak)),
      stay: stayRows.length ? stayRows.reduce((a, r) => a + r.stay!, 0) / stayRows.length : null,
      rating: ratingRows.length ? ratingRows.reduce((a, r) => a + r.rating!, 0) / ratingRows.length : null,
      reputation: rows.at(-1)?.reputation ?? NaN,
      revenue: sum('revenue'),
      cost: sum('cost'),
      profit: sum('profit'),
      rides: sum('ridesCompleted'),
      simMsPerSec: sum('simMsPerSec') / Math.max(1, rows.length),
      heapMB: heapPeak / 1048576,
    };
    const rideRows = [...rides].sort((a, b) => b[1].riders - a[1].riders);
    const abandons = rideRows.reduce((a, [, r]) => a + r.abandons, 0);
    const waitN = rideRows.reduce((a, [, r]) => a + r.waitN, 0);
    const waitAvg = waitN ? rideRows.reduce((a, [, r]) => a + r.waitSum, 0) / waitN : null;
    console.log(`\n== ${P.id} ${P.label}／容量 ${cap}（種子 ${P.seed}，${rows.length} 日）==`);
    console.log('日 | 潛在 | 入園 | 容量不足 | 拒絕 | 尖峰 | 停留(秒) | 評價 | 聲望 | 收入 | 成本 | 損益 | 搭乘 | 模擬 ms/秒');
    for (const r of rows)
      console.log(
        `D${r.day} | ${r.potential} | ${r.admitted} | ${r.capacityTurned} | ${r.rejected} | ${r.peak} | ${r.stay?.toFixed(0) ?? '—'} | ${r.rating?.toFixed(1) ?? '—'} | ${r.reputation.toFixed(1)} | $${r.revenue} | $${r.cost} | $${r.profit} | ${r.ridesCompleted} | ${r.simMsPerSec.toFixed(3)}`,
      );
    console.log('設施 | 人次 | 輪數 | 滿座率 | 平均排隊(秒) | 最長 | 放棄 | 收入 | 成本(含保養維修)');
    for (const [k, a] of rideRows)
      console.log(`${k} | ${a.riders} | ${a.runs} | ${a.seats ? ((a.riders / a.seats) * 100).toFixed(0) + '%' : '—'} | ${a.waitN ? (a.waitSum / a.waitN).toFixed(0) : '—'} | ${a.waitMax.toFixed(0)} | ${a.abandons} | $${a.revenue} | $${a.cost}`);
    summary.push(
      `${P.id} | ${cap} | ${tot.potential} | ${tot.admitted} | ${tot.capacityTurned} | ${tot.rejected} | ${tot.peak} | ${tot.rides} | ${waitAvg?.toFixed(0) ?? '—'} | ${abandons} | ${tot.stay?.toFixed(0) ?? '—'} | ${tot.rating?.toFixed(1) ?? '—'} | ${tot.reputation.toFixed(1)} | $${tot.revenue} | $${tot.cost} | $${tot.profit} | ${tot.simMsPerSec.toFixed(3)} | ${tot.heapMB.toFixed(0)}`,
    );
    results.push({ park: P.id, seed: P.seed, capacity: cap, days: rows, totals: { ...tot, waitAvg, abandons }, rides: Object.fromEntries(rideRows) });
  }
}

console.log(`\n== 容量比較（${DAYS} 日合計；評價為每日平均、聲望為最後一日）==`);
console.log('園區 | 容量 | 潛在 | 入園 | 容量不足 | 拒絕 | 尖峰 | 搭乘 | 平均排隊(秒) | 放棄 | 停留(秒) | 評價 | 聲望 | 收入 | 成本 | 損益 | 模擬 ms/秒 | heap MB');
for (const s of summary) console.log(s);
if (jsonFile) writeFileSync(jsonFile, JSON.stringify(results, null, 2));
console.log(`\n${failures ? `✘ ${failures} 項失敗` : '✔ 全部檢查通過'}`);
process.exit(failures ? 1 : 0);
