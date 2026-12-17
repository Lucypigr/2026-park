/**
 * Tiny Park Tycoon — M11 大型園區效能基準（獨立測試建置 dist-bench，VITE_BENCH_GUESTS=200 壓力測試上限，不影響正式遊戲）。
 * 預設 96×96：買下全部 32 塊土地，使用 bench-park.mjs 的 big 配置（64×64 原配置＋東／北／西新區域第二組設施）；
 * --64 改用與 bench-m10 相同的 64×64 配置。高／低畫質 × 50／100／150／200 名遊客：模擬耗時、FPS、Frame、Draw Calls、Triangles。
 * 用法：node tests/bench-m11.mjs [--skip-build] [--64]
 * 注意：headless Chromium + SwiftShader 軟體渲染，FPS 遠低於實體 GPU，不等同真機（也不代表手機效能）。
 */
import os from 'node:os';
import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { setupE2E } from './e2e-lib.mjs';
import { buildBenchPark } from './bench-park.mjs';

const BIG = !process.argv.includes('--64');

const { SHOTS, check, results, sleep, openPage, T, finish, done, browser } = await setupE2E({
  build: !process.argv.includes('--skip-build'),
  port: 4349,
  outDir: 'dist-bench',
  env: { VITE_BENCH_GUESTS: '200' },
});

const L = BIG ? 'bench-m11-96' : 'bench-m11-64';
const ctx = await openPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 }, L);
const { page } = ctx;
const cap = await T(page, () => window.__TPT__.ops.reputation().maxGuests);
check(`[${L}] 獨立測試建置的同時在園上限為 200（壓力測試；正式開放 50／100／150）`, cap === 200, String(cap));

const built = await buildBenchPark(T, page, { big: BIG });
check(`[${L}] 買滿 ${BIG ? '96×96（32 塊）' : '64×64'} 土地`, built.bought.every(Boolean) && (!BIG || built.bought.length === 32), JSON.stringify(built.bought));
check(`[${L}] 建造遊樂設施、雲霄飛車、餐飲與服務設施`, built.roads.every(Boolean) && built.fails.length === 0, built.fails.join(' | ') + JSON.stringify(built.roads));
check(`[${L}] ${built.tested.length} 座雲霄飛車通過測試`, built.tested.every(Boolean), JSON.stringify(built));
results.push(`ℹ 場景：${BIG ? '96×96' : '64×64'}，遊樂設施 ${built.rides} 座`);

await T(page, () => window.__TPT__.ops.open());
// 自動生成幾乎停止：遊客數由 fill() 補滿決定
await T(page, () => window.__TPT__.game.guests.setSpawnRate(1e-6));
await page.getByRole('button', { name: /效能/ }).click();
// 鏡頭拉遠看整個園區（64×64 與 bench-m10 同一位置）
await T(page, (big) => {
  const g = window.__TPT__.game;
  const lim = g.rig.limits;
  if (big) g.rig.focus(((lim.panMinX ?? 0) + (lim.panMaxX ?? 0)) / 2, ((lim.panMinZ ?? 0) + (lim.panMaxZ ?? 0)) / 2, lim.minZoom * 1.2, 0);
  else g.rig.focus(8, 0, lim.minZoom * 1.2, 0);
}, BIG);

const fill = (n) =>
  T(page, (n) => {
    const t = window.__TPT__;
    for (let i = 0; i < 3000 && t.game.guests.count < n; i++) {
      t.game.guests.spawnNow();
      t.game.guests.simulate(0.1);
    }
    t.ops.setClock(12 * 60);
    return t.game.guests.count;
  }, n);

const simCost = (n) =>
  T(page, (n) => {
    const t = window.__TPT__;
    t.ops.setSpeed(0);
    t.ops.simulate(5);
    const t0 = performance.now();
    let min = Infinity;
    let max = 0;
    for (let s = 0; s < 60; s++) {
      for (let k = 0; k < n && t.game.guests.count < n; k++) t.game.guests.spawnNow();
      t.ops.simulate(1);
      min = Math.min(min, t.game.guests.count);
      max = Math.max(max, t.game.guests.count);
    }
    const ms = performance.now() - t0;
    t.ops.setClock(12 * 60);
    t.ops.setSpeed(1);
    return { perSec: ms / 60, min, max, target: n };
  }, n);

const rows = [];
// 遊客數由少到多；每個人數先量高畫質再量低畫質（遊客只能補滿、不能減少，所以不先跑完一種畫質）
for (const n of [50, 100, 150, 200]) {
  const got = await fill(n);
  const sim = await simCost(n);
  for (const quality of ['high', 'low']) {
    await T(page, (q) => window.__TPT__.game.settings.set('quality', q), quality);
    await fill(n);
    await sleep(3000);
    const perf = await T(page, () => window.__TPT__.perf());
    const info = await T(page, () => {
      const X = window.__TPT__;
      return { count: X.game.guests.count, riding: X.rides.list().reduce((a, r) => a + (r.riders ?? 0), 0) };
    });
    rows.push({ quality, n, got, ...info, sim, perf });
    results.push(
      `ℹ ${quality === 'high' ? '高' : '低'}畫質 ${n} 名遊客（補滿 ${got}、模擬期間 ${sim.min}–${sim.max}、渲染時 ${info.count}、搭乘中 ${info.riding}）：模擬 ${sim.perSec.toFixed(2)} ms／模擬秒（${(sim.perSec / 30).toFixed(3)} ms／步），FPS ${perf.fps.toFixed(1)}，Frame ${perf.frameMs.toFixed(0)} ms，Draw Calls ${perf.drawCalls}，Triangles ${perf.triangles.toLocaleString('en-US')}`,
    );
    check(`[${L}] ${quality} ${n} 名遊客補滿`, got >= n * 0.95 && info.count <= n * 1.05 + 2, `${got} / ${info.count}`);
    if (n === 200 || n === 50) await page.screenshot({ path: join(SHOTS, `${L}-${quality}-${n}.png`) });
  }
}
for (const q of ['high', 'low']) {
  const dc = rows.filter((r) => r.quality === q).map((r) => r.perf.drawCalls);
  check(`[${L}] ${q} Draw Calls 不隨遊客數大幅增加（共用 InstancedMesh）`, Math.max(...dc) - Math.min(...dc) <= 12, dc.join(' / '));
}

const hw = {
  cpu: os.cpus()[0]?.model ?? 'unknown',
  cores: os.cpus().length,
  memGB: Math.round(os.totalmem() / 2 ** 30),
  platform: `${os.type()} ${os.release()} ${os.arch()}`,
  node: process.version,
  chromium: browser.version(),
  gl: await T(page, () => {
    const c = document.createElement('canvas').getContext('webgl2');
    const ext = c?.getExtension('WEBGL_debug_renderer_info');
    return ext ? c.getParameter(ext.UNMASKED_RENDERER_WEBGL) : c?.getParameter(c.RENDERER) ?? 'unknown';
  }),
  viewport: '1280×800 @1x',
};
results.push(`ℹ 測試硬體：${hw.cpu}（${hw.cores} 執行緒）、${hw.memGB} GB RAM、${hw.platform}、Node ${hw.node}、Chromium ${hw.chromium}（headless）、WebGL：${hw.gl}、${hw.viewport}`);
await writeFile(join(SHOTS, `${L}.json`), JSON.stringify({ hw, built, rows }, null, 2));
await finish(ctx);
await done();
