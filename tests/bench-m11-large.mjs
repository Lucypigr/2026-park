/**
 * Tiny Park Tycoon — M11 大型園區（96×96）效能測試（獨立測試建置 dist-bench，VITE_BENCH_GUESTS=200；正式建置不受影響）。
 *
 * 場景：買滿 36 塊地（原 64×64 的 16 塊＋外圍 20 塊），沿用 bench-m11 的 64×64 設施配置，
 * 另在北側與東西外圍加兩條環狀主路與第二組遊樂設施（8 種機械式設施＋2 座雲霄飛車、2 條專用排隊道路）、餐飲與服務設施。
 * 依同時在園 50／100／150（正式容量）與 200（壓力測試）× 高／低畫質 × 全景／中景量測 Draw Calls、Triangles、Frame、FPS 與模擬耗時。
 *
 * 用法：node tests/bench-m11-large.mjs [--skip-build]
 * 結果寫入 screenshots/bench-m11-large.json。
 * 注意：headless Chromium + SwiftShader 軟體渲染（CPU 繪圖），FPS 遠低於實體 GPU，不等同真機（也不代表手機效能）。
 */
import os from 'node:os';
import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { setupE2E } from './e2e-lib.mjs';

const GUESTS = (process.env.BENCH_GUESTS || '50,100,150,200').split(',').map(Number);
const { SHOTS, check, results, sleep, openPage, T, finish, done, browser } = await setupE2E({
  build: !process.argv.includes('--skip-build'),
  port: Number(process.env.E2E_PORT || 4346),
  outDir: 'dist-bench',
  env: { VITE_BENCH_GUESTS: '200' },
});

const L = 'bench-m11-large';
const ctx = await openPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 }, L);
const { page } = ctx;

const built = await T(page, () => {
  const X = window.__TPT__;
  const g = X.game;
  X.land.setFunds(2_000_000);
  X.ops.setReputation(99, 5);
  // 原 64×64（編號 0–15）→ 外圍東西兩側 → 北側第 2 列 → 北側第 1 列（每塊都與已擁有土地相鄰）
  const order = [5, 12, 8, 4, 0, 1, 2, 6, 3, 7, 11, 15, 28, 29, 30, 31, 32, 33, 34, 35, 23, 24, 25, 26, 22, 27, 16, 17, 18, 19, 20, 21];
  const bought = order.map((id) => X.land.buy(id).ok);
  const path = X.catalog('stone-path');
  const fails = [];
  const road = (a, b) => {
    const r = g.buildings.buildPath(path, a, b);
    if (!r.ok) fails.push(`road ${a.x},${a.z}→${b.x},${b.z}: ${r.reason}`);
  };
  const put = (id, x, z, rot = 0) => {
    const r = g.buildings.place(X.catalog(id), x, z, rot);
    if (!r.ok) fails.push(`${id}@${x},${z}: ${r.reason}`);
    return r.ok ? r.placement.id : null;
  };
  // —— bench-m11 的 64×64 配置（相同） ——
  [
    [{ x: 15, z: 29 }, { x: 15, z: 12 }],
    [{ x: 0, z: 12 }, { x: 31, z: 12 }],
    [{ x: 0, z: 29 }, { x: 31, z: 29 }],
    [{ x: 16, z: 17 }, { x: 31, z: 17 }],
    [{ x: 16, z: 22 }, { x: 31, z: 22 }],
  ].forEach(([a, b]) => road(a, b));
  const coasters = [put('family-coaster', 0, 6), put('wooden-coaster', 7, 4), put('steel-coaster', 17, 2), put('launch-coaster', 0, 19)];
  for (const [id, x, z] of [['bumper-cars', 16, 13], ['swing-chairs', 20, 13], ['magic-carpet', 24, 13], ['extreme-flipper', 28, 13], ['octopus', 16, 18], ['coffee-cups', 20, 19], ['observation-tower', 24, 19], ['drop-tower', 28, 19]]) put(id, x, z);
  for (const [id, x] of [['burger-shop', 17], ['drink-shop', 20], ['restroom', 23], ['burger-shop', 26], ['drink-shop', 29]]) put(id, x, 23, 2);
  put('bench', 16, 28, 0);
  put('bench', 18, 28, 0);
  for (const x of [19, 25, 31]) put('trash-bin', x, 23, 0);
  put('staff-room', 16, 25, 2);
  // —— 96×96 擴建：主幹道向北、兩條東西向主路、東西外圍縱向道路 ——
  road({ x: 32, z: 12 }, { x: 60, z: 12 });
  road({ x: 60, z: 11 }, { x: 60, z: -40 });
  road({ x: -1, z: 12 }, { x: -28, z: 12 });
  road({ x: -28, z: 11 }, { x: -28, z: -40 });
  road({ x: -27, z: -20 }, { x: 59, z: -20 });
  road({ x: -27, z: -40 }, { x: 59, z: -40 });
  // z −20 北側：8 種機械式設施（入口朝南接主路）
  const second = [];
  for (const [id, x] of [['bumper-cars', -26], ['swing-chairs', -21], ['magic-carpet', 20], ['extreme-flipper', 25], ['octopus', 30], ['carousel', 40], ['pirate-ship', 45]]) second.push(put(id, x, -24));
  second.push(put('ferris-wheel', 51, -23));
  // 專用排隊道路：咖啡杯與觀景塔離主路 3 格，排隊道路 3 格接主路；出口另鋪道路
  const cups = put('coffee-cups', 0, -26);
  const tower = put('observation-tower', 6, -26);
  for (const [px] of [[0], [6]]) {
    const q = g.buildings.buildPath(X.catalog('queue-path'), { x: px, z: -23 }, { x: px, z: -21 });
    if (!q.ok) fails.push(`queue @${px}: ${q.reason}`);
    road({ x: px + 2, z: -23 }, { x: px + 2, z: -21 });
  }
  // z −40 北側：兩座雲霄飛車與落體塔
  coasters.push(put('family-coaster', -20, -46), put('wooden-coaster', 30, -48));
  put('drop-tower', 45, -43);
  // 餐飲與服務（z −20 南側，入口朝北）
  for (const [id, x] of [['burger-shop', -24], ['drink-shop', -20], ['restroom', 22], ['burger-shop', 34], ['drink-shop', 50]]) put(id, x, -19, 2);
  for (const x of [-16, 28, 54]) put('trash-bin', x, -19, 0);
  put('staff-room', 40, -19, 2);
  for (let i = 0; i < 4; i++) X.staff.hire(undefined, 'janitor');
  for (let i = 0; i < 3; i++) X.staff.hire(undefined, 'mechanic');
  X.guests.simulate(0.1);
  const tests = coasters.map((id) => (id === null ? null : X.rides.test(id).ok));
  X.guests.simulate(70);
  const tested = coasters.map((id) => (id === null ? false : X.rides.coaster(id).tested));
  const list = X.rides.list();
  return {
    bought,
    owned: X.land.summary().ownedArea,
    fails,
    tests,
    tested,
    rides: list.length,
    queuePaths: list.filter((r) => r.queuePath && r.queuePath.ok).length,
    disconnected: X.build.disconnected?.() ?? [],
    placements: X.build.placements().length,
  };
});
check(`[${L}] 買滿 96×96（36 塊、9,216 格）`, built.bought.every(Boolean) && built.owned === 9216, JSON.stringify([built.bought, built.owned]));
check(`[${L}] 建造：25 座遊樂設施（含 6 座雲霄飛車、2 條專用排隊道路）、餐飲與服務設施`, built.fails.length === 0 && built.rides === 25 && built.queuePaths === 2, JSON.stringify({ fails: built.fails, rides: built.rides, q: built.queuePaths }));
check(`[${L}] 6 座雲霄飛車通過測試`, built.tested.every(Boolean), JSON.stringify(built.tested));

