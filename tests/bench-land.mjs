/**
 * Tiny Park Tycoon — M08-C 土地擴建效能比較（正式建置，同時在園上限 50 人）。
 *
 * 同一測試園區（3 項設施、餐飲、廁所、垃圾桶、1 清潔人員＋1 維修技師）＋ 50 名遊客，比較三種土地狀態：
 *  A：初始 32×32（4 塊）
 *  B：部分擴建（+4 塊：B2、D1、C1、B1，不規則 L 形）
 *  C：全部擴建 64×64（16 塊）
 * 每種狀態量測：一般模式（預設視角）與土地模式（整張地圖）的 FPS、Frame、Draw Calls、Triangles、場景物件數；
 * 50 人模擬耗時（ms／模擬秒）；每次購買土地的場景更新耗時（地面＋圍籬＋格線遮罩＋景觀，非整體重建）。
 *
 * 用法：node tests/bench-land.mjs [--skip-build]
 * 注意：headless Chromium + SwiftShader 軟體渲染（CPU 繪圖），FPS 遠低於實體 GPU，不等同真機。
 */
import os from 'node:os';
import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { setupE2E } from './e2e-lib.mjs';

const { SHOTS, check, results, sleep, openPage, T, finish, done, browser } = await setupE2E({
  build: !process.argv.includes('--skip-build'),
  port: 4333,
  outDir: process.env.E2E_OUT ?? 'dist-e2e',
});
const G = (page, fn, arg) => T(page, fn, arg);

const L = 'bench-land';
const ctx = await openPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 }, L);
const { page } = ctx;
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
  window.__TPT__.ops.setReputation(96, 5);
  return ok.every(Boolean) && window.__TPT__.land.setFunds(500000);
});
check(`[${L}] 建造測試園區、Lv.5、資金 $500,000`, built);
await page.getByRole('button', { name: /效能/ }).click();

/** 購買地塊並量測場景更新耗時（與主迴圈相同：sync → onLandChanged） */
const buy = (ids) =>
  G(page, (ids) => {
    const t = window.__TPT__;
    const g = t.game;
    const out = [];
    for (const id of ids) {
      const r = t.land.buy(id);
      const t0 = performance.now();
      const changed = g.world.land.sync();
      if (changed) g.onLandChanged();
      out.push({ id, ok: r.ok, ms: performance.now() - t0 });
    }
    return out;
  }, ids);

const sceneObjects = () => G(page, () => window.__TPT__.save.sceneStats());

async function measure(label) {
  // 一般模式（預設視角）＋ 50 名遊客
  await G(page, () => {
    const t = window.__TPT__;
    t.land.mode(false);
    t.game.rig.reset(false);
  });
  await sleep(3500);
  const normal = await G(page, () => window.__TPT__.perf());
  await page.screenshot({ path: join(SHOTS, `bench-land-${label}.png`) });
  await G(page, () => window.__TPT__.land.mode(true));
  await sleep(3500);
  const landMode = await G(page, () => window.__TPT__.perf());
  await page.screenshot({ path: join(SHOTS, `bench-land-${label}-mode.png`) });
  await G(page, () => window.__TPT__.land.mode(false));
  const sim = await G(page, () => {
    const t = window.__TPT__;
    t.ops.setSpeed(0);
    t.ops.simulate(5);
    const t0 = performance.now();
    let min = Infinity;
    for (let s = 0; s < 60; s++) {
      for (let k = 0; k < 50 && t.game.guests.count < 50; k++) t.game.guests.spawnNow();
      t.ops.simulate(1);
      min = Math.min(min, t.game.guests.count);
    }
    const ms = performance.now() - t0;
    t.ops.setClock(12 * 60);
    t.ops.setSpeed(1);
    return { perSec: ms / 60, min };
  });
  const view = await G(page, () => window.__TPT__.land.view());
  const objects = await sceneObjects();
  return { label, normal, landMode, sim, view, objects };
}

const fill = () =>
  G(page, () => {
    const t = window.__TPT__;
    for (let i = 0; i < 2000 && t.game.guests.count < 50; i++) {
      t.game.guests.spawnNow();
      t.game.guests.simulate(0.1);
    }
    t.ops.setClock(12 * 60);
    return t.game.guests.count;
  });

