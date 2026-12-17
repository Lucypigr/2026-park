/**
 * M11 排隊道畫面檢查：旋轉木馬＋蛇形專用排隊道、營業中遊客排隊、設施面板「排隊」分頁。
 * 執行：node tests/shot-m11-queue.mjs [--skip-build]（輸出 screenshots/m11-queue-*.png）
 */
import { setupE2E } from './e2e-lib.mjs';

const { SHOTS, check, sleep, openPage, T, finish, done } = await setupE2E({ build: !process.argv.includes('--skip-build'), port: 4347 });
const ctx = await openPage({ viewport: { width: 1440, height: 900 } }, 'm11-queue');
const { page } = ctx;
const setup = await T(page, () => {
  const X = window.__TPT__;
  X.land.setFunds(200000);
  const g = X.game;
  const path = X.catalog('stone-path');
  g.buildings.buildPath(path, { x: 15, z: 29 }, { x: 15, z: 22 });
  g.buildings.buildPath(path, { x: 8, z: 22 }, { x: 26, z: 22 });
  const c = g.buildings.place(X.catalog('carousel'), 16, 14, 0);
  g.buildings.buildPath(path, { x: 18, z: 18 }, { x: 18, z: 21 });
  const id = c.ok ? c.placement.id : -1;
  const res = [[17, 20], [14, 20], [14, 19], [12, 19], [12, 21]].map(([x, z]) => X.rides.extendQueue(id, x, z));
  return { id, res: res.map((r) => r.ok || r.reason), q: X.rides.queue(id) };
});
check('排隊道建造成功（蛇形 5 段）', setup.res.every((r) => r === true) && setup.q.issue === null, JSON.stringify(setup));
await T(page, () => window.__TPT__.game.rig.setPose({ targetX: 0, targetZ: 3, yaw: 0.5, pitch: 0.85, zoom: 2.4 }));
await sleep(600);
await page.screenshot({ path: `${SHOTS}/m11-queue-empty.png` });
await T(page, () => window.__TPT__.ops.open());
await T(page, () => window.__TPT__.guests.simulate(150));
await sleep(600);
const q = await T(page, (id) => window.__TPT__.rides.queue(id), setup.id);
check('營業中排隊道上有遊客', q.onPath > 0, JSON.stringify({ onPath: q.onPath, n: q.guests.length, cap: q.capacity }));
await page.screenshot({ path: `${SHOTS}/m11-queue-guests.png` });
await T(page, (id) => { window.__TPT__.game.build.inspect(id); window.__TPT__.game.buildUi.openQueueTab(id); }, setup.id);
await sleep(400);
await page.screenshot({ path: `${SHOTS}/m11-queue-panel.png` });
const text = await page.locator('.context-bar').innerText();
check('排隊分頁顯示專用排隊道與發車設定', /專用排隊道/.test(text) && /最低登乘/.test(text), text.replace(/\s+/g, ' ').slice(0, 300));
await finish(ctx);
done();
