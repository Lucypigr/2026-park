/**
 * M11 96×96 土地畫面檢查：土地模式（部分擴建、外圍可購買）與全部擴建後的園區全景。
 * 執行：node tests/shot-m11-land.mjs [--skip-build]（輸出 screenshots/m11-land-*.png）
 */
import { setupE2E } from './e2e-lib.mjs';

const { SHOTS, check, sleep, openPage, T, finish, done } = await setupE2E({ build: !process.argv.includes('--skip-build'), port: 4346 });
const ctx = await openPage({ viewport: { width: 1440, height: 900 } }, 'm11-land');
const { page } = ctx;
await T(page, () => window.__TPT__.land.setFunds(2_000_000));
await T(page, () => window.__TPT__.ops.setReputation(97, 5));
const bought = await T(page, () => [8, 12, 4, 20, 21, 19].map((id) => window.__TPT__.land.buy(id).ok));
check('部分擴建（原有 3 塊＋外圍 3 塊）', bought.every(Boolean), JSON.stringify(bought));
await T(page, () => window.__TPT__.land.mode(true));
await sleep(600);
await T(page, () => window.__TPT__.land.select(18));
await sleep(500);
await page.screenshot({ path: `${SHOTS}/m11-land-mode.png` });
const text = await page.locator('.land-card').innerText();
check('土地面板顯示兩個價格區與剩餘塊數', /原有擴建區/.test(text) && /大型外圍區/.test(text) && /剩餘/.test(text), text.replace(/\s+/g, ' ').slice(0, 300));
await T(page, () => window.__TPT__.land.mode(false));
const all = await T(page, () => {
  const L = window.__TPT__.land;
  const order = [0, 1, 2, 3, 5, 6, 7, 11, 15, 18, 17, 16, 28, 29, 30, 31, 32, 33, 34, 35, 22, 23, 24, 25, 26, 27];
  return order.map((id) => [id, L.buy(id).ok]);
});
check('買滿 36 塊（96×96）', all.every((x) => x[1]), JSON.stringify(all.filter((x) => !x[1])));
const s = await T(page, () => ({ sum: window.__TPT__.land.summary(), view: window.__TPT__.land.view() }));
check('96×96：9,216 格、外框 4 段', s.sum.ownedArea === 9216 && s.view.fenceSegments === 4, JSON.stringify(s));
await T(page, () => {
  const g = window.__TPT__.game;
  g.rig.setPose({ targetX: 16, targetZ: -16, yaw: 0.61, pitch: 0.8, zoom: 0.3 });
});
await sleep(800);
await page.screenshot({ path: `${SHOTS}/m11-land-full.png` });
const perf = await T(page, () => window.__TPT__.save.sceneCounts?.() ?? null);
console.log(JSON.stringify(perf));
await finish(ctx);
done();
