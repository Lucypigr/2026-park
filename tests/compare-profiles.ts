/**
 * M09-B 平衡比較（Node，固定種子、固定步長，不依賴瀏覽器）。
 * 三種配置 × 多個種子，各自連續營運 3 日（預設種子 11、23、37、51、67；不挑選種子）：
 *  A 只有溫和設施（旋轉木馬、摩天輪）
 *  B 溫和＋高刺激（再加海盜船）
 *  C B＋4 張長椅
 *  D（補充，非規格要求）B＋第二座海盜船＋3 張長椅：觀察高刺激設施較多時自然遊玩的暈眩與休息
 * 三種配置都有漢堡店、飲料店、公共廁所、垃圾桶、清潔人員與維修技師（tests/sim/parkSim.ts）。
 * 執行：node --import ./tests/register-ts.mjs tests/compare-profiles.ts [種子,…] [--json 檔案]
 */
import { writeFileSync } from 'node:fs';
import { buildPark, runDay, type Layout } from './sim/parkSim.ts';
import { GUEST_PROFILES, PROFILE_KEYS, type ProfileKey } from '../src/guests/guestProfiles.ts';
import type { Guest } from '../src/guests/Guest.ts';

const args = process.argv.slice(2);
const jsonAt = args.indexOf('--json');
const jsonFile = jsonAt >= 0 ? args[jsonAt + 1] : null;
const seedArg = args.find((a, i) => /^[\d,]+$/.test(a) && i !== jsonAt + 1);
const SEEDS = seedArg ? seedArg.split(',').map(Number) : [11, 23, 37, 51, 67];
const DAYS = 3;

type ByProfile = Record<ProfileKey, number>;
const zero = (): ByProfile => ({ casual: 0, balanced: 0, thrill: 0 });

export interface LayoutResult {
  layout: Layout;
  seeds: number[];
  admitted: ByProfile;
  left: ByProfile;
  rejectedIntensity: number;
  rejected: number;
  /** 各類型 × 設施類型的搭乘次數 */
  rides: Record<ProfileKey, Record<string, number>>;
  facilities: Record<string, { riders: number; revenue: number; cost: number; runs: number; seats: number }>;
  peakSum: number;
  peakN: number;
  peakMild: number;
  peakStrong: number;
  peakSevere: number;
  benchUses: number;
  nauseaRests: number;
  restSessions: number;
  restRecovered: number;
  earlyMood: number;
  earlyNausea: number;
  ratingByDay: (number | null)[][];
  revenue: number;
  cost: number;
  profit: number;
  satisfactionEnd: number[];
}

export function runLayout(layout: Layout, seeds: number[] = SEEDS): LayoutResult {
  const res: LayoutResult = {
    layout,
    seeds,
    admitted: zero(),
    left: zero(),
    rejectedIntensity: 0,
    rejected: 0,
    rides: { casual: {}, balanced: {}, thrill: {} },
    facilities: {},
    peakSum: 0,
    peakN: 0,
    peakMild: 0,
    peakStrong: 0,
    peakSevere: 0,
    benchUses: 0,
    nauseaRests: 0,
    restSessions: 0,
    restRecovered: 0,
    earlyMood: 0,
    earlyNausea: 0,
    ratingByDay: [],
    revenue: 0,
    cost: 0,
    profit: 0,
    satisfactionEnd: [],
  };
  for (const seed of seeds) {
    const p = buildPark({ seed, layout });
    /** 長椅休息：坐下時的暈眩值 → 完成時的實際下降量 */
    const restStart = new Map<number, number>();
    p.guests.subscribe((e) => {
      switch (e.type) {
        case 'admit':
          res.admitted[e.guest.traits.profile]++;
          break;
        case 'ride-end': {
          const t = res.rides[e.guest.traits.profile];
          t[e.placement.def.id] = (t[e.placement.def.id] ?? 0) + 1;
          break;
        }
        case 'nausea-rest':
          res.nauseaRests++;
          break;
        case 'service':
          if (e.kind === 'bench') {
            res.benchUses++;
            const from = restStart.get(e.guest.id);
            if (from !== undefined) {
              res.restSessions++;
              res.restRecovered += from - e.guest.nausea;
              restStart.delete(e.guest.id);
            }
          }
          break;
        case 'early-leave':
          if (e.reason === 'nausea') res.earlyNausea++;
          else res.earlyMood++;
          break;
        case 'despawn': {
          const g = e.guest as Guest;
          if (e.reason === 'left') {
            res.left[g.traits.profile]++;
            res.satisfactionEnd.push(g.satisfaction);
          }
          res.peakSum += g.peakNausea;
          res.peakN++;
          if (g.peakNausea >= 30) res.peakMild++;
          if (g.peakNausea >= 60) res.peakStrong++;
          if (g.peakNausea >= 80) res.peakSevere++;
          break;
        }
      }
    });
    const ratings: (number | null)[] = [];
    const step = p.guests.config.fixedStep;
    for (let d = 0; d < DAYS; d++) {
      if (!p.ops.open()) throw new Error('open');
      let n = 0;
      while (p.ops.phase !== 'settlement' && n < 4000 / step) {
        p.ops.step(step);
        n++;
        // 長椅：記錄因暈眩坐下的遊客（restFrom 在開始使用時設定）
        if (n % 3 === 0) for (const g of p.guests.all) if (g.restFrom >= 0 && !restStart.has(g.id)) restStart.set(g.id, g.restFrom);
      }
      const r = p.ops.lastReport!;
      ratings.push(r.rating.score);
      res.rejectedIntensity += r.rejectReasons.intensity;
      res.rejected += r.rejected;
      res.revenue += r.operatingRevenue;
      res.cost += r.operatingCost;
      res.profit += r.operatingProfit;
      for (const x of r.rides) {
        const f = (res.facilities[x.defId] ??= { riders: 0, revenue: 0, cost: 0, runs: 0, seats: 0 });
        f.riders += x.riders;
        f.revenue += x.revenue;
        f.cost += x.cost;
        f.runs += x.runs;
        f.seats += x.load !== null ? x.riders / x.load : 0;
      }
      p.ops.nextDay();
    }
    res.ratingByDay.push(ratings);
  }
  return res;
}

