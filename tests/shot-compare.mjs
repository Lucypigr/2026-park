/**
 * M11 最佳化前後畫面比對：同一 64×64 測試園區、無遊客、時間暫停、設施停止姿勢，
 * 固定 4 個鏡頭各截一張圖（像素比 1），供逐像素比較「最佳化不改變美術」。
 * 用法：node tests/shot-compare.mjs <outDir（已建置）> <輸出前綴>
 */
import { join } from 'node:path';
import { setupE2E } from './e2e-lib.mjs';
import { buildBenchPark } from './bench-park.mjs';

const [outDir = 'dist-bench', prefix = 'cmp'] = process.argv.slice(2);
const { SHOTS, T, openPage, done, sleep } = await setupE2E({ build: false, port: 4345, outDir });
const ctx = await openPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 }, 'cmp');
const { page } = ctx;
await buildBenchPark(T, page);
await T(page, () => window.__TPT__.ops.setSpeed?.(0));
const views = [
  { name: 'overview', x: 8, z: 0, zoom: 'min', yaw: 0 },
  { name: 'mech', x: 22, z: 17, zoom: 3, yaw: 0.6 },
  { name: 'coasters', x: 4, z: 10, zoom: 1.6, yaw: -0.4 },
  { name: 'shops', x: 22, z: 25, zoom: 3.5, yaw: 0.3 },
];
for (const v of views) {
  await T(page, (v) => {
    const g = window.__TPT__.game;
    const m = g.park.map;
    g.rig.setPose({ targetX: m.originX + v.x, targetZ: m.originZ + v.z, yaw: 0.61 + v.yaw, pitch: 0.75, zoom: v.zoom === 'min' ? g.rig.limits.minZoom * 1.2 : v.zoom });
  }, v);
  await sleep(1500);
  await page.screenshot({ path: join(SHOTS, `${prefix}-${v.name}.png`) });
}
await done();
