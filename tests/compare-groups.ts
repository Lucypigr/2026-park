/**
 * M09-C 群組遊客平衡比較（Node，固定種子、固定步長，不依賴瀏覽器）。
 * 三種配置 × 5 個種子（11、23、37、51、67；不挑選種子），各自連續營運 5 日；
 * 每個種子分別以「全部單人（M09-B 以前的行為）」與「群組遊客（正式遊戲）」執行，
 * 起始資金、聲望（50、Lv.1）、土地（初始 4 塊）完全相同：
 *  A 溫和設施（旋轉木馬、摩天輪）
 *  B 溫和＋高刺激（再加海盜船）
 *  C 混合＋服務（B＋4 張長椅）
 * 三種配置都有漢堡店、飲料店、公共廁所、垃圾桶、清潔人員與維修技師（tests/sim/parkSim.ts）。
 * 執行：node --import ./tests/register-ts.mjs tests/compare-groups.ts [種子,…] [--days N] [--json 檔案]
 */
import { writeFileSync } from 'node:fs';
import { buildPark, runDay, type Layout } from './sim/parkSim.ts';
import { GROUP_TYPES, GROUP_TYPE_LABELS, type GroupType } from '../src/guests/groups.ts';
import type { GuestEvent } from '../src/guests/GuestManager.ts';

const args = process.argv.slice(2);
const opt = (k: string) => {
  const i = args.indexOf(k);
  return i >= 0 ? args[i + 1] : null;
};
const jsonFile = opt('--json');
const DAYS = Number(opt('--days') ?? 5);
const seedArg = args.find((a, i) => /^[\d,]+$/.test(a) && args[i - 1] !== '--days');
const SEEDS = seedArg ? seedArg.split(',').map(Number) : [11, 23, 37, 51, 67];
const LAYOUTS: Layout[] = ['A', 'B', 'C'];

type ByType<T> = Record<GroupType, T>;
const byType = <T>(f: () => T): ByType<T> => Object.fromEntries(GROUP_TYPES.map((k) => [k, f()])) as ByType<T>;

interface TypeAgg {
  groups: number;
  guests: number;
  left: number;
  satSum: number;
  spend: number;
  rides: number;
  /** 與至少一位同組成員同一輪搭乘的次數 */
  sharedRides: number;
  /** 各設施類型的搭乘次數 */
  byRide: Record<string, number>;
}

export interface RunResult {
  layout: Layout;
  mode: 'solo' | 'groups';
  seeds: number[];
  days: number;
  potential: number;
  admissions: number;
  rejected: number;
  capacity: number;
  rejectedGroups: number;
  turnedAwayGroups: number;
  types: ByType<TypeAgg>;
  waitSum: number;
  waitN: number;
  earlyMood: number;
  earlyNausea: number;
  groupLeaves: Record<string, number>;
  stayTotal: number;
  stayN: number;
  revenue: number;
  cost: number;
  profit: number;
  ticket: number;
  rideRev: number;
  food: number;
  repStart: number[];
  repEnd: number[];
  ratings: number[];
  ridesCompleted: number;
  /** 模擬每步平均耗時（µs）與尋路搜尋次數 */
  stepUs: number;
  searches: number;
  cacheHits: number;
}

