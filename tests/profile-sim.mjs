/**
 * M11 模擬耗時分析：在 bench-m10 的 64×64 測試園區（dist-bench）補滿 N 名遊客後，以 CDP CPU Profiler 記錄
 * ops.simulate 的固定步長推進，輸出自身耗時最高的函式（找出模擬瓶頸用）。
 * 用法：node tests/profile-sim.mjs [--build] [--96] [--n 100]
 */
import { setupE2E } from './e2e-lib.mjs';
import { buildBenchPark } from './bench-park.mjs';

const arg = (k, d) => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : d; };
const N = Number(arg('--n', 100));
const { T, openPage, done } = await setupE2E({ build: process.argv.includes('--build'), port: 4350, outDir: 'dist-bench', env: { VITE_BENCH_GUESTS: '200' } });
const ctx = await openPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 }, 'profile-sim');
const { page } = ctx;
await buildBenchPark(T, page, { big: process.argv.includes('--96') });
await T(page, () => window.__TPT__.ops.open());
await T(page, () => window.__TPT__.game.guests.setSpawnRate(1e-6));
await T(page, (n) => {
  const t = window.__TPT__;
  for (let i = 0; i < 3000 && t.game.guests.count < n; i++) { t.game.guests.spawnNow(); t.game.guests.simulate(0.1); }
  t.ops.setClock(12 * 60);
  t.ops.setSpeed(0);
}, N);
const cdp = await page.context().newCDPSession(page);
await cdp.send('Profiler.enable');
await cdp.send('Profiler.setSamplingInterval', { interval: 100 });
await cdp.send('Profiler.start');
const ms = await T(page, (n) => {
  const t = window.__TPT__;
  const t0 = performance.now();
  for (let s = 0; s < 120; s++) {
    for (let k = 0; k < n && t.game.guests.count < n; k++) t.game.guests.spawnNow();
    t.ops.simulate(1);
  }
  return (performance.now() - t0) / 120;
}, N);
const { profile } = await cdp.send('Profiler.stop');
const self = new Map();
const dt = profile.timeDeltas;
const byId = new Map(profile.nodes.map((n) => [n.id, n]));
const hits = new Map();
for (let i = 0; i < profile.samples.length; i++) hits.set(profile.samples[i], (hits.get(profile.samples[i]) ?? 0) + (dt[i] ?? 0));
let total = 0;
for (const [id, us] of hits) {
  const n = byId.get(id);
  const f = n.callFrame;
  const key = `${f.functionName || '(anon)'} ${f.url.split('/').pop()}:${f.lineNumber}`;
  self.set(key, (self.get(key) ?? 0) + us);
  total += us;
}
console.log(`simulate：${ms.toFixed(2)} ms／模擬秒（${N} 人）`);
for (const [k, us] of [...self].sort((a, b) => b[1] - a[1]).slice(0, 30)) console.log(`${(us / 1000).toFixed(1).padStart(8)} ms ${((us / total) * 100).toFixed(1).padStart(5)}%  ${k}`);
await done();
