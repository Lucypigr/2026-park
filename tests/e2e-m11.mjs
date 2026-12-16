/**
 * M11 大型園區、人流管理與營運最佳化 e2e（正式子路徑建置）：
 *  - 容量：新遊戲 100（標準）、營運面板切換 150（只在準備中／結算）、營業中不可調整、存檔保存；v0.5.0 舊存檔為 50 並提示
 *  - 96×96：土地面板最大 9,216 格、外圍地塊經介面確認購買（Lv.4 $25,000）、外圍土地可建造
 *  - 專用排隊道路：設施面板排隊模式／容量組成、「延伸排隊道路」進入排隊道路工具、遊客在排隊道路上排隊、
 *    有遊客的排隊道路不可拆除、存檔保存所屬設施並重新整理後仍有效
 *  - 出發條件：設施面板按鈕設定最低載客 50%／最長等待 15 秒，存檔保存
 *  - 熱區圖：工具列按鈕、5 種模式、圖例；固定模擬時間取樣；切換不改變時間、資金、遊客
 *  - 經營分析：結算後分頁數值與除錯介面一致、回收期標示估算（1 日樣本不足顯示無法估算）
 *  - 資金＝起始＋累計淨額
 *  - 手機直向／橫向（模擬，不等同真機）：設施面板出發條件、熱區圖、經營分析排版不重疊、不溢出
 * 用法：node tests/e2e-m11.mjs [--skip-build] [--only desktop|mobile|legacy]
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setupE2E, ROOT } from './e2e-lib.mjs';

const skip = process.argv.includes('--skip-build');
const onlyArg = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1] : null;
const only = (k) => !onlyArg || onlyArg === k;
const { SHOTS, check, sleep, openPage, T, layoutCheck, finish, done } = await setupE2E({ build: !skip, port: Number(process.env.E2E_PORT ?? 4347), outDir: 'dist-e2e' });
const G = T;

/** 測試園區：咖啡杯（蛇形 5 格排隊道路）、旋轉木馬（直線 3 格排隊道路）、碰碰車（簡易排隊）、餐飲與服務 */
async function buildPark(page) {
  return G(page, () => {
    const X = window.__TPT__;
    const g = X.game;
    const b = g.buildings;
    X.land.setFunds(600000);
    const def = (id) => X.catalog(id);
    const out = [];
    out.push(b.buildPath(def('stone-path'), { x: 15, z: 29 }, { x: 15, z: 23 }).ok);
    out.push(b.buildPath(def('stone-path'), { x: 3, z: 23 }, { x: 27, z: 23 }).ok);
    const cups = b.place(def('coffee-cups'), 6, 17, 0);
    const car = b.place(def('carousel'), 18, 16, 0);
    const bump = b.place(def('bumper-cars'), 10, 19, 0);
    out.push(cups.ok, car.ok, bump.ok);
    for (const [x, z] of [[6, 20], [5, 20], [4, 20], [4, 21], [4, 22]]) out.push(b.place(def('queue-path'), x, z, 0).ok);
    out.push(b.buildPath(def('queue-path'), { x: 19, z: 20 }, { x: 19, z: 22 }).ok);
    out.push(b.buildPath(def('stone-path'), { x: 8, z: 20 }, { x: 8, z: 22 }).ok);
    out.push(b.buildPath(def('stone-path'), { x: 20, z: 20 }, { x: 20, z: 22 }).ok);
    out.push(b.place(def('burger-shop'), 16, 24, 1).ok);
    out.push(b.place(def('restroom'), 13, 24, 3).ok);
    out.push(b.place(def('trash-bin'), 21, 24, 0).ok);
    return { ok: out.every(Boolean), out, cups: cups.ok ? cups.placement.id : null, car: car.ok ? car.placement.id : null, bump: bump.ok ? bump.placement.id : null };
  });
}

