/**
 * M10 雲霄飛車外觀截圖（開發與報告用）：以正式建置放置四座雲霄飛車，設定列車位置後截圖。
 * 用法：node tests/shot-coasters.mjs [--skip-build] [--riders] [模型 id…]；輸出 screenshots/m10-coaster-*.png。
 * 只截圖、不判定；功能驗收在 e2e-coasters.mjs。
 */
import { join } from 'node:path';
import { setupE2E } from './e2e-lib.mjs';

const args = process.argv.slice(2);
const skip = args.includes('--skip-build');
const RIDERS = args.includes('--riders');
const only = args.filter((a) => !a.startsWith('--'));
const E = await setupE2E({ build: !skip, port: 4341, outDir: process.env.E2E_OUT || 'dist-e2e' });
const ctx = await E.openPage({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: 1 }, 'coasters');
const { page } = ctx;

// [模型, x, z, 寬, 深, 視角縮放, 偏航]
const SPOTS = [
  ['family-coaster', 0, 6, 7, 6, 8, 0],
  ['wooden-coaster', 7, 4, 10, 8, 6, 0],
  ['steel-coaster', 17, 2, 12, 10, 5.5, 0],
  ['launch-coaster', 0, 19, 14, 10, 5, 0],
].filter(([id]) => !only.length || only.includes(id));

page.on('pageerror', (e) => console.log('PAGEERROR', e.message));
const placed = await page.evaluate(
  ({ list, riders }) => {
    const T = window.__TPT__;
    T.land.setFunds(500000);
    T.ops.setReputation(95, 4);
    const g = T.game;
    const path = T.catalog('stone-path');
    g.buildings.buildPath(path, { x: 15, z: 29 }, { x: 15, z: 12 });
    g.buildings.buildPath(path, { x: 0, z: 12 }, { x: 31, z: 12 });
    g.buildings.buildPath(path, { x: 0, z: 29 }, { x: 31, z: 29 });
    const out = [];
    for (const [id, x, z] of list) {
      const res = g.buildings.place(T.catalog(id), x, z, 0);
      out.push({ id, ok: res.ok, reason: res.ok ? null : res.reason, pid: res.ok ? res.placement.id : null });
    }
    T.guests.simulate(0.1);
    for (const p of out) if (p.ok) p.test = T.rides.test(p.pid);
    T.guests.simulate(60);
    for (const p of out) if (p.ok) p.info = T.rides.coaster(p.pid);
    if (riders) {
      T.ops.open();
      T.guests.simulate(200);
    }
    return out;
  },
  { list: SPOTS, riders: RIDERS },
);
for (const p of placed) console.log(p.id, p.ok ? 'ok' : p.reason, JSON.stringify(p.test), JSON.stringify(p.info?.result?.issues ?? null), p.info?.tested);

for (const [id, x, z, w, d, zoom, yaw] of SPOTS) {
  const p = placed.find((q) => q.id === id);
  if (!p?.ok) continue;
  const fracs = RIDERS ? [null] : [0, 0.3, 0.55, 'all'];
  for (const f of fracs) {
    const st = await page.evaluate(
      ({ pid, x, z, w, d, zoom, yaw, f }) => {
        const T = window.__TPT__;
        const g = T.game;
        const r = g.guests.rides.get(pid);
        if (f === null) {
          for (let k = 0; k < 1500 && !(r.phase === 'running' && r.timer > r.coaster.lap.duration * 0.4); k++) T.guests.simulate(0.1);
        } else if (f === 'all') {
          zoom = 3.4;
        } else {
          const L = r.coaster.lap.s[r.coaster.lap.s.length - 1];
          r.anim = r.prevAnim = L * f;
        }
        const c = g.park.map.tileCenter(x, z);
        g.rig.focus(c.x + w / 2 - 0.5, c.z + d / 2 - 0.5, zoom, 0);
        void yaw;
        return { phase: r.phase, riders: r.seats.filter(Boolean).length };
      },
      { pid: p.pid, x, z, w, d, zoom, yaw, f },
    );
    // 先以正常速度繪製數個影格（就座過渡），再暫停截圖
    if (f === null) {
      await E.sleep(2500);
      await page.evaluate(() => window.__TPT__.ops.setSpeed(0));
    }
    await E.sleep(700);
    const name = `m10-coaster-${id}-${f === null ? 'riders' : f === 'all' ? 'all' : Math.round(f * 100)}.png`;
    console.log(name, JSON.stringify(st));
    await page.screenshot({ path: join(E.SHOTS, name) });
    if (f === null) await page.evaluate(() => window.__TPT__.ops.setSpeed(1));
  }
}
await E.finish(ctx);
await E.done();
