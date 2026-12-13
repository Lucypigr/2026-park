/**
 * M10 設施外觀截圖（開發與報告用）：以正式建置放置新設施，設定動畫進度後截圖。
 * 用法：node tests/shot-rides.mjs [--skip-build] [模型 id…]；輸出 screenshots/m10-ride-*.png。
 * 只截圖、不判定；設施功能的驗收在 e2e-m10*.mjs。
 */
import { join } from 'node:path';
import { setupE2E } from './e2e-lib.mjs';

const args = process.argv.slice(2);
const skip = args.includes('--skip-build');
const only = args.filter((a) => !a.startsWith('--'));
const E = await setupE2E({ build: !skip, port: 4340, outDir: process.env.E2E_OUT || 'dist-e2e' });
const ctx = await E.openPage({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: 1 }, 'shots');
const { page } = ctx;

const RIDES = [
  ['coffee-cups', 3, [0, 0.3, 0.6]],
  ['bumper-cars', 4, [0, 0.35, 0.6]],
  ['swing-chairs', 4, [0, 0.3, 0.5]],
  ['observation-tower', 3, [0, 0.5]],
  ['drop-tower', 3, [0, 0.5, 0.66]],
  ['magic-carpet', 4, [0, 0.4, 0.55]],
  ['extreme-flipper', 4, [0, 0.35, 0.5]],
  ['octopus', 4, [0, 0.4, 0.6]],
].filter(([id]) => !only.length || only.includes(id));

await page.evaluate(() => {
  const T = window.__TPT__;
  T.land.setFunds(500000);
  T.ops.setReputation(90, 4);
});
const RIDERS = args.includes('--riders');
const placed = await page.evaluate(
  ({ list, riders }) => {
    const T = window.__TPT__;
    const g = T.game;
    const path = T.catalog('stone-path');
    // 道路：入口 (15,29) 往北到 (15,7)，橫向 z=7 與 z=14
    g.buildings.buildPath(path, { x: 15, z: 29 }, { x: 15, z: 7 });
    g.buildings.buildPath(path, { x: 0, z: 7 }, { x: 31, z: 7 });
    g.buildings.buildPath(path, { x: 0, z: 14 }, { x: 31, z: 14 });
    const out = [];
    let x = 0;
    let road = 7;
    for (const [id, size] of list) {
      if (x < 15 && x + size > 15) x = 16;
      if (x + size > 31) {
        x = 0;
        road = 14;
      }
      const z = road - size;
      const res = g.buildings.place(T.catalog(id), x, z, 0);
      out.push({ id, ok: res.ok, reason: res.ok ? null : res.reason, pid: res.ok ? res.placement.id : null, x, z, size });
      x += size;
    }
    if (riders) {
      T.ops.open();
      T.guests.simulate(150);
    }
    return out;
  },
  { list: RIDES, riders: RIDERS },
);
console.log(placed.map((p) => `${p.id}:${p.ok ? 'ok' : p.reason}`).join(' '));
if (RIDERS) {
  for (const [id, size] of RIDES) {
    const p = placed.find((q) => q.id === id);
    if (!p?.ok) continue;
    // 等到運轉中段（最多模擬 120 秒）
    const st = await page.evaluate(
      ({ pid, x, z, size }) => {
        const T = window.__TPT__;
        const g = T.game;
        const r = g.guests.rides.get(pid);
        for (let k = 0; k < 1200 && !(r.phase === 'running' && r.timer > r.spec.duration * 0.45); k++) T.guests.simulate(0.1);
        const c = g.park.map.tileCenter(x, z);
        g.rig.focus(c.x + size / 2 - 0.5, c.z + size / 2 - 0.5, Number(window.__ZOOM__ ?? 5), 0);
        T.ops.setSpeed(0);
        return { phase: r.phase, riders: r.seats.filter(Boolean).length };
      },
      p,
    );
    console.log(id, st);
    await E.sleep(600);
    await page.screenshot({ path: join(E.SHOTS, `m10-ride-${id}-riders.png`) });
    await page.evaluate(() => window.__TPT__.ops.setSpeed(1));
  }
  await E.finish(ctx);
  await E.done();
  process.exit(0);
}
for (const [id, size, us] of RIDES) {
  const p = placed.find((q) => q.id === id);
  if (!p?.ok) continue;
  for (const u of us) {
    await page.evaluate(
      ({ pid, x, z, size, u }) => {
        const g = window.__TPT__.game;
        const r = g.guests.rides.get(pid);
        r.anim = r.prevAnim = u;
        const c = g.park.map.tileCenter(x, z);
        g.rig.focus(c.x + size / 2 - 0.5, c.z + size / 2 - 0.5, Number(window.__ZOOM__ ?? 5), 0);
      },
      { pid: p.pid, x: p.x, z: p.z, size, u },
    );
    await E.sleep(500);
    await page.screenshot({ path: join(E.SHOTS, `m10-ride-${id}-${Math.round(u * 100)}.png`) });
  }
}
await E.finish(ctx);
await E.done();
