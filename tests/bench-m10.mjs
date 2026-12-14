/**
 * Tiny Park Tycoon — M10 效能基準（獨立測試建置，不影響正式遊戲）。
 *
 * 以 VITE_BENCH_GUESTS=200 另外建置到 dist-bench/（正式建置同時在園上限維持 50 人）：
 * 買滿 64×64 土地，建造 15 種遊樂設施中的 12 種新設施（8 種機械式＋4 座雲霄飛車，雲霄飛車先通過測試）、
 * 餐飲、廁所、垃圾桶、員工，開園後在高畫質與低畫質下分別量測 50／100／150／200 名遊客的：
 *  - 模擬耗時：固定步長推進 60 秒模擬時間（不渲染），換算每模擬秒毫秒數；
 *  - 渲染：1× 速度實際渲染 3 秒後的 FPS、Frame 時間、Draw Calls、Triangles（PerfMonitor）。
 *
 * 用法：node tests/bench-m10.mjs [--skip-build]
 * 注意：headless Chromium + SwiftShader 軟體渲染（CPU 繪圖），FPS 遠低於實體 GPU，不等同真機（也不代表手機效能）。
 */
import os from 'node:os';
import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { setupE2E } from './e2e-lib.mjs';

const { SHOTS, check, results, sleep, openPage, T, finish, done, browser } = await setupE2E({
  build: !process.argv.includes('--skip-build'),
  port: 4343,
  outDir: 'dist-bench',
  env: { VITE_BENCH_GUESTS: '200' },
});

const L = 'bench-m10';
const ctx = await openPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 }, L);
const { page } = ctx;
const cap = await T(page, () => window.__TPT__.ops.reputation().maxGuests);
check(`[${L}] 獨立測試建置的同時在園上限為 200（正式建置為 50）`, cap === 200, String(cap));

const built = await T(page, () => {
  const X = window.__TPT__;
  const g = X.game;
  X.land.setFunds(900000);
  X.ops.setReputation(96, 5);
  const bought = [5, 12, 8, 4, 0, 1, 2, 6, 3, 7, 11, 15].map((id) => X.land.buy(id).ok);
  const path = X.catalog('stone-path');
  const roads = [
    [{ x: 15, z: 29 }, { x: 15, z: 12 }],
    [{ x: 0, z: 12 }, { x: 31, z: 12 }],
    [{ x: 0, z: 29 }, { x: 31, z: 29 }],
    [{ x: 16, z: 17 }, { x: 31, z: 17 }],
    [{ x: 16, z: 22 }, { x: 31, z: 22 }],
  ].map(([a, b]) => g.buildings.buildPath(path, a, b).ok);
  const fails = [];
  const put = (id, x, z, rot = 0) => {
    const r = g.buildings.place(X.catalog(id), x, z, rot);
    if (!r.ok) fails.push(`${id}@${x},${z}: ${r.reason}`);
    return r.ok ? r.placement.id : null;
  };
  const coasters = [put('family-coaster', 0, 6), put('wooden-coaster', 7, 4), put('steel-coaster', 17, 2), put('launch-coaster', 0, 19)];
  put('bumper-cars', 16, 13);
  put('swing-chairs', 20, 13);
  put('magic-carpet', 24, 13);
  put('extreme-flipper', 28, 13);
  put('octopus', 16, 18);
  put('coffee-cups', 20, 19);
  put('observation-tower', 24, 19);
  put('drop-tower', 28, 19);
  put('burger-shop', 17, 23, 2);
  put('drink-shop', 20, 23, 2);
  put('restroom', 23, 23, 2);
  put('burger-shop', 26, 23, 2);
  put('drink-shop', 29, 23, 2);
  put('bench', 16, 28, 0);
  put('bench', 18, 28, 0);
  put('trash-bin', 19, 23, 0);
  put('trash-bin', 25, 23, 0);
  put('trash-bin', 31, 23, 0);
  put('staff-room', 16, 25, 2);
  X.staff.hire(undefined, 'janitor');
  X.staff.hire(undefined, 'janitor');
  X.staff.hire(undefined, 'mechanic');
  X.staff.hire(undefined, 'mechanic');
  X.guests.simulate(0.1);
  const tests = coasters.map((id) => (id === null ? null : X.rides.test(id).ok));
  X.guests.simulate(60);
  const tested = coasters.map((id) => (id === null ? false : X.rides.coaster(id).tested));
  return { bought, roads, fails, tests, tested, rides: X.rides.list().length };
});
check(`[${L}] 買滿 64×64 土地`, built.bought.every(Boolean), JSON.stringify(built.bought));
check(`[${L}] 建造 8 種機械式設施＋4 座雲霄飛車、餐飲與服務設施`, built.roads.every(Boolean) && built.fails.length === 0, built.fails.join(' | '));
check(`[${L}] 4 座雲霄飛車通過測試`, built.tested.every(Boolean), JSON.stringify(built));

await T(page, () => window.__TPT__.ops.open());
// 自動生成幾乎停止：遊客數由 fill() 補滿決定
await T(page, () => window.__TPT__.game.guests.setSpawnRate(1e-6));
await page.getByRole('button', { name: /效能/ }).click();
// 鏡頭拉遠看整個 64×64 園區
await T(page, () => {
  const g = window.__TPT__.game;
  g.rig.focus(8, 0, g.rig.limits.minZoom * 1.2, 0);
});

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
    if (n === 200 || n === 50) await page.screenshot({ path: join(SHOTS, `bench-m10-${quality}-${n}.png`) });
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
await writeFile(join(SHOTS, 'bench-m10.json'), JSON.stringify({ hw, built, rows }, null, 2));
await finish(ctx);
await done();