await T(page, () => window.__TPT__.ops.open());
await T(page, () => window.__TPT__.game.guests.setSpawnRate(1e-6));
await page.getByRole('button', { name: /效能/ }).click();

const CAMS = ['wide', 'mid'];
const setCam = (name) =>
  T(page, (name) => {
    const g = window.__TPT__.game;
    if (name === 'wide') g.rig.focus(16, -16, g.rig.limits.minZoom * 1.2, 0);
    else g.rig.focus(22, 16, 2.2, 0);
  }, name);

const fill = (n) =>
  T(page, (n) => {
    const t = window.__TPT__;
    for (let i = 0; i < 4000 && t.game.guests.count < n; i++) {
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

const sample = async () => {
  await sleep(2500);
  const xs = [];
  for (let i = 0; i < 3; i++) {
    await sleep(1200);
    xs.push(await T(page, () => window.__TPT__.perf()));
  }
  const avg = (k) => xs.reduce((a, x) => a + x[k], 0) / xs.length;
  return { fps: avg('fps'), frameMs: avg('frameMs'), drawCalls: Math.round(avg('drawCalls')), triangles: Math.round(avg('triangles')), detail: xs[0].guestDetail ?? 'n/a' };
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
      rows.push({ n, stress: n > 150, quality, cam, count, simMsPerSec: sim.perSec, ...perf });
      results.push(
        `ℹ 96×96 ${n > 150 ? '壓力測試 ' : ''}${quality === 'high' ? '高' : '低'}畫質 ${cam} ${n} 人（渲染時 ${count}）：模擬 ${sim.perSec.toFixed(2)} ms／模擬秒，FPS ${perf.fps.toFixed(2)}，Frame ${perf.frameMs.toFixed(0)} ms，Draw Calls ${perf.drawCalls}，Triangles ${perf.triangles.toLocaleString('en-US')}，遊客細節 ${perf.detail}`,
      );
      if (quality === 'high' && (n === 150 || n === GUESTS[0])) await page.screenshot({ path: join(SHOTS, `bench-m11-large-${cam}-${n}.png`) });
    }
    check(`[${L}] ${quality} ${n} 名遊客補滿`, got >= n * 0.95, String(got));
  }
}

const hw = {
  cpu: os.cpus()[0]?.model ?? 'unknown',
  cores: os.cpus().length,
  memGB: Math.round(os.totalmem() / 2 ** 30),
  platform: `${os.type()} ${os.release()} ${os.arch()}`,
  chromium: browser.version(),
  gl: await T(page, () => {
    const c = document.createElement('canvas').getContext('webgl2');
    const ext = c?.getExtension('WEBGL_debug_renderer_info');
    return ext ? c.getParameter(ext.UNMASKED_RENDERER_WEBGL) : c?.getParameter(c.RENDERER) ?? 'unknown';
  }),
  viewport: '1280×800 @1x',
};
results.push(`ℹ 測試硬體：${hw.cpu}（${hw.cores} 執行緒）、${hw.memGB} GB RAM、${hw.platform}、Chromium ${hw.chromium}（headless）、WebGL：${hw.gl}、${hw.viewport}`);
await writeFile(join(SHOTS, 'bench-m11-large.json'), JSON.stringify({ hw, built, rows }, null, 2));
await finish(ctx);
await done();
