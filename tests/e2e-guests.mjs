/**
 * Tiny Park Tycoon — M03 遊客 AI 與尋路瀏覽器驗收測試（Playwright）。
 *
 * 桌面：測試模式開關、空園區不生成、即時生成與 HUD 人數、遊客只走道路、點選遊客資訊、
 *   建造模式不被遊客選取干擾、道路拆除／修復、關閉後全部離園、資金不變、10／25／50 位遊客效能。
 * 手機（觸控模擬，直向＋橫向）：工具列排版、觸控開關、點選遊客、單指拖曳不選取、截圖。
 *
 * 用法：npm run test:e2e（M01、M02 之後執行）或 node tests/e2e-guests.mjs [--skip-build]
 * E2E_ONLY=desktop|mobile 只執行部分情境。注意：此為瀏覽器模擬測試，不等同手機真機測試。
 */
import { devices } from 'playwright';
import { join } from 'node:path';
import { setupE2E } from './e2e-lib.mjs';

const { SHOTS, check, results, sleep, openPage, T, cam, touch, touchPath, layoutCheck, finish, done } = await setupE2E({
  build: !process.env.E2E_SKIP_BUILD && !process.argv.includes('--skip-build'),
  port: 4323,
});
const only = (name) => !process.env.E2E_ONLY || process.env.E2E_ONLY.split(',').includes(name);

const G = (page, fn, arg) => T(page, fn, arg);
const count = (page) => G(page, () => window.__TPT__.guests.count());
const list = (page) => G(page, () => window.__TPT__.guests.list());
const simulate = (page, s) => G(page, (s) => window.__TPT__.guests.simulate(s), s);
const money = (page) => G(page, () => window.__TPT__.game.state.money);
/** M04 起遊客搭乘遊樂設施會付款：資金變化必須等於交易紀錄的票價總額 */
const balance = (page) => G(page, () => ({ m: window.__TPT__.game.state.money, f: window.__TPT__.rides.ledger().total }));
const ctxText = (page) => page.locator('.context-bar').innerText().then((s) => s.replace(/\s+/g, ' '));
const hudGuests = (page) => page.locator('.stat', { hasText: '遊客' }).locator('.stat-value').innerText();

/** 以 API 建造測試園區（M02 建造流程已由 e2e-build 驗證） */
async function buildPark(page) {
  return G(page, () => {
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
    ok.push(g.buildings.buildPath(path, { x: 6, z: 18 }, { x: 24, z: 18 }).ok);
    ok.push(g.buildings.buildPath(path, { x: 16, z: 24 }, { x: 22, z: 24 }).ok);
    for (const [id, x, z, r] of [
      ['carousel', 16, 14, 0], ['ferris-wheel', 8, 15, 0], ['pirate-ship', 20, 15, 0], ['burger-shop', 12, 19, 2],
      ['drink-shop', 17, 19, 2], ['bench', 9, 19, 2], ['restroom', 20, 22, 0], ['park-tree', 11, 23, 0], ['park-tree', 13, 22, 0],
    ]) ok.push(g.buildings.place(def(id), x, z, r).ok);
    return ok.every(Boolean);
  });
}

/** 不在道路上的遊客（閘道外側與受困等待者除外） */
const offRoad = (page) =>
  G(page, () => {
    const g = window.__TPT__.game;
    const pf = g.guests.pathfinder;
    return [...g.guests.all]
      .filter((x) => {
        const tx = Math.floor(x.x);
        const tz = Math.floor(x.z);
        // 遊樂設施內（排隊、搭乘、下乘）由設施負責移動，不在道路上屬正常
        const inRide = x.rideId !== null || x.exitFrom !== null;
        return pf.inBounds(tx, tz) && !pf.isWalkable(tx, tz) && !inRide && !(x.state === 'waiting' && x.waitReason === 'stranded');
      })
      .map((x) => `${x.id}:${x.state}@${x.x.toFixed(2)},${x.z.toFixed(2)}`);
  });

