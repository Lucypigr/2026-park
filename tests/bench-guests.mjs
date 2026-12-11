/**
 * Tiny Park Tycoon — M08-A 遊客數量效能基準（獨立測試環境，不影響正式遊戲）。
 *
 * 以 VITE_BENCH_GUESTS=200 另外建置到 dist-bench/（正式建置沒有此變數，同時在園上限維持 50 人），
 * 在同一園區（3 項設施、餐飲、廁所、垃圾桶、1 清潔人員＋1 維修技師）測量 50／100／200 名遊客的：
 *  - 模擬耗時：頁面內預熱 5 秒後以固定步長推進 60 秒模擬時間（不渲染），換算每模擬秒毫秒數；
 *  - 渲染：1× 速度實際渲染 3 秒後的 FPS、Frame 時間、Draw Calls、Triangles（PerfMonitor）。
 * 只建立未來擴充的基準；不提高正式遊戲上限，也不做效能重構。
 *
 * 用法：node tests/bench-guests.mjs [--skip-build]
 * 注意：headless Chromium + SwiftShader 軟體渲染（CPU 繪圖），FPS 遠低於實體 GPU，不等同真機。
 */
import os from 'node:os';
import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { setupE2E } from './e2e-lib.mjs';

const { SHOTS, check, results, sleep, openPage, T, finish, done, browser } = await setupE2E({
  build: !process.argv.includes('--skip-build'),
  port: 4331,
  outDir: 'dist-bench',
  env: { VITE_BENCH_GUESTS: '200' },
});
const G = (page, fn, arg) => T(page, fn, arg);

const L = 'bench';
const ctx = await openPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 }, L);
const { page } = ctx;
const cap = await G(page, () => window.__TPT__.ops.reputation().maxGuests);
check(`[${L}] 獨立測試建置的同時在園上限為 200（正式建置為 50）`, cap === 200, String(cap));
const built = await G(page, () => {
  const g = window.__TPT__.game;
  const def = (id) => {
    g.build.selectFacility(id);
    const d = g.build.state.def;
    g.build.cancel();
    return d;
  };
  const path = def('stone-path');
  const ok = [];
  ok.push(g.buildings.buildPath(path, { x: 15, z: 29 }, { x: 15, z: 18 }).ok);
  ok.push(g.buildings.buildPath(path, { x: 8, z: 18 }, { x: 24, z: 18 }).ok);
  ok.push(g.buildings.buildPath(path, { x: 15, z: 22 }, { x: 22, z: 22 }).ok);
  for (const [id, x, z, r] of [
    ['carousel', 16, 14, 0],
    ['ferris-wheel', 8, 15, 0],
    ['pirate-ship', 20, 15, 0],
    ['burger-shop', 12, 19, 2],
    ['drink-shop', 17, 19, 2],
    ['restroom', 20, 20, 0],
    ['trash-bin', 14, 19, 2],
    ['trash-bin', 22, 19, 2],
    ['staff-room', 22, 20, 0],
  ])
    ok.push(g.buildings.place(def(id), x, z, r).ok);
  window.__TPT__.staff.hire(undefined, 'janitor');
  window.__TPT__.staff.hire(undefined, 'mechanic');
  return ok.every(Boolean);
});
check(`[${L}] 建造測試園區`, built);
await G(page, () => window.__TPT__.ops.open());
// 自動生成幾乎停止（只拉長間隔，商店與遊客行為不變）：基準期間的遊客數由 fill() 補滿決定，不會在 50 人階段自行成長到上限
await G(page, () => window.__TPT__.game.guests.setSpawnRate(1e-6));
// 效能面板（PerfMonitor 顯示），高畫質
await page.getByRole('button', { name: /效能/ }).click();

const fill = (n) =>
  G(page, (n) => {
    const t = window.__TPT__;
    for (let i = 0; i < 2000 && t.game.guests.count < n; i++) {
      t.game.guests.spawnNow();
      t.game.guests.simulate(0.1);
    }
    // 營業時間保持在中午，避免基準期間閉園
    t.ops.setClock(12 * 60);
    return t.game.guests.count;
  }, n);

const simCost = (n) =>
  G(page, (n) => {
    const t = window.__TPT__;
    t.ops.setSpeed(0);
    // 自動生成幾乎停止；每模擬秒補回離園的遊客，使人數維持在 n 附近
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
for (const n of [50, 100, 200]) {
  const got = await fill(n);
  const sim = await simCost(n);
  await fill(n);
  await sleep(3000);
  const perf = await G(page, () => window.__TPT__.perf());
  const count = await G(page, () => window.__TPT__.game.guests.count);
  rows.push({ n, got, count, sim, perf });
  results.push(
    `ℹ ${n} 名遊客（補滿 ${got}、模擬期間 ${sim.min}–${sim.max}、渲染時 ${count}）：模擬 ${sim.perSec.toFixed(2)} ms／模擬秒（${(sim.perSec / 30).toFixed(3)} ms／步），FPS ${perf.fps.toFixed(1)}，Frame ${perf.frameMs.toFixed(0)} ms，Draw Calls ${perf.drawCalls}，Triangles ${perf.triangles.toLocaleString('en-US')}`,
  );
  check(`[${L}] ${n} 名遊客補滿`, got >= n * 0.98, String(got));
  await page.screenshot({ path: join(SHOTS, `bench-guests-${n}.png`) });
}
check(`[${L}] Draw Calls 不隨遊客數增加（共用 InstancedMesh）`, Math.max(...rows.map((r) => r.perf.drawCalls)) - Math.min(...rows.map((r) => r.perf.drawCalls)) <= 6, rows.map((r) => r.perf.drawCalls).join(' / '));

const hw = {
  cpu: os.cpus()[0]?.model ?? 'unknown',
  cores: os.cpus().length,
  memGB: Math.round(os.totalmem() / 2 ** 30),
  platform: `${os.type()} ${os.release()} ${os.arch()}`,
  node: process.version,
  chromium: browser.version(),
  gl: await G(page, () => {
    const c = document.createElement('canvas').getContext('webgl2');
    const ext = c?.getExtension('WEBGL_debug_renderer_info');
    return ext ? c.getParameter(ext.UNMASKED_RENDERER_WEBGL) : c?.getParameter(c.RENDERER) ?? 'unknown';
  }),
  viewport: '1280×800 @1x，高畫質，含陰影',
};
results.push(`ℹ 測試硬體：${hw.cpu}（${hw.cores} 執行緒）、${hw.memGB} GB RAM、${hw.platform}、Node ${hw.node}、Chromium ${hw.chromium}（headless）、WebGL：${hw.gl}、${hw.viewport}`);
await writeFile(join(SHOTS, 'bench-guests.json'), JSON.stringify({ hw, rows }, null, 2));
await finish(ctx);
await done();
