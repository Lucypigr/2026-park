/**
 * M11 渲染分析工具：在與 bench-m10 相同的 64×64 測試園區（dist-bench 建置）中，
 * 依場景分類統計主畫面與陰影 pass 的網格數（≈ Draw Calls）與三角形，用來找出瓶頸。
 * 用法：node tests/profile-scene.mjs [--build]
 */
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setupE2E } from './e2e-lib.mjs';
import { buildBenchPark } from './bench-park.mjs';

const { SHOTS, T, openPage, done, sleep } = await setupE2E({ build: process.argv.includes('--build'), port: 4344, outDir: 'dist-bench', env: { VITE_BENCH_GUESTS: '200' } });
const ctx = await openPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 }, 'profile');
const { page } = ctx;
const big = process.argv.includes('--96');
await buildBenchPark(T, page, { big });
await T(page, () => window.__TPT__.ops.open());
await T(page, () => window.__TPT__.game.guests.setSpawnRate(1e-6));
await T(page, () => {
  const t = window.__TPT__;
  for (let i = 0; i < 3000 && t.game.guests.count < 100; i++) { t.game.guests.spawnNow(); t.game.guests.simulate(0.1); }
  t.ops.setClock(12 * 60);
  const g = t.game;
  g.rig.focus(8, 0, g.rig.limits.minZoom * 1.2, 0);
});
await page.getByRole('button', { name: /效能/ }).click();
await sleep(2500);
const out = await T(page, () => {
  const X = window.__TPT__;
  const scene = X.game.render.scene;
  const cats = {};
  const visible = (o) => { for (let p = o; p; p = p.parent) if (!p.visible) return false; return true; };
  const cat = (o) => {
    const chain = [];
    for (let p = o; p && p !== scene; p = p.parent) chain.unshift(p);
    const top = chain[1]?.name || chain[0]?.name || '?';
    if (top === 'buildings') {
      const f = chain[2]?.name || '?';
      return 'buildings/' + f.replace(/-\d+$/, '').replace(/^facility-/, '');
    }
    return top;
  };
  scene.traverse((o) => {
    if (!(o.isMesh || o.isLine || o.isPoints || o.isSprite) || !visible(o)) return;
    const k = cat(o);
    const c = (cats[k] ??= { meshes: 0, shadow: 0, tris: 0, inst: 0 });
    const n = o.isInstancedMesh ? o.count : 1;
    if (n === 0) return;
    const geo = o.geometry;
    const tris = geo ? (geo.index ? geo.index.count : geo.attributes.position.count) / 3 : 0;
    c.meshes++;
    if (o.castShadow) c.shadow++;
    c.tris += tris * n * (o.castShadow ? 2 : 1);
    if (o.isInstancedMesh) c.inst++;
  });
  const perf = X.perf();
  return { cats, perf };
});
const rows = Object.entries(out.cats).sort((a, b) => b[1].meshes + b[1].shadow - (a[1].meshes + a[1].shadow));
let tm = 0, ts = 0, tt = 0;
for (const [k, v] of rows) { tm += v.meshes; ts += v.shadow; tt += v.tris; console.log(`${k.padEnd(40)} main ${String(v.meshes).padStart(4)}  shadow ${String(v.shadow).padStart(4)}  tris ${Math.round(v.tris).toLocaleString('en-US').padStart(10)}`); }
console.log(`TOTAL main ${tm} shadow ${ts} (=${tm + ts}) tris ${Math.round(tt).toLocaleString('en-US')} | renderer drawCalls ${out.perf.drawCalls} tris ${out.perf.triangles}`);
await writeFile(join(SHOTS, `profile-scene${big ? '-96' : ''}.json`), JSON.stringify(out, null, 2));
await done();