async function focus(page, x, z, zoom) {
  await G(page, ([x, z, zoom]) => {
    const g = window.__TPT__.game;
    g.rig.cancelAnimation();
    if (zoom) g.rig.transformAround({ x: 0, y: 0 }, zoom / g.rig.state.zoom, 0);
    const c = g.park.map.tileCenter(x, z);
    g.rig.panBy(c.x - g.rig.state.targetX, c.z - g.rig.state.targetZ);
  }, [x, z, zoom ?? 0]);
  await sleep(200);
}

/** 鏡頭對準指定遊客（固定遊戲時間使其停留畫面中） */
async function focusGuest(page, id, zoom) {
  const g = (await list(page)).find((x) => x.id === id);
  if (g) await focus(page, Math.floor(g.x), Math.floor(g.z), zoom);
}

/** 找一位停留中（參觀中）且位於畫布可見處的遊客 */
async function visibleVisitor(page, anyState = false) {
  return G(page, (anyState) => {
    const api = window.__TPT__.guests;
    const r = window.__TPT__.game.render.canvas.getBoundingClientRect();
    const m = Math.min(40, r.height * 0.08);
    const onCanvas = (x, y) => document.elementFromPoint(x, y)?.classList.contains('game-canvas');
    for (const pass of anyState ? ['visiting', 'any'] : ['visiting']) {
      for (const g of api.list()) {
        if (pass === 'visiting' && g.state !== 'visiting') continue;
        const s = api.screenOf(g.id);
        if (!s || s.x < r.left + m || s.y < r.top + m || s.x > r.right - m || s.y > r.bottom - m) continue;
        if (![[0, 0], [16, 0], [-16, 0], [0, 16], [0, -16]].every(([dx, dy]) => onCanvas(s.x + dx, s.y + dy))) continue;
        return { id: g.id, ...s };
      }
    }
    return null;
  }, anyState);
}

async function measure(page, label, n) {
  // 讓遊客數量接近 n：測試模式開啟並直接生成
  const got = await G(page, (n) => {
    const api = window.__TPT__.guests;
    const g = window.__TPT__.game;
    if (n > 0 && !api.testMode()) api.setTestMode(true);
    for (let i = 0; i < 200 && g.guests.count < n; i++) {
      g.guests.spawnNow();
      g.guests.simulate(0.35);
    }
    return g.guests.count;
  }, n);
  await sleep(2500);
  const perf = await G(page, () => window.__TPT__.perf());
  const drawn = await G(page, () => window.__TPT__.guests.drawn());
  results.push(`ℹ ${label} 遊客 ${drawn} 人（目標 ${n}）：FPS ${perf.fps.toFixed(1)}，Frame ${perf.frameMs.toFixed(0)} ms，Draw Calls ${perf.drawCalls}，Triangles ${perf.triangles.toLocaleString('en-US')}`);
  return { got, perf, drawn };
}