export function run(layout: Layout, mode: 'solo' | 'groups', seeds = SEEDS, days = DAYS): RunResult {
  const res: RunResult = {
    layout,
    mode,
    seeds,
    days,
    potential: 0,
    admissions: 0,
    rejected: 0,
    capacity: 0,
    rejectedGroups: 0,
    turnedAwayGroups: 0,
    types: byType(() => ({ groups: 0, guests: 0, left: 0, satSum: 0, spend: 0, rides: 0, sharedRides: 0, byRide: {} })),
    waitSum: 0,
    waitN: 0,
    earlyMood: 0,
    earlyNausea: 0,
    groupLeaves: {},
    stayTotal: 0,
    stayN: 0,
    revenue: 0,
    cost: 0,
    profit: 0,
    ticket: 0,
    rideRev: 0,
    food: 0,
    repStart: [],
    repEnd: [],
    ratings: [],
    ridesCompleted: 0,
    stepUs: 0,
    searches: 0,
    cacheHits: 0,
  };
  let steps = 0;
  let ms = 0;
  for (const seed of seeds) {
    const p = buildPark({ seed, layout, groups: mode === 'groups' });
    res.repStart.push(p.ops.reputation.value);
    // 同一輪搭乘：設施＋第幾輪＋群組 → 人數（判斷是否與同組成員一起搭乘）
    let rideBatch = new Map<string, { type: GroupType; n: number }>();
    const flush = () => {
      for (const b of rideBatch.values()) if (b.n >= 2) res.types[b.type].sharedRides += b.n;
      rideBatch = new Map();
    };
    p.guests.subscribe((e: GuestEvent) => {
      if (e.type === 'ride-end') {
        const g = e.guest;
        const t = res.types[g.groupType];
        const def = e.placement.def.id;
        t.byRide[def] = (t.byRide[def] ?? 0) + 1;
        if (g.groupId !== null) {
          const k = `${e.placement.id}:${p.guests.rides.get(e.placement.id)?.runs ?? -1}:${g.groupId}`;
          const b = rideBatch.get(k) ?? { type: g.groupType, n: 0 };
          b.n++;
          rideBatch.set(k, b);
        }
      } else if (e.type === 'despawn' && e.reason === 'left') {
        res.stayTotal += p.guests.time - e.guest.enteredAt;
        res.stayN++;
      }
    });
    for (let d = 0; d < days; d++) {
      const t0 = performance.now();
      steps += runDay(p);
      ms += performance.now() - t0;
      flush();
      const r = p.ops.lastReport!;
      const g = r.groups!;
      res.admissions += r.admissions;
      res.ridesCompleted += r.ridesCompleted;
      res.potential += r.demand?.potential ?? 0;
      res.rejected += r.demand?.rejected ?? 0;
      res.capacity += r.demand?.capacity ?? 0;
      res.rejectedGroups += g.rejectedGroups;
      res.turnedAwayGroups += g.turnedAwayGroups;
      for (const k of GROUP_TYPES) {
        const s = g.byType[k];
        const t = res.types[k];
        t.groups += s.groups;
        t.guests += s.guests;
        t.left += s.left;
        t.satSum += s.satisfactionSum;
        t.spend += s.ticket + s.ride + s.food;
        t.rides += s.rides;
      }
      if (g.waitAvg !== null) {
        const n = GROUP_TYPES.filter((k) => k !== 'solo').reduce((a, k) => a + g.byType[k].left, 0);
        res.waitSum += g.waitAvg * n;
        res.waitN += n;
      }
      res.earlyMood += g.earlyLeave.mood;
      res.earlyNausea += g.earlyLeave.nausea;
      for (const [k, v] of Object.entries(g.groupLeaves)) res.groupLeaves[k] = (res.groupLeaves[k] ?? 0) + v;
      res.revenue += r.operatingRevenue;
      res.cost += r.operatingCost;
      res.profit += r.operatingProfit;
      res.ticket += r.ticketRevenue;
      res.rideRev += r.rideRevenue;
      res.food += r.foodRevenue;
      if (r.rating.score !== null) res.ratings.push(r.rating.score);
      p.ops.nextDay();
    }
    res.repEnd.push(p.ops.reputation.value);
    res.searches += p.guests.pathfinder.stats.searches;
    res.cacheHits += p.guests.pathfinder.stats.cacheHits;
  }
  res.stepUs = (ms * 1000) / steps;
  return res;
}

const f0 = (x: number) => Math.round(x).toLocaleString('en-US');
const f1 = (x: number) => (Number.isFinite(x) ? x.toFixed(1) : '—');
const pct = (a: number, b: number) => (b > 0 ? `${Math.round((a / b) * 100)}%` : '—');
const avg = (a: number[]) => a.reduce((s, x) => s + x, 0) / Math.max(1, a.length);
const NAMES: Record<string, string> = { carousel: '旋轉木馬', 'ferris-wheel': '摩天輪', 'pirate-ship': '海盜船' };

