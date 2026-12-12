/**
 * 模擬耗時基準（Node，固定種子、固定步長）：配置 C（三座設施＋商店＋長椅＋員工）、Lv.3 吸引力，
 * 每個種子營運 3 日，量測 ParkOps.step（含遊客、設施、服務、員工）的耗時。
 * 執行：node --import ./tests/register-ts.mjs tests/bench-sim.ts [輪數=3]
 * 只量測模擬，不含渲染；同一台機器、同一指令比較修改前後。
 */
import { buildPark } from './sim/parkSim.ts';

const SEEDS = [11, 23, 37];
const rounds = Number(process.argv[2] ?? 3);

function once(seed: number) {
  const p = buildPark({ seed, layout: 'C', level: 3 });
  const step = p.guests.config.fixedStep;
  let steps = 0;
  let guestSteps = 0;
  let peak = 0;
  let ms = 0;
  for (let d = 0; d < 3; d++) {
    if (!p.ops.open()) throw new Error('open');
    while (p.ops.phase !== 'settlement' && steps < 1e6) {
      const t0 = performance.now();
      p.ops.step(step);
      ms += performance.now() - t0;
      steps++;
      guestSteps += p.guests.count;
      peak = Math.max(peak, p.guests.count);
    }
    p.ops.nextDay();
  }
  return { steps, guestSteps, peak, ms, admitted: p.ops.reports.reduce((s, r) => s + r.admissions, 0) };
}

// 暖機（JIT）
once(5);
const rows: ReturnType<typeof once>[] = [];
for (let r = 0; r < rounds; r++) for (const s of SEEDS) rows.push(once(s));
const sum = (f: (x: (typeof rows)[number]) => number) => rows.reduce((a, x) => a + f(x), 0);
const steps = sum((x) => x.steps);
const gs = sum((x) => x.guestSteps);
const ms = sum((x) => x.ms);
console.log(`runs=${rows.length} steps=${steps} guestSteps=${gs} peakGuests=${Math.max(...rows.map((x) => x.peak))} admitted/run=${(sum((x) => x.admitted) / rows.length).toFixed(1)}`);
console.log(`total=${ms.toFixed(1)} ms  per-step=${((ms / steps) * 1000).toFixed(2)} µs  per-guest-step=${((ms / gs) * 1000).toFixed(3)} µs`);