// ═══════════════ 桌面 ═══════════════
if (only('desktop')) {
  const L = '桌面遊客';
  const ctx = await openPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 }, L);
  const { page } = ctx;
  const btn = page.getByRole('button', { name: '遊客測試' });
  check(`[${L}] 工具列有「遊客測試」開關（預設關閉）`, (await btn.getAttribute('aria-pressed')) === 'false');
  check(`[${L}] HUD 遊客 0 人`, (await hudGuests(page)) === '0 人');

  // 空園區：開啟也不生成
  await btn.click();
  check(`[${L}] 開啟測試模式`, (await btn.getAttribute('aria-pressed')) === 'true' && (await G(page, () => window.__TPT__.guests.testMode())));
  await sleep(200);
  check(`[${L}] 空園區提示需要道路連接`, (await ctxText(page)).includes('以道路連接入口'), await ctxText(page));
  await simulate(page, 20);
  check(`[${L}] 空園區不生成遊客`, (await count(page)) === 0 && (await G(page, () => window.__TPT__.guests.canSpawn())) === false);
  await btn.click();

  // 建造園區後即時生成
  check(`[${L}] 建造測試園區`, await buildPark(page));
  const balA = await balance(page);
  await btn.click();
  const spawned = await page.waitForFunction(() => window.__TPT__.guests.count() >= 1, null, { timeout: 60000 }).then(() => true, () => false);
  check(`[${L}] 開啟後由入口即時生成遊客`, spawned);
  await sleep(400);
  const c1 = await count(page);
  check(`[${L}] HUD 即時顯示園內遊客數`, (await hudGuests(page)) === `${c1} 人` || (await hudGuests(page)) === `${await count(page)} 人`, await hudGuests(page));
  let gl = await list(page);
  check(`[${L}] 新遊客由入口進入（進入園區狀態、位於入口附近）`, gl.some((g) => g.z > 29 && ['entering', 'choosing', 'walking'].includes(g.state)), JSON.stringify(gl.slice(0, 2)));

  await simulate(page, 70);
  const balB = await balance(page);
  check(`[${L}] 遊客活動期間資金只因搭乘票價增加（無其他收入或支出）`, balB.m - balA.m === balB.f - balA.f, `${balA.m} → ${balB.m}，票價 ${balB.f - balA.f}`);
  gl = await list(page);
  const states = new Set(gl.map((g) => g.state));
  check(`[${L}] 遊客有多種行為狀態`, states.size >= 3, [...states].join(','));
  check(`[${L}] 所有遊客都在道路上（不走草地）`, (await offRoad(page)).length === 0, (await offRoad(page)).join(' '));
  check(`[${L}] 遊客速度 1.2–1.8 格／秒`, gl.every((g) => g.speed >= 1.2 && g.speed <= 1.8));
  check(`[${L}] 畫面繪製的遊客數等於資料數`, (await G(page, () => window.__TPT__.guests.drawn())) === gl.length || (await sleep(300), (await G(page, () => window.__TPT__.guests.drawn())) === (await count(page))));
  const stats = await G(page, () => window.__TPT__.guests.stats());
  check(`[${L}] 已有遊客完成參觀並離園`, stats.left > 0, JSON.stringify(stats));
  check(`[${L}] 尋路使用快取（搜尋次數遠少於路徑請求）`, stats.cacheHits > 0, `searches=${stats.searches} hits=${stats.cacheHits}`);
  await page.mouse.move(5, 400);
  await focus(page, 15, 21, 1.6);
  await page.screenshot({ path: join(SHOTS, 'guests-desktop-overview.png') });

  // 點選遊客
  let v = await visibleVisitor(page);
  if (!v) {
    await simulate(page, 3);
    v = await visibleVisitor(page);
  }
  check(`[${L}] 找到可點選的參觀中遊客`, !!v);
  if (v) {
    await page.mouse.click(v.x, v.y);
    await sleep(250);
    const sel = await G(page, () => window.__TPT__.guests.selected());
    const info = await ctxText(page);
    check(`[${L}] 點擊遊客可選取`, sel !== null, `clicked ${v.id}, selected ${sel}`);
    check(`[${L}] 顯示遊客 ID、行為、目標設施、已參觀數量、金額`, info.includes(`遊客 #${sel}`) && /參觀中|前往設施|選擇目的地|返回入口離園/.test(info) && info.includes('目標：') && info.includes('已參觀') && info.includes('剩餘 $'), info);
    check(`[${L}] 選取遊客不會選取地格`, (await G(page, () => window.__TPT__.selected())) === null);
    await focusGuest(page, sel, 3.2);
    check(`[${L}] 鏡頭移動後仍維持遊客選取`, (await G(page, () => window.__TPT__.guests.selected())) === sel);
    await page.screenshot({ path: join(SHOTS, 'guests-desktop-selected.png') });
    await page.getByRole('button', { name: '關閉遊客資訊' }).click();
    check(`[${L}] 關閉遊客資訊`, (await G(page, () => window.__TPT__.guests.selected())) === null);
  }

  // 建造模式中點擊遊客位置：交給建造系統，不選取遊客
  await page.getByRole('button', { name: '景觀裝飾' }).click();
  await page.locator('.build-tray [data-facility="park-tree"]').click();
  v = await visibleVisitor(page);
  if (v) {
    const before = await money(page);
    await page.mouse.move(v.x, v.y);
    await sleep(200);
    await page.mouse.click(v.x, v.y);
    await sleep(200);
    check(`[${L}] 建造模式中點擊遊客不選取遊客`, (await G(page, () => window.__TPT__.guests.selected())) === null && (await G(page, () => window.__TPT__.build.state().kind)) === 'place');
    check(`[${L}] 遊客所在道路無法建造（不扣款）`, (await money(page)) === before);
  }
  await page.keyboard.press('Escape');

  // 動態道路：拆除主幹道一格 → 遊客不越過；修復後恢復
  await G(page, () => {
    const g = window.__TPT__.game;
    g.buildings.remove(g.buildings.occupantAt(15, 25).id);
  });
  await simulate(page, 6);
  check(`[${L}] 拆除道路後遊客仍只在道路上`, (await offRoad(page)).length === 0, (await offRoad(page)).join(' '));
  gl = await list(page);
  check(`[${L}] 拆除道路後無遊客經過缺口`, !gl.some((g) => Math.floor(g.x) === 15 && Math.floor(g.z) === 25));
  const waiting = gl.filter((g) => g.state === 'waiting').length;
  await G(page, () => {
    const g = window.__TPT__.game;
    g.build.selectFacility('stone-path');
    const d = g.build.state.def;
    g.build.cancel();
    g.buildings.buildPath(d, { x: 15, z: 25 }, { x: 15, z: 25 });
  });
  await simulate(page, 6);
  gl = await list(page);
  check(`[${L}] 道路修復後等待中的遊客恢復行動`, gl.filter((g) => g.state === 'waiting').length === 0, `waiting before=${waiting}`);

  // 關閉測試模式：停止生成、全部離園、資金不變
  await btn.click();
  // 關閉時已登乘（已付款）的遊客仍會完成本輪；之後不應再有任何票價收入
  await sleep(100);
  const bal0 = await balance(page);
  const spawnedBefore = (await G(page, () => window.__TPT__.guests.stats())).spawned;
  await simulate(page, 150);
  const st = await G(page, () => window.__TPT__.guests.stats());
  check(`[${L}] 關閉測試模式後停止生成`, st.spawned === spawnedBefore);
  check(`[${L}] 關閉後園內遊客全部離園`, (await count(page)) === 0, JSON.stringify(st));
  check(`[${L}] 遊客均正常離園（無超時清除）`, st.timedOut === 0 && st.left === st.spawned, JSON.stringify(st));
  await sleep(300);
  check(`[${L}] HUD 遊客回到 0 人`, (await hudGuests(page)) === '0 人');
  const bal1 = await balance(page);
  check(`[${L}] 關閉後不再產生新的票價收入（排隊者離隊不收費），資金不變`, bal1.m === bal0.m && bal1.f === bal0.f, `${JSON.stringify(bal0)} → ${JSON.stringify(bal1)}`);
  // 效能：10／25／50 位遊客（高畫質 1280×800 @1x）
  await page.getByRole('button', { name: /重置視角/ }).click();
  await sleep(800);
  await page.getByRole('button', { name: /效能/ }).click();
  await measure(page, '桌面高畫質 1280×800@1x', 0);
  for (const n of [10, 25, 50]) {
    const r = await measure(page, `桌面高畫質 1280×800@1x`, n);
    check(`[${L}] ${n} 位遊客同時運作（實際 ${r.drawn}）`, r.drawn >= n * 0.8 && (await offRoad(page)).length === 0);
    if (n === 50) await page.screenshot({ path: join(SHOTS, 'guests-desktop-50.png') });
  }
  await G(page, () => { for (let i = 0; i < 30; i++) window.__TPT__.game.guests.spawnNow(); });
  check(`[${L}] 遊客上限 50 人`, (await count(page)) <= 50, String(await count(page)));
  const simMs = await G(page, () => {
    const t0 = performance.now();
    window.__TPT__.guests.simulate(10);
    return performance.now() - t0;
  });
  results.push(`ℹ 模擬邏輯：${await count(page)} 位遊客模擬 10 秒（300 個固定步）耗時 ${simMs.toFixed(1)} ms（約 ${(simMs / 300).toFixed(3)} ms／步）`);
  await page.getByRole('button', { name: '低畫質' }).click();
  await measure(page, '桌面低畫質 1280×800@1x', 50);
  await page.getByRole('button', { name: /效能/ }).click();
  await layoutCheck(page, L);

  await btn.click();
  await simulate(page, 150);
  check(`[${L}] 效能測試後遊客全部離園`, (await count(page)) === 0);
  await finish(ctx);
}