export function report(rs: RunResult[]): string {
  const out: string[] = [];
  const n = rs[0].seeds.length;
  out.push(`種子 ${rs[0].seeds.join('、')}；每個種子連續 ${rs[0].days} 日；表中數字為 ${n} 個種子合計（平均另註）。`, '');
  out.push('### 客源、收支與聲望', '');
  out.push('配置 | 模式 | 潛在遊客 | 入園（人） | 未入園：拒絕／人數上限 | 整組未入園（組）| 完成搭乘 | 平均停留（秒） | 營業收入 | 營業成本 | 營業利潤 | 人均花費 | 平均評價 | 聲望變化（平均）');
  out.push('--- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | ---');
  for (const r of rs) {
    const spend = (r.ticket + r.rideRev + r.food) / Math.max(1, r.admissions);
    const dRep = avg(r.repEnd) - avg(r.repStart);
    out.push(
      `${r.layout} | ${r.mode === 'solo' ? '全部單人' : '群組'} | ${f0(r.potential)} | ${f0(r.admissions)} | ${f0(r.rejected)}／${f0(r.capacity)} | ${r.mode === 'solo' ? '—' : `${r.rejectedGroups}／${r.turnedAwayGroups}`} | ${f0(r.ridesCompleted)} | ${f1(r.stayTotal / Math.max(1, r.stayN))} | $${f0(r.revenue)} | $${f0(r.cost)} | $${f0(r.profit)} | $${f1(spend)} | ${f1(avg(r.ratings))} | ${dRep >= 0 ? '+' : ''}${f1(dRep)}（${f1(avg(r.repStart))}→${f1(avg(r.repEnd))}）`,
    );
  }
  out.push('', '### 各群組類型（群組模式）', '');
  out.push('配置 | 類型 | 入園組數 | 入園人數 | 人數占比 | 平均滿意度 | 人均花費 | 人均搭乘 | 同組共乘比例 | 搭乘分布（旋轉木馬／摩天輪／海盜船）');
  out.push('--- | --- | --- | --- | --- | --- | --- | --- | --- | ---');
  for (const r of rs.filter((x) => x.mode === 'groups')) {
    for (const k of GROUP_TYPES) {
      const t = r.types[k];
      const dist = ['carousel', 'ferris-wheel', 'pirate-ship'].map((d) => pct(t.byRide[d] ?? 0, t.rides)).join('／');
      out.push(
        `${r.layout} | ${GROUP_TYPE_LABELS[k]} | ${t.groups} | ${t.guests} | ${pct(t.guests, r.admissions)} | ${f1(t.satSum / Math.max(1, t.left))} | $${f1(t.spend / Math.max(1, t.guests))} | ${(t.rides / Math.max(1, t.guests)).toFixed(2)} | ${k === 'solo' ? '—' : pct(t.sharedRides, t.rides)} | ${dist}`,
      );
    }
  }
  out.push('', '### 等待同伴、提早離園與群組離園（群組模式；單人模式只列提早離園）', '');
  out.push('配置 | 模式 | 平均等待同伴（秒／人） | 提早離園：不開心 | 提早離園：暈眩 | 群組離園原因（組）');
  out.push('--- | --- | --- | --- | --- | ---');
  for (const r of rs) {
    const gl = Object.entries(r.groupLeaves)
      .filter(([, v]) => v > 0)
      .map(([k, v]) => `${{ goal: '達成目標', mood: '不開心', nausea: '暈眩', closing: '閉園' }[k] ?? k} ${v}`)
      .join('、');
    out.push(`${r.layout} | ${r.mode === 'solo' ? '全部單人' : '群組'} | ${r.mode === 'solo' ? '—' : f1(r.waitSum / Math.max(1, r.waitN))} | ${r.earlyMood} | ${r.earlyNausea} | ${r.mode === 'solo' ? '—' : gl || '—'}`);
  }
  out.push('', '### 模擬耗時與尋路（Node，同一台機器；僅供相對比較）', '');
  out.push('配置 | 模式 | 每步平均（µs） | A* 搜尋次數 | 快取命中');
  out.push('--- | --- | --- | --- | ---');
  for (const r of rs) out.push(`${r.layout} | ${r.mode === 'solo' ? '全部單人' : '群組'} | ${f1(r.stepUs)} | ${f0(r.searches)} | ${f0(r.cacheHits)}`);
  void NAMES;
  return out.join('\n');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const rs: RunResult[] = [];
  for (const layout of LAYOUTS) {
    for (const mode of ['solo', 'groups'] as const) {
      const t0 = performance.now();
      rs.push(run(layout, mode));
      console.error(`${layout} ${mode} ${((performance.now() - t0) / 1000).toFixed(1)} s`);
    }
  }
  const md = report(rs);
  console.log(md);
  if (jsonFile) writeFileSync(jsonFile, JSON.stringify(rs, null, 1));
}