const rideOf = (page, id) => G(page, (id) => window.__TPT__.rides.list().find((r) => r.id === id), id);
const fingerprint = (page) =>
  G(page, () => {
    const X = window.__TPT__;
    const g = X.game;
    return JSON.stringify({ money: g.state.money, time: g.guests.time, minute: X.ops.state().minute, fin: g.finance.count, net: g.finance.net, guests: [...g.guests.all].map((x) => [x.id, x.state, x.x.toFixed(5), x.z.toFixed(5)]) });
  });

async function openOps(page, tab, tap = false) {
  if (!(await page.locator('.ops-card').isVisible())) {
    if (tap) await page.tap('[data-action="open-ops"]');
    else await page.click('[data-action="open-ops"]');
  }
  const t = page.locator('.ops-tab', { hasText: tab });
  if (tap) await t.tap();
  else await t.click();
  await sleep(300);
}

// ———————————————————— 桌面 ————————————————————
if (only('desktop')) {
  const L = 'm11-desktop';
  const ctx = await openPage({ viewport: { width: 1440, height: 900 } }, L);
  const { page } = ctx;

  // —— 容量 ——
  let cap = await G(page, () => window.__TPT__.ops.capacity());
  check(`[${L}] 新遊戲預設容量 100（標準）`, cap.setting === 100 && cap.effective === 100 && cap.legacyHint === null, JSON.stringify(cap));
  await openOps(page, '營運');
  check(`[${L}] 營運面板：容量選項「標準 100」已選取`, (await page.getAttribute('[data-cap="100"]', 'aria-checked')) === 'true');
  await page.click('[data-cap="150"]');
  await sleep(300);
  cap = await G(page, () => window.__TPT__.ops.capacity());
  check(`[${L}] 介面切換容量 150（大型）`, cap.setting === 150 && cap.effective === 150 && (await page.getAttribute('[data-cap="150"]', 'aria-checked')) === 'true', JSON.stringify(cap));
  await page.screenshot({ path: join(SHOTS, 'm11-capacity.png') });
  await G(page, () => window.__TPT__.game.opsPanel.close());

  // —— 96×96 土地：內圈以除錯介面購買，外圍經介面確認 ——
  await G(page, () => window.__TPT__.ops.setReputation(95, 4));
  const built = await buildPark(page);
  check(`[${L}] 建造測試園區（兩條專用排隊道路）`, built.ok, JSON.stringify(built.out));
  const inner = await G(page, () => [5, 12, 8, 4, 0, 1, 2, 6, 3, 7, 11, 15].map((id) => window.__TPT__.land.buy(id).ok));
  check(`[${L}] 原 64×64 擴建完成`, inner.every(Boolean), JSON.stringify(inner));
  await page.click('[data-action="open-land"]');
  await sleep(1000);
  let lt = await page.locator('.land-card').innerText();
  check(`[${L}] 土地面板：最大 9,216 格、12 / 32、外圍 $25,000`, lt.includes('9,216') && lt.includes('12 / 32') && lt.includes('$25,000'), lt.replace(/\s+/g, ' ').slice(0, 200));
  await G(page, () => window.__TPT__.land.select(28));
  await sleep(400);
  const m0 = await G(page, () => window.__TPT__.game.state.money);
  await page.click('.land-card [data-act="buy"]');
  await sleep(300);
  await page.click('.land-card [data-act="confirm"]');
  await sleep(800);
  const lsum = await G(page, () => ({ owned: window.__TPT__.land.owned(), s: window.__TPT__.land.summary(), money: window.__TPT__.game.state.money }));
  check(`[${L}] 介面確認購買外圍地塊 28（Lv.4、$25,000）`, lsum.owned.includes(28) && m0 - lsum.money === 25000 && lsum.s.ownedArea === 4096 + 256, JSON.stringify({ d: m0 - lsum.money, a: lsum.s.ownedArea }));
  await page.screenshot({ path: join(SHOTS, 'm11-land96.png') });
  await page.keyboard.press('Escape');
  await sleep(500);
  const outer = await G(page, () => {
    const g = window.__TPT__.game;
    return [g.buildings.place(window.__TPT__.catalog('bench'), -30, -20, 0).ok, g.buildings.place(window.__TPT__.catalog('bench'), -30, -40, 0).ok];
  });
  check(`[${L}] 外圍土地可建造，未擁有的外圍拒絕`, outer[0] && !outer[1], JSON.stringify(outer));

  // —— 排隊道路：設施面板 ——
  await G(page, (id) => window.__TPT__.game.build.inspect(id), built.cups);
  await sleep(600);
  let ctxText = await page.locator('.context-bar').innerText();
  check(`[${L}] 設施面板：排隊道路 5 格、排隊容量 10 人、容量組成`, /排隊道路 5\s*格/.test(ctxText) && /10 人/.test(ctxText) && /5×2＝10/.test(ctxText), ctxText.replace(/\s+/g, ' ').slice(0, 300));
  const q0 = await rideOf(page, built.cups);
  check(`[${L}] 排隊上限＝長度 × 2（10）`, q0.queueMax === 10 && q0.queuePath?.ok === true, JSON.stringify(q0.queuePath));
  // —— 出發條件：介面按鈕 ——
  check(`[${L}] 預設出發條件為標準`, q0.dispatch === null);
  check(`[${L}] 標準時「最長等待」按鈕停用`, await page.locator('[aria-label^="最長等待 15 秒"]').isDisabled());
  await page.click('[aria-label="最低載客率 50%"]');
  await sleep(300);
  await page.click('[aria-label="最長等待 15 秒"]');
  await sleep(300);
  const d1 = await rideOf(page, built.cups);
  check(`[${L}] 介面設定出發條件：最低載客 50%、最長等待 15 秒`, d1.dispatch?.minLoad === 0.5 && d1.dispatch?.maxWait === 15, JSON.stringify(d1.dispatch));
  check(`[${L}] 按鈕狀態 aria-pressed`, (await page.getAttribute('[aria-label="最低載客率 50%"]', 'aria-pressed')) === 'true' && (await page.getAttribute('[aria-label="最長等待 15 秒"]', 'aria-pressed')) === 'true');
  await page.screenshot({ path: join(SHOTS, 'm11-ride-panel.png') });
  // 「延伸排隊道路」進入排隊道路工具
  await page.click('.context-bar [data-action="ride-queue"], .context-bar button:has-text("延伸排隊道路")');
  await sleep(300);
  const tool = await G(page, () => window.__TPT__.game.build.state.def?.id ?? null);
  check(`[${L}] 「延伸排隊道路」進入專用排隊道路工具`, tool === 'queue-path', String(tool));
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await sleep(300);
  // 簡易排隊（沒有排隊道路的設施）
  const bq = await rideOf(page, built.bump);
  check(`[${L}] 沒有排隊道路的設施維持簡易排隊`, bq.queuePath === null && bq.queueMax > 0, JSON.stringify(bq.queuePath));

  // —— 熱區圖 ——
  await page.click('[data-action="open-heatmap"]');
  await sleep(500);
  check(`[${L}] 工具列「熱區」：開啟熱區圖面板（aria-pressed）`, (await page.locator('.heat-card').isVisible()) && (await page.getAttribute('[data-action="open-heatmap"]', 'aria-pressed')) === 'true');
  const modes = await page.locator('.heat-mode').allInnerTexts();
  check(`[${L}] 5 種熱區模式`, modes.join() === '遊客密度,道路通行,排隊擁擠,清潔度,未滿足需求', modes.join());
  check(`[${L}] 圖例含數值與單位`, /0 到 .*人／格/.test((await page.getAttribute('.heat-bar', 'aria-label')) ?? ''), await page.getAttribute('.heat-bar', 'aria-label'));

  // —— 開園 ——
  check(`[${L}] 開始營業`, await G(page, () => window.__TPT__.ops.open()));
  cap = await G(page, () => window.__TPT__.ops.capacity());
  const capDuring = await G(page, () => window.__TPT__.ops.setCapacity(50));
  check(`[${L}] 營業中不可調整容量`, !cap.adjustable && !capDuring.ok && (await G(page, () => window.__TPT__.ops.capacity().setting)) === 150, JSON.stringify(capDuring));
  await G(page, () => window.__TPT__.ops.simulate(150));
  const s0 = await G(page, () => window.__TPT__.heatmap.stats());
  await G(page, () => window.__TPT__.ops.simulate(10));
  const s1 = await G(page, () => window.__TPT__.heatmap.stats());
  check(`[${L}] 熱區統計每 2 模擬秒取樣一次（10 秒 ≈ 5 次）`, s1.samples - s0.samples >= 4 && s1.samples - s0.samples <= 6, `${s1.samples - s0.samples}`);
  const qNow = await rideOf(page, built.cups);
  const tiles = await G(page, (id) => window.__TPT__.build.queueTiles(id), built.cups);
  const onQueue = await G(page, (tiles) => window.__TPT__.guests.list().filter((x) => x.state === 'queuing' && tiles.some((t) => t.x === Math.floor(x.tile?.x ?? x.x) && t.z === Math.floor(x.tile?.z ?? x.z))).length, tiles);
  check(`[${L}] 遊客在專用排隊道路上排隊（不超過上限）`, qNow.queue > 0 && qNow.queue <= qNow.queueMax, JSON.stringify({ q: qNow.queue, max: qNow.queueMax, onQueue }));
  const qv = await G(page, () => window.__TPT__.heatmap.valueAt('queue', 6, 20));
  check(`[${L}] 排隊擁擠熱區：排隊道路格有數值`, qv > 0 || qNow.queue === 0, String(qv));
  // 有遊客的排隊道路不能拆除：找一格站著排隊遊客的排隊道路（必要時再推進模擬）
  let busy = null;
  for (let i = 0; i < 40 && !busy; i++) {
    busy = await G(page, (rid) => {
      const X = window.__TPT__;
      const g = X.game;
      const tiles = X.build.queueTiles(rid);
      const qs = X.guests.list().filter((x) => x.state === 'queuing' && x.rideId === rid);
      const t = tiles.find((t) => qs.some((q) => Math.floor(q.x) === t.x && Math.floor(q.z) === t.z));
      if (!t) return null;
      const r = g.buildings.remove(t.id);
      return { ok: r.ok, reason: r.ok ? null : r.reason, still: X.build.queueTiles(rid).length };
    }, built.cups);
    if (!busy) await G(page, () => window.__TPT__.ops.simulate(3));
  }
  check(`[${L}] 排隊道路上有遊客時不能拆除（提示原因、道路保留）`, busy && !busy.ok && /排隊/.test(busy.reason) && busy.still === 5, JSON.stringify(busy));
  // 熱區切換不改變模擬
  await G(page, () => window.__TPT__.ops.setSpeed(0));
  await sleep(200);
  const fp0 = await fingerprint(page);
  for (const m of ['traffic', 'queue', 'clean', 'needs', 'density']) {
    await page.click(`.heat-mode[data-mode="${m}"]`);
    await sleep(150);
  }
  await page.click('.heat-close');
  await sleep(200);
  await page.click('[data-action="open-heatmap"]');
  await sleep(300);
  const fp1 = await fingerprint(page);
  check(`[${L}] 切換熱區模式與開關不改變時間、資金與遊客`, fp0 === fp1, `${fp0.length}/${fp1.length}`);
  await page.click('.heat-mode[data-mode="traffic"]');
  await G(page, (z) => window.__TPT__.game.rig.focus(12 - 16, z - 16, 2.4, 0), 21);
  await sleep(900);
  await page.screenshot({ path: join(SHOTS, 'm11-heatmap-traffic.png') });
  await page.click('.heat-mode[data-mode="queue"]');
  await sleep(600);
  await page.screenshot({ path: join(SHOTS, 'm11-heatmap-queue.png') });
  await layoutCheck(page, `${L} 熱區圖`);
  await page.click('.heat-close');
  await G(page, () => window.__TPT__.ops.setSpeed(1));

  // —— 結算、對帳與經營分析 ——
  await G(page, () => window.__TPT__.ops.simulateUntil('settlement', 4000));
  await sleep(600);
  const fin = await G(page, () => ({ money: window.__TPT__.game.state.money, start: window.__TPT__.game.finance.startingMoney, net: window.__TPT__.game.finance.net }));
  check(`[${L}] 資金＝起始資金＋累計淨額`, fin.money === fin.start + fin.net, JSON.stringify(fin));
  const rep = await G(page, () => window.__TPT__.ops.reports().at(-1));
  const cupsRep = rep.rides.find((r) => r.id === built.cups);
  check(`[${L}] 報表：營運分析與排隊統計（排隊樣本＝搭乘人數）`, rep.ops !== null && rep.ops.capacity === 150 && cupsRep?.queue?.riders === cupsRep?.riders && rep.ops.waitN === rep.rides.reduce((s, r) => s + r.riders, 0), JSON.stringify({ ops: rep.ops, q: cupsRep?.queue }));
  check(`[${L}] 報表收支一致：營業收入＝門票＋設施＋餐飲、利潤＝收入−成本`, rep.operatingRevenue === rep.ticketRevenue + rep.rideRevenue + rep.foodRevenue && rep.operatingProfit === rep.operatingRevenue - rep.operatingCost);
  const an = await G(page, () => window.__TPT__.ops.analysis());
  await G(page, () => window.__TPT__.game.opsPanel.close());
  await openOps(page, '經營分析');
  const at = await page.locator('.ops-analysis').innerText();
  check(
    `[${L}] 經營分析分頁：客源、停留、人均、排隊、利用率、回收期（估算，1 日樣本不足）`,
    at.includes('潛在遊客') && at.includes(`${an.admitted.toLocaleString('en-US')} 人`) && at.includes('平均停留') && at.includes('人均消費') && at.includes('設施座位利用率') && at.includes('投資回收期') && at.includes('無法估算') && at.includes('估算') && an.payback.reason === 'sample',
    at.replace(/\s+/g, ' ').slice(0, 300),
  );
  check(`[${L}] 經營分析數值來自實際報表`, an.potential === rep.demand.potential && an.admitted === rep.admissions && an.operatingProfit === rep.operatingProfit && an.rideRevenue === rep.rideRevenue, JSON.stringify({ p: an.potential, a: an.admitted }));
  check(`[${L}] 建議依數據（1–5 則）`, an.suggestions.length >= 1 && an.suggestions.length <= 5 && (await page.locator('.analysis-tips li').count()) === an.suggestions.length);
  await page.screenshot({ path: join(SHOTS, 'm11-analysis.png') });
  await layoutCheck(page, `${L} 經營分析`);
  await G(page, () => window.__TPT__.game.opsPanel.close());

  // —— 存檔 v10 → 重新整理 ——
  await sleep(1500);
  const cp = await G(page, () => window.__TPT__.save.checkpoint());
  const saved = await G(page, () => window.__TPT__.save.read('main'));
  const park = saved?.file?.park;
  const links = park?.placements.filter((p) => p.type === 'queue-path');
  const cupSave = park?.rides.find((r) => r.id === built.cups);
  check(
    `[${L}] 存檔 v10：容量 150、排隊道路所屬設施、出發條件、地圖版本 2`,
    cp?.ok && saved.file.version === 10 && park.ops.capacity === 150 && park.land.mapVersion === 2 && links.length === 8 && links.every((p) => p.link === built.cups || p.link === built.car) && cupSave?.dispatch?.minLoad === 0.5 && cupSave?.dispatch?.maxWait === 15,
    JSON.stringify({ v: saved?.file?.version, cap: park?.ops?.capacity, links: links?.map((p) => p.link), d: cupSave?.dispatch }),
  );
  check(`[${L}] 存檔不含熱區或分析快取`, !/"heat|"suggestions"|"payback"/.test(JSON.stringify(saved.file)));
  const before = await G(page, () => ({ money: window.__TPT__.game.state.money, n: window.__TPT__.build.placements().length }));
  await page.reload();
  await page.waitForFunction(() => window.__TPT__?.ready === true);
  await sleep(1200);
  await page.click('[data-action="menu-continue"]');
  await page.waitForFunction(() => window.__TPT__.save.menuOpen() === false, null, { timeout: 10000 });
  await sleep(800);
  const after = await G(page, (ids) => ({ money: window.__TPT__.game.state.money, n: window.__TPT__.build.placements().length, cap: window.__TPT__.ops.capacity().setting, rides: window.__TPT__.rides.list().filter((r) => ids.includes(r.id)).map((r) => [r.id, r.queueMax, r.queuePath?.ok ?? null, r.dispatch]) }), [built.cups, built.car]);
  check(
    `[${L}] 重新整理後：容量、排隊道路（容量 10／6）、出發條件、資金與建築保留`,
    after.money === before.money && after.n === before.n && after.cap === 150 && JSON.stringify(after.rides) === JSON.stringify([[built.cups, 10, true, { minLoad: 0.5, maxWait: 15 }], [built.car, 6, true, null]]),
    JSON.stringify(after),
  );
  await finish(ctx);
}

// ———————————————————— 手機直向／橫向（模擬） ————————————————————
if (only('mobile')) {
  for (const [tag, vp] of [
    ['portrait', { width: 390, height: 844 }],
    ['landscape', { width: 844, height: 390 }],
  ]) {
    const L = `m11-mobile-${tag}`;
    const ctx = await openPage({ viewport: vp, deviceScaleFactor: 2, isMobile: true, hasTouch: true }, L);
    const { page } = ctx;
    const built = await buildPark(page);
    check(`[${L}] 建造測試園區`, built.ok);
    await G(page, (id) => window.__TPT__.game.build.inspect(id), built.cups);
    await sleep(700);
    await page.tap('[aria-label="最低載客率 75%"]');
    await sleep(300);
    const d = await rideOf(page, built.cups);
    check(`[${L}] 觸控設定出發條件 75%（最長等待預設 10 秒）`, d.dispatch?.minLoad === 0.75 && d.dispatch?.maxWait === 10, JSON.stringify(d.dispatch));
    await page.screenshot({ path: join(SHOTS, `m11-${tag}-ride.png`) });
    await layoutCheck(page, `${L} 設施面板`);
    await page.keyboard.press('Escape');
    await G(page, () => window.__TPT__.game.build.cancel?.());
    await sleep(300);
    await G(page, () => {
      window.__TPT__.ops.open();
      window.__TPT__.ops.simulate(120);
    });
    await page.tap('[data-action="open-heatmap"]');
    await sleep(600);
    await page.tap('.heat-mode[data-mode="traffic"]');
    await sleep(600);
    check(`[${L}] 觸控開啟熱區圖並切換模式`, (await G(page, () => window.__TPT__.heatmap.mode())) === 'traffic');
    await page.screenshot({ path: join(SHOTS, `m11-${tag}-heatmap.png`) });
    await layoutCheck(page, `${L} 熱區圖`);
    await page.tap('.heat-close');
    await G(page, () => window.__TPT__.ops.simulateUntil('settlement', 4000));
    await sleep(500);
    await G(page, () => window.__TPT__.game.opsPanel.close());
    await openOps(page, '經營分析', true);
    const at = await page.locator('.ops-analysis').innerText();
    check(`[${L}] 經營分析分頁顯示`, at.includes('潛在遊客') && at.includes('投資回收期'));
    const ov = await G(page, () => {
      const c = document.querySelector('.ops-card');
      return { sw: c.scrollWidth, cw: c.clientWidth, doc: document.documentElement.scrollWidth, vw: innerWidth };
    });
    check(`[${L}] 經營分析無水平溢出`, ov.sw <= ov.cw + 1 && ov.doc <= ov.vw, JSON.stringify(ov));
    await page.screenshot({ path: join(SHOTS, `m11-${tag}-analysis.png`) });
    await layoutCheck(page, `${L} 經營分析`);
    await finish(ctx);
  }
}

// ———————————————————— v0.5.0 舊存檔 ————————————————————
if (only('legacy')) {
  const L = 'm11-legacy';
  const ctx = await openPage({ viewport: { width: 1280, height: 800 } }, L, { menu: 'keep' });
  const { page } = ctx;
  const buf = await readFile(join(ROOT, 'tests/fixtures/save-v0.5.0-day4.json'));
  const old = JSON.parse(buf.toString());
  await page.setInputFiles('.menu-file', { name: 'v050.json', mimeType: 'application/json', buffer: buf });
  await page.waitForFunction(() => window.__TPT__.save.dialog() === 'confirm-import', null, { timeout: 5000 }).catch(() => {});
  await page.click('[data-action="dialog-confirm"]');
  await page.waitForFunction(() => !window.__TPT__.save.menuOpen());
  await sleep(800);
  const st = await G(page, () => ({
    money: window.__TPT__.game.state.money,
    n: window.__TPT__.build.placements().length,
    cap: window.__TPT__.ops.capacity(),
    rides: window.__TPT__.rides.list().map((r) => [r.dispatch, r.queuePath]),
    reports: window.__TPT__.ops.reports().map((r) => [r.ops, r.rides.map((x) => x.queue)]),
    land: window.__TPT__.land.summary(),
  }));
  check(`[${L}] 匯入 v0.5.0 存檔：資金與建築不變`, st.money === old.park.money && st.n === old.park.placements.length, JSON.stringify({ m: st.money, n: st.n }));
  check(`[${L}] 舊存檔容量 50（輕量）並提示`, st.cap.setting === 50 && typeof st.cap.legacyHint === 'string' && st.cap.legacyHint.length > 0, JSON.stringify(st.cap));
  check(`[${L}] 舊設施：出發條件標準、簡易排隊`, st.rides.every(([d, q]) => d === null && q === null));
  check(`[${L}] 舊報表營運分析為「無資料」（null，不以 0 代替）`, st.reports.every(([o, qs]) => o === null && qs.every((q) => q === null)));
  check(`[${L}] 土地：原座標不偏移（擁有面積不變），最大 9,216 格`, st.land.maxArea === 9216 && st.land.ownedArea === old.park.land.owned.length * 256, JSON.stringify(st.land));
  await openOps(page, '營運');
  const hint = await page.locator('.cap-hint').innerText();
  check(`[${L}] 營運面板顯示舊存檔容量提示`, hint.length > 0, hint);
  await openOps(page, '經營分析');
  const at = await page.locator('.ops-analysis').innerText();
  check(`[${L}] 舊報表的經營分析：停留與排隊顯示無資料`, at.includes('無資料'), at.replace(/\s+/g, ' ').slice(0, 200));
  await page.screenshot({ path: join(SHOTS, 'm11-legacy-analysis.png') });
  await G(page, () => window.__TPT__.game.opsPanel.close());
  check(`[${L}] 讀檔後開始營業`, await G(page, () => window.__TPT__.ops.open()));
  await G(page, () => window.__TPT__.ops.simulateUntil('settlement', 4000));
  const last = await G(page, () => window.__TPT__.ops.reports().at(-1));
  const fin = await G(page, () => ({ money: window.__TPT__.game.state.money, start: window.__TPT__.game.finance.startingMoney, net: window.__TPT__.game.finance.net }));
  check(`[${L}] 新的一日：營運分析有資料、容量 50、資金對帳一致`, last.ops !== null && last.ops.capacity === 50 && fin.money === fin.start + fin.net, JSON.stringify(last.ops));
  await finish(ctx);
}

await done();
