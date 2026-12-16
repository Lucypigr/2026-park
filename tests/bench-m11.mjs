/**
 * Tiny Park Tycoon — M11 渲染效能前後比較（獨立測試建置，不影響正式遊戲）。
 *
 * 同一個 64×64 場景（與 bench-m10 相同配置：12 種新設施含 4 座雲霄飛車、餐飲、服務、員工）、同一鏡頭、
 * 同一畫質與遊客數，比較 v0.5.0 基準建置與目前建置的 Draw Calls、Triangles、Frame 時間、FPS 與模擬耗時。
 *
 * 用法：
 *   node tests/bench-m11.mjs [--skip-build]                      目前程式（VITE_BENCH_GUESTS=200 建置到 dist-bench/）
 *   BENCH_DIST=dist-bench-v050 BENCH_LABEL=v0.5.0 node tests/bench-m11.mjs   以 v0.5.0 同樣方式建置的基準
 * 結果寫入 screenshots/bench-m11-<label>.json。
 * 注意：headless Chromium + SwiftShader 軟體渲染（CPU 繪圖），FPS 遠低於實體 GPU，不等同真機（也不代表手機效能）。
 */
import os from 'node:os';
import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { setupE2E } from './e2e-lib.mjs';

const DIST = process.env.BENCH_DIST || 'dist-bench';
const LABEL = process.env.BENCH_LABEL || 'current';
const GUESTS = (process.env.BENCH_GUESTS || '50,100,150,200').split(',').map(Number);
const { SHOTS, check, results, sleep, openPage, T, finish, done, browser } = await setupE2E({
  build: DIST === 'dist-bench' && !process.argv.includes('--skip-build'),
  port: Number(process.env.E2E_PORT || 4344),
  outDir: DIST,
  env: { VITE_BENCH_GUESTS: '200' },
});

const L = `bench-m11-${LABEL}`;
const ctx = await openPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 }, L);
const { page } = ctx;
const cap = await T(page, () => window.__TPT__.ops.reputation().maxGuests);
check(`[${L}] 獨立測試建置的同時在園上限為 200`, cap === 200, String(cap));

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
await T(page, () => window.__TPT__.game.guests.setSpawnRate(1e-6));
await page.getByRole('button', { name: /效能/ }).click();

/** 兩個固定鏡頭：全景（整個 64×64）與中景（設施區） */
const CAMS = ['wide', 'mid'];
const setCam = (name) =>
  T(page, (name) => {
    const g = window.__TPT__.game;
    if (name === 'wide') g.rig.focus(8, 0, g.rig.limits.minZoom * 1.2, 0);
    else g.rig.focus(22, 16, 2.2, 0);
  }, name);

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
    for (let s = 0; s < 60; s++) {
      for (let k = 0; k < n && t.game.guests.count < n; k++) t.game.guests.spawnNow();
      t.ops.simulate(1);
    }
    const ms = performance.now() - t0;
    t.ops.setClock(12 * 60);
    t.ops.setSpeed(1);
    return { perSec: ms / 60 };
  }, n);

/** 3 次取樣（每次 1.2 秒）取平均，降低軟體渲染的抖動 */
const sample = async () => {
  await sleep(2500);
  const xs = [];
  for (let i = 0; i < 3; i++) {
    await sleep(1200);
    xs.push(await T(page, () => window.__TPT__.perf()));
  }
  const avg = (k) => xs.reduce((a, x) => a + x[k], 0) / xs.length;
  return { fps: avg('fps'), frameMs: avg('frameMs'), drawCalls: Math.round(avg('drawCalls')), triangles: Math.round(avg('triangles')), detail: xs[0].guestDetail ?? 'n/a', ppu: xs[0].ppu ?? null };
};

const rows = [];
for (const n of GUESTS) {
  const got = await fill(n);
  const sim = await simCost(n);
  for (const quality of ['high', 'low']) {
    await T(page, (q) => window.__TPT__.game.settings.set('quality', q), quality);
    for (const cam of CAMS) {
      await setCam(cam);
      await fill(n);
      const perf = await sample();
      const count = await T(page, () => window.__TPT__.game.guests.count);
      rows.push({ label: LABEL, n, quality, cam, count, simMsPerSec: sim.perSec, ...perf });
      results.push(
        `ℹ ${LABEL} ${quality === 'high' ? '高' : '低'}畫質 ${cam} ${n} 人（渲染時 ${count}）：模擬 ${sim.perSec.toFixed(2)} ms／模擬秒，FPS ${perf.fps.toFixed(2)}，Frame ${perf.frameMs.toFixed(0)} ms，Draw Calls ${perf.drawCalls}，Triangles ${perf.triangles.toLocaleString('en-US')}，遊客細節 ${perf.detail}`,
      );
      if (n === 100 && quality === 'high') await page.screenshot({ path: join(SHOTS, `bench-m11-${LABEL}-${cam}-100.png`) });
    }
    check(`[${L}] ${quality} ${n} 名遊客補滿`, got >= n * 0.95, String(got));
  }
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
results.push(`ℹ 測試硬體：${hw.cpu}（${hw.cores} 執行緒）、${hw.memGB} GB RAM、${hw.platform}、Chromium ${hw.chromium}（headless）、WebGL：${hw.gl}、${hw.viewport}`);
await writeFile(join(SHOTS, `bench-m11-${LABEL}.json`), JSON.stringify({ label: LABEL, dist: DIST, hw, built, rows }, null, 2));
await finish(ctx);
await done();