const rows = [];
// A
const a0 = await measureEmpty('A');
check(`[${L}] 開始營業`, await G(page, () => window.__TPT__.ops.open()));
await G(page, () => window.__TPT__.game.guests.setSpawnRate(1e-6));
check(`[${L}] 50 名遊客`, (await fill()) >= 49);
rows.push({ ...(await measure('A')), empty: a0 });

async function measureEmpty(label) {
  await G(page, () => window.__TPT__.game.rig.reset(false));
  await sleep(3000);
  return { label, perf: await G(page, () => window.__TPT__.perf()) };
}

// 結算後才能購買：模擬到結算，再回到下一日準備中重新開園
async function toPreparing() {
  await G(page, () => {
    const t = window.__TPT__;
    t.ops.simulateUntil('settlement', 4000);
    t.ops.nextDay();
  });
}
await toPreparing();
const buysB = await buy([5, 12, 8, 4]);
check(`[${L}] B：購買 4 塊`, buysB.every((b) => b.ok), JSON.stringify(buysB));
const bEmpty = await measureEmpty('B');
await G(page, () => window.__TPT__.ops.open());
await G(page, () => window.__TPT__.game.guests.setSpawnRate(1e-6));
await fill();
rows.push({ ...(await measure('B')), empty: bEmpty, buys: buysB });
await toPreparing();
const buysC = await buy([0, 1, 2, 6, 3, 7, 11, 15]);
check(`[${L}] C：購買其餘 8 塊`, buysC.every((b) => b.ok), JSON.stringify(buysC));
const cEmpty = await measureEmpty('C');
await G(page, () => window.__TPT__.ops.open());
await G(page, () => window.__TPT__.game.guests.setSpawnRate(1e-6));
await fill();
rows.push({ ...(await measure('C')), empty: cEmpty, buys: buysC });

for (const r of rows) {
  const owned = r.view.ownedRect;
  results.push(
    `ℹ ${r.label}（擁有範圍外接矩形 ${owned.x1 - owned.x0}×${owned.z1 - owned.z0}）：無遊客 Draw Calls ${r.empty.perf.drawCalls}／Tri ${r.empty.perf.triangles.toLocaleString('en-US')}；` +
      `50 人一般模式 FPS ${r.normal.fps.toFixed(1)}、Frame ${r.normal.frameMs.toFixed(0)} ms、Draw Calls ${r.normal.drawCalls}、Tri ${r.normal.triangles.toLocaleString('en-US')}；` +
      `土地模式 FPS ${r.landMode.fps.toFixed(1)}、Draw Calls ${r.landMode.drawCalls}、Tri ${r.landMode.triangles.toLocaleString('en-US')}；` +
      `模擬 ${r.sim.perSec.toFixed(2)} ms／模擬秒（最少 ${r.sim.min} 人）；場景物件 ${r.objects.objects}；樹 ${r.view.trees}、圍籬灌木 ${r.view.fenceBushes}、外框 ${r.view.fenceSegments} 段` +
      (r.buys ? `；每次購買場景更新 ${r.buys.map((b) => b.ms.toFixed(1)).join('／')} ms` : ''),
  );
}
const dc = rows.map((r) => r.normal.drawCalls);
check(`[${L}] 擴建不使 Draw Calls 隨地塊數成長（A→C 增加 ≤ 10）`, dc[2] - dc[0] <= 10, dc.join(' / '));
const objs = rows.map((r) => r.objects.objects);
check(`[${L}] 擴建不增加場景物件數（合併／共用網格，A→C 增加 ≤ 5）`, objs[2] - objs[0] <= 5, objs.join(' / '));
const worst = Math.max(...rows.flatMap((r) => r.buys ?? []).map((b) => b.ms));
check(`[${L}] 每次購買的場景更新 < 250 ms（SwiftShader，非整體重建）`, worst < 250, worst.toFixed(1));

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
await writeFile(join(SHOTS, 'bench-land.json'), JSON.stringify({ hw, rows }, null, 2));
await finish(ctx);
await done();