// ═══════════════ 手機 ═══════════════
for (const [label, device, shot] of [
  ['手機直向遊客', devices['iPhone 13'], 'guests-mobile-portrait'],
  ['手機橫向遊客', devices['iPhone 13 landscape'], 'guests-mobile-landscape'],
]) {
  if (!only('mobile')) break;
  const L = label;
  const ctx = await openPage({ ...device }, L);
  const { page } = ctx;
  const cdp = await ctx.context.newCDPSession(page);
  const vp = page.viewportSize();
  await layoutCheck(page, `${L}+工具列`);
  const btn = page.getByRole('button', { name: '遊客測試' });
  check(`[${L}] 遊客測試按鈕可見`, await btn.isVisible());
  check(`[${L}] 建造測試園區`, await buildPark(page));
  await btn.tap();
  check(`[${L}] 觸控開啟測試模式`, (await btn.getAttribute('aria-pressed')) === 'true');
  await G(page, () => {
    for (let i = 0; i < 12; i++) {
      window.__TPT__.game.guests.spawnNow();
      window.__TPT__.guests.simulate(0.6);
    }
  });
  await simulate(page, 12);
  await focus(page, 15, 20, vp.width < vp.height ? 1.6 : 1.4);
  await sleep(500);
  const v = await visibleVisitor(page, true);
  check(`[${L}] 找到可點選的遊客`, !!v);
  if (v) {
    await touch(cdp, 'touchStart', [[v.x, v.y]]);
    await touch(cdp, 'touchEnd', []);
    await sleep(250);
    const sel = await G(page, () => window.__TPT__.guests.selected());
    check(`[${L}] 觸控點選遊客`, sel !== null, `tapped ${v.id} selected ${sel}`);
    const info = await ctxText(page);
    check(`[${L}] 顯示遊客資訊`, info.includes(`遊客 #${sel}`) && /目標：|排隊第|搭乘中|前往座位|離開設施/.test(info) && info.includes('已參觀'), info);
    await layoutCheck(page, `${L}+遊客資訊`);
    await focusGuest(page, sel, 2.6);
    await page.screenshot({ path: join(SHOTS, `${shot}.png`) });
    // 單指拖曳：只平移，不改變選取
    const c0 = await cam(page);
    const cx = vp.width / 2;
    const cy = vp.height * 0.45;
    await touch(cdp, 'touchStart', [[cx, cy]]);
    await touchPath(cdp, [[cx, cy]], [[cx + 60, cy - 50]]);
    await touch(cdp, 'touchEnd', []);
    await sleep(150);
    const c1 = await cam(page);
    check(`[${L}] 單指拖曳平移且不改變遊客選取`, Math.hypot(c1.targetX - c0.targetX, c1.targetZ - c0.targetZ) > 0.3 && (await G(page, () => window.__TPT__.guests.selected())) === sel);
    await page.getByRole('button', { name: '關閉遊客資訊' }).tap();
    check(`[${L}] 關閉遊客資訊`, (await G(page, () => window.__TPT__.guests.selected())) === null);
  }
  const perf0 = await measure(page, `${L} ${vp.width}×${vp.height}（低畫質）`, 25);
  void perf0;
  await btn.tap();
  await simulate(page, 150);
  check(`[${L}] 關閉測試模式後全部離園`, (await count(page)) === 0);
  await layoutCheck(page, L);
  await finish(ctx);
}

await done();