const NAMES: Record<string, string> = { carousel: '旋轉木馬', 'ferris-wheel': '摩天輪', 'pirate-ship': '海盜船' };

function report(rs: LayoutResult[]): string {
  const out: string[] = [];
  const f1 = (v: number) => v.toFixed(1);
  const pct = (a: number, b: number) => (b > 0 ? `${((a / b) * 100).toFixed(1)}%` : '—');
  out.push(`種子：${rs[0].seeds.join('、')}；每個種子連續營運 ${DAYS} 日（共 ${rs[0].seeds.length * DAYS} 個營業日／配置）`);
  out.push('');
  out.push('配置 | 入園 休閒/均衡/刺激 | 離園 休閒/均衡/刺激 | 未入園（刺激度不合） | 營業收入 | 營業成本 | 營業利潤');
  for (const r of rs)
    out.push(
      `${r.layout} | ${PROFILE_KEYS.map((k) => r.admitted[k]).join('/')} | ${PROFILE_KEYS.map((k) => r.left[k]).join('/')} | ${r.rejected}（${r.rejectedIntensity}） | ${r.revenue} | ${r.cost} | ${r.profit}`,
    );
  out.push('');
  out.push('配置 | 類型 | ' + Object.keys(NAMES).map((k) => NAMES[k]).join(' | ') + ' | 人均搭乘');
  for (const r of rs)
    for (const k of PROFILE_KEYS) {
      const t = r.rides[k];
      const total = Object.values(t).reduce((a, b) => a + b, 0);
      out.push(`${r.layout} | ${GUEST_PROFILES[k].label} | ${Object.keys(NAMES).map((d) => (t[d] ? `${t[d]}（${pct(t[d], total)}）` : '—')).join(' | ')} | ${r.admitted[k] ? (total / r.admitted[k]).toFixed(2) : '—'}`);
    }
  out.push('');
  out.push('配置 | 設施 | 搭乘人次 | 運轉輪數 | 平均載客率 | 設施收入 | 營運成本');
  for (const r of rs)
    for (const [d, f] of Object.entries(r.facilities)) out.push(`${r.layout} | ${NAMES[d] ?? d} | ${f.riders} | ${f.runs} | ${pct(f.riders, f.seats)} | ${f.revenue} | ${f.cost}`);
  out.push('');
  out.push('配置 | 平均最高暈眩 | 最高≥30 / ≥60 / ≥80（人） | 因暈眩去休息（人） | 長椅使用 | 暈眩休息次數 | 平均每次下降 | 提早離園：滿意度/暈眩');
  for (const r of rs)
    out.push(
      `${r.layout} | ${f1(r.peakSum / Math.max(1, r.peakN))} | ${r.peakMild} / ${r.peakStrong} / ${r.peakSevere} | ${r.nauseaRests} | ${r.benchUses} | ${r.restSessions} | ${r.restSessions ? f1(r.restRecovered / r.restSessions) : '—'} | ${r.earlyMood}/${r.earlyNausea}`,
    );
  out.push('');
  out.push('配置 | 每日評價（各種子 D1/D2/D3） | 平均評價 | 離園平均滿意度');
  for (const r of rs) {
    const all = r.ratingByDay.flat().filter((x): x is number => x !== null);
    out.push(
      `${r.layout} | ${r.ratingByDay.map((d) => d.map((x) => (x === null ? '—' : x.toFixed(1))).join('/')).join('；')} | ${f1(all.reduce((a, b) => a + b, 0) / all.length)} | ${f1(r.satisfactionEnd.reduce((a, b) => a + b, 0) / r.satisfactionEnd.length)}`,
    );
  }
  return out.join('\n');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const rs = (['A', 'B', 'C', 'D'] as Layout[]).map((l) => runLayout(l));
  console.log(report(rs));
  if (jsonFile) writeFileSync(jsonFile, JSON.stringify(rs, null, 1));
}
