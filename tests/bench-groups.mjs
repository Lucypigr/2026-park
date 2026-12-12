/**
 * Tiny Park Tycoon — M09-C 群組遊客效能比較（正式建置，同時在園上限 50 人）。
 *
 * 同一測試園區（3 項設施、餐飲、廁所、垃圾桶、1 清潔人員＋1 維修技師），分別以
 *  solo：全部單人（M09-B 以前的生成）
 *  groups：群組遊客（正式遊戲）
 * 讓園區自然生成到約 50 人後，量測：預設視角的 FPS、Frame、Draw Calls、Triangles；
 * 50 人模擬耗時（ms／模擬秒，60 模擬秒）與該期間的 A* 搜尋次數、快取命中。
 * 兩種模式各使用獨立的瀏覽器分頁與儲存空間，依序執行（不同時量測）。
 *
 * 用法：node tests/bench-groups.mjs [--skip-build]
 * 注意：headless Chromium + SwiftShader 軟體渲染（CPU 繪圖），FPS 遠低於實體 GPU，不等同真機。
 */
import os from 'node:os';
import { join } from 'node:path';
import { setupE2E } from './e2e-lib.mjs';

const { SHOTS, check, sleep, openPage, T, finish, done } = await setupE2E({
  build: !process.argv.includes('--skip-build'),
  port: 4337,
  outDir: process.env.E2E_OUT ?? 'dist-e2e',
});
const G = (page, fn, arg) => T(page, fn, arg);

async function setup(page, mode) {
  return G(
    page,
    (mode) => {
      const t = window.__TPT__;
      const g = t.game;
      const def = (id) => {
        g.build.selectFacility(id);
        const d = g.build.state.def;
        g.build.cancel();
        return d;
      };
      const path = def('stone-path');
      const ok = [t.guests.setGroupMode(mode)];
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
      t.staff.hire(undefined, 'janitor');
      t.staff.hire(undefined, 'mechanic');
      t.ops.setReputation(96, 5);
      ok.push(t.ops.open());
      return ok.every(Boolean) && t.guests.groupMode() === mode;
    },
    mode,
  );
}

/** 自然生成到 ≥ 48 人（最多 600 模擬秒），時鐘固定在中午 */
const fill = (page) =>
  G(page, () => {
    const t = window.__TPT__;
    for (let s = 0; s < 600 && t.game.guests.count < 48; s++) {
      t.game.guests.simulate(1);
      if (s % 60 === 0) t.ops.setClock(12 * 60);
    }
    t.ops.setClock(12 * 60);
    return t.game.guests.count;
  });

async function measure(mode) {
  const L = `bench-groups-${mode}`;
  const ctx = await openPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 }, L);
  const { page } = ctx;
  check(`[${L}] 建造測試園區、${mode === 'solo' ? '全部單人' : '群組'}模式、開始營業`, await setup(page, mode));
  await page.getByRole('button', { name: /效能/ }).click();
  const n = await fill(page);
  check(`[${L}] 在園約 50 人（${n}）`, n >= 48);
  await G(page, () => window.__TPT__.game.rig.reset(false));
  await sleep(4000);
  const perf = await G(page, () => window.__TPT__.perf());
  await page.screenshot({ path: join(SHOTS, `bench-groups-${mode}.png`) });
  // 模擬耗時：3 段 × 60 模擬秒取中位數（同一頁面、暫停渲染推進）
  const sim = await G(page, () => {
    const t = window.__TPT__;
    const gm = t.game.guests;
    t.ops.setSpeed(0);
    const pf = gm.pathfinder.stats;
    const s0 = pf.searches;
    const h0 = pf.cacheHits;
    let min = Infinity;
    let sum = 0;
    let n = 0;
    const per = [];
    for (let k = 0; k < 3; k++) {
      t.ops.setClock(12 * 60);
      const t0 = performance.now();
      for (let s = 0; s < 60; s++) {
        t.guests.simulate(1);
        min = Math.min(min, gm.count);
        sum += gm.count;
        n++;
      }
      per.push((performance.now() - t0) / 60);
    }
    per.sort((a, b) => a - b);
    t.ops.setClock(12 * 60);
    t.ops.setSpeed(1);
    return { perSec: per[1], samples: per, min, avg: sum / n, searches: (pf.searches - s0) / 3, cacheHits: (pf.cacheHits - h0) / 3, groups: [...gm.groupList].length };
  });
  await finish(ctx);
  return { mode, n, perf, sim };
}

const rows = [await measure('solo'), await measure('groups')];
console.log(`\n機器：${os.cpus()[0]?.model ?? '?'} × ${os.cpus().length}；headless Chromium + SwiftShader（軟體渲染）`);
console.log('模式 | 在園 | 群組數 | FPS | Frame (ms) | Draw Calls | Triangles | 模擬 ms／模擬秒（中位數，3 段） | 每 60 秒 A* 搜尋 | 快取命中');
console.log('--- | --- | --- | --- | --- | --- | --- | --- | --- | ---');
for (const r of rows) {
  const p = r.perf;
  console.log(
    `${r.mode === 'solo' ? '全部單人' : '群組'} | ${r.sim.avg.toFixed(1)}（最少 ${r.sim.min}） | ${r.sim.groups} | ${p.fps?.toFixed?.(1) ?? p.fps} | ${p.frameMs?.toFixed?.(1) ?? p.frameMs} | ${p.drawCalls} | ${p.triangles?.toLocaleString?.('en-US') ?? p.triangles} | ${r.sim.perSec.toFixed(2)}（${r.sim.samples.map((x) => x.toFixed(2)).join('／')}） | ${r.sim.searches.toFixed(1)} | ${r.sim.cacheHits.toFixed(1)}`,
  );
}
console.log(JSON.stringify(rows));
const [a, b] = rows;
check('群組模式 Draw Calls 與單人相同（共用 InstancedMesh，兒童只改縮放）', a.perf.drawCalls === b.perf.drawCalls, `${a.perf.drawCalls} vs ${b.perf.drawCalls}`);
await done();
