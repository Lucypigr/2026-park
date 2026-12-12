/**
 * Tiny Park Tycoon — M08-A 園區聲望、園區等級與客源成長瀏覽器驗收測試（Playwright）。
 *
 * 桌面：狀態列聲望與等級；營運面板（聲望量條、下一級進度、吸引力倍率、潛在客源／實際入園／未入園原因、近 7 日聲望）；
 *   開園時確定當日倍率；結算報表的聲望與客源、升級通知；結算後自動存檔 → 重新整理 →「繼續遊戲」不重複更新；
 *   下一日依新聲望；園區容量不足提示（50 人上限）；暫停、倍速、背景分頁。
 * 舊存檔：主選單匯入 v0.2.0 真實存檔（存檔格式 v3）→ 遷移為聲望 50、Lv.1，營運一天後只更新一次。
 * 手機（觸控模擬，直向＋橫向）：狀態列、營運面板與報表排版。
 *
 * 用法：node tests/e2e-reputation.mjs [--skip-build]
 * 注意：此為瀏覽器模擬測試（SwiftShader 軟體渲染），不等同手機真機測試。
 */
import { devices } from 'playwright';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setupE2E, ROOT } from './e2e-lib.mjs';

const { SHOTS, check, results, sleep, openPage, T, layoutCheck, finish, done } = await setupE2E({
  build: !process.env.E2E_SKIP_BUILD && !process.argv.includes('--skip-build'),
  port: 4330,
});
const only = (name) => !process.env.E2E_ONLY || process.env.E2E_ONLY.split(',').includes(name);

const G = (page, fn, arg) => T(page, fn, arg);
const rep = (page) => G(page, () => window.__TPT__.ops.reputation());
const opsState = (page) => G(page, () => window.__TPT__.ops.state());
const opsText = (page) => page.locator('.ops-card').innerText().then((s) => s.replace(/\s+/g, ' '));
const hudRep = (page) => page.locator('.stat-rep').innerText().then((s) => s.replace(/\s+/g, ' '));
const toast = (page) => page.locator('.build-toast').innerText().catch(() => '');
const ctxText = (page) => page.locator('.context-bar').innerText().then((s) => s.replace(/\s+/g, ' '));
const close = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;

/** 以 API 建造測試園區（建造互動已由 e2e-build 驗證）：三項設施、餐飲、廁所、垃圾桶、休息室 */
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
    ok.push(g.buildings.buildPath(path, { x: 8, z: 18 }, { x: 24, z: 18 }).ok);
    ok.push(g.buildings.buildPath(path, { x: 15, z: 22 }, { x: 22, z: 22 }).ok);
    const ids = {};
    for (const [key, id, x, z, r] of [
      ['carousel', 'carousel', 16, 14, 0],
      ['wheel', 'ferris-wheel', 8, 15, 0],
      ['ship', 'pirate-ship', 20, 15, 0],
      ['burger', 'burger-shop', 12, 19, 2],
      ['drink', 'drink-shop', 17, 19, 2],
      ['restroom', 'restroom', 20, 20, 0],
      ['bin1', 'trash-bin', 14, 19, 2],
      ['bin2', 'trash-bin', 22, 19, 2],
      ['room', 'staff-room', 22, 20, 0],
    ]) {
      const res = g.buildings.place(def(id), x, z, r);
      ok.push(res.ok);
      ids[key] = res.placement?.id;
    }
    return { ok: ok.every(Boolean), ids };
  });
}

async function startDayUi(page) {
  await page.click('[data-action="start-day"]');
  return page
    .waitForFunction(() => window.__TPT__.ops.state().phase === 'open', null, { timeout: 5000 })
    .then(() => true)
    .catch(() => false);
}

/** 推進到結算（固定步長），等待結算後自動存檔 */
async function playToSettlement(page) {
  await G(page, () => window.__TPT__.ops.simulateUntil('settlement', 4000));
  await sleep(300);
}

/** 在營運面板內捲動到元素（面板會定期重建內容，以頁面內查詢避免失效的參照） */
async function scrollOps(page, selector) {
  await G(page, (sel) => document.querySelector(sel)?.scrollIntoView({ block: 'start' }), selector);
  await sleep(150);
}

async function openOps(page, tab = '營運') {
  if (!(await page.locator('.ops-card').isVisible())) await page.click('[data-action="open-ops"]');
  await page.locator('.ops-tab', { hasText: tab }).click();
  await sleep(150);
}

// ———————————————————— 桌面：聲望、等級、客源、存檔 ————————————————————
if (only('desktop')) {
  const L = 'rep-desktop';
  const ctx = await openPage({ viewport: { width: 1440, height: 900 } }, L);
  const { page } = ctx;
  const built = await buildPark(page);
  check(`[${L}] 建造測試園區`, built.ok);
  await G(page, () => {
    window.__TPT__.staff.hire(undefined, 'janitor');
    window.__TPT__.staff.hire(undefined, 'mechanic');
  });

  // —— 新遊戲：聲望 50、Lv.1 ——
  let r = await rep(page);
  check(`[${L}] 新遊戲聲望 50、Lv.1、吸引力 ×1.00（預估）`, r.value === 50 && r.maxLevel === 1 && r.attraction.value === 1 && !r.attraction.fixed, JSON.stringify(r.attraction));
  const hud0 = await hudRep(page);
  check(`[${L}] 狀態列顯示「聲望 Lv.1 50.0」`, hud0.includes('聲望 Lv.1') && hud0.includes('50.0'), hud0);
  await openOps(page);
  let txt = await opsText(page);
  check(
    `[${L}] 營運面板：園區聲望、Lv.1 新興遊樂園、下一級 Lv.2 地方遊樂園（還差 10.0）、吸引力預估`,
    txt.includes('園區聲望') && txt.includes('Lv.1') && txt.includes('新興遊樂園') && txt.includes('Lv.2') && txt.includes('地方遊樂園') && txt.includes('還差 10.0') && txt.includes('×1.00（預估'),
    txt.slice(0, 400),
  );
  check(`[${L}] 營運面板：尚無聲望紀錄`, txt.includes('尚無聲望紀錄'));
  await layoutCheck(page, `${L} 營運面板（準備中）`);
  await page.screenshot({ path: join(SHOTS, 'rep-ops-preparing-desktop.png') });
  await page.click('.ops-close');

  // —— 第 1 日：注入聲望 59 → 結算後升到 Lv.2（升級通知） ——
  // M08-A 的生成頻率檢查（每次嘗試一位遊客、間隔 2÷倍率）以「全部單人」模式重現；M09-C 群組模式為每次嘗試一組、
  // 間隔再 × 期望人數，長期潛在人數維持同一基準（由 tests/unit/groups.test.ts 與 tests/compare-groups.ts 驗證）
  check(`[${L}] 測試介面切換為全部單人生成（M08-A 生成頻率情境）`, await G(page, () => window.__TPT__.guests.setGroupMode('solo')));
  check(`[${L}] 測試注入聲望 59（準備中）`, await G(page, () => window.__TPT__.ops.setReputation(59)));
  await sleep(200);
  check(`[${L}] 狀態列更新為 59.0`, (await hudRep(page)).includes('59.0'));
  check(`[${L}] Day 1 開始營業（介面）`, await startDayUi(page));
  r = await rep(page);
  check(`[${L}] 開園時確定當日倍率 ×1.09（0.5＋59/100）、間隔 2÷1.09 秒`, close(r.attraction.value, 1.09) && r.attraction.fixed && close(r.interval, 2 / 1.09), JSON.stringify([r.attraction, r.interval]));
  // 暫停後以固定步長推進 60 模擬秒（避免即時影格造成誤差），比較生成嘗試數
  const a0 = await G(page, () => {
    window.__TPT__.ops.setSpeed(0);
    return window.__TPT__.ops.reputation().spawnAttempts;
  });
  await G(page, () => window.__TPT__.ops.simulate(60));
  r = await rep(page);
  const d60 = r.demand;
  check(`[${L}] 營業 60 模擬秒：生成嘗試≈60×1.09÷2、潛在客源＝生成嘗試、各項加總一致`, Math.abs(r.spawnAttempts - a0 - (60 * 1.09) / 2) <= 1 && d60.potential === r.spawnAttempts && d60.potential === d60.admitted + d60.rejected + d60.capacity + d60.unreachable, JSON.stringify([a0, r.spawnAttempts, d60]));
  await G(page, () => window.__TPT__.ops.setSpeed(1));
  check(`[${L}] 營業中聲望不變`, r.value === 59);
  await openOps(page);
  txt = await opsText(page);
  check(`[${L}] 營運面板：今日潛在客源、實際入園、園內人數、開園時確定`, /今日潛在客源 \d+ 人/.test(txt) && txt.includes('今日實際入園') && txt.includes('園內人數') && txt.includes('開園時確定'), txt.slice(0, 600));
  await page.screenshot({ path: join(SHOTS, 'rep-ops-open-desktop.png') });
  await page.click('.ops-close');

  // —— 暫停：不生成、不改變客源；倍速：相同固定步長 ——
  await page.getByRole('button', { name: '暫停' }).click();
  await sleep(500);
  const p0 = await rep(page);
  await sleep(2500);
  const p1 = await rep(page);
  check(`[${L}] 暫停 2.5 秒：生成嘗試與客源不變`, p1.spawnAttempts === p0.spawnAttempts && JSON.stringify(p1.demand) === JSON.stringify(p0.demand));
  await page.getByRole('button', { name: '4 倍速' }).click();
  await sleep(600);
  const s0 = await G(page, () => ({ t: window.__TPT__.game.guests.time, a: window.__TPT__.ops.reputation().spawnAttempts }));
  await sleep(3000);
  const s1 = await G(page, () => ({ t: window.__TPT__.game.guests.time, a: window.__TPT__.ops.reputation().spawnAttempts }));
  const simDt = s1.t - s0.t;
  check(`[${L}] 4 倍速：生成嘗試數≈模擬秒數×1.09÷2`, Math.abs(s1.a - s0.a - (simDt * 1.09) / 2) <= 1.5, `${(s1.a - s0.a)} 次／${simDt.toFixed(1)} 模擬秒`);
  // —— 背景分頁：不推進、不補跑 ——
  await G(page, () => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await sleep(800);
  const h0 = await G(page, () => ({ t: window.__TPT__.game.guests.time, a: window.__TPT__.ops.reputation().spawnAttempts }));
  await sleep(3000);
  const h1 = await G(page, () => ({ t: window.__TPT__.game.guests.time, a: window.__TPT__.ops.reputation().spawnAttempts }));
  await G(page, () => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await sleep(400);
  const h2 = await G(page, () => ({ t: window.__TPT__.game.guests.time }));
  check(`[${L}] 背景分頁 3 秒：模擬與生成停止`, h1.t === h0.t && h1.a === h0.a);
  check(`[${L}] 回到前景不補跑`, h2.t - h1.t < 3, `+${(h2.t - h1.t).toFixed(2)} 秒`);
  await page.getByRole('button', { name: '1 倍速' }).click();

  // —— 園區容量不足：50 人上限 ——
  const filled = await G(page, () => {
    const t = window.__TPT__;
    for (let i = 0; i < 400 && t.game.guests.count < 50; i++) {
      t.game.guests.spawnNow();
      t.game.guests.simulate(0.2);
    }
    let peak = t.game.guests.count;
    for (let i = 0; i < 60; i++) {
      t.ops.simulate(1);
      peak = Math.max(peak, t.game.guests.count);
    }
    for (let i = 0; i < 200 && t.game.guests.count < 50; i++) {
      t.game.guests.spawnNow();
      t.game.guests.simulate(0.1);
    }
    return { count: t.game.guests.count, peak, max: t.ops.reputation().maxGuests, cap: t.ops.reputation().demand.capacity };
  });
  check(`[${L}] 同時在園不超過 50 人`, filled.max === 50 && filled.peak <= 50 && filled.count === 50, JSON.stringify(filled));
  check(`[${L}] 達上限時潛在遊客計入「人數上限」`, filled.cap > 0, JSON.stringify(filled));
  // 即時推進時遊客可能隨時離園：補滿後立即讀提示列（最多重試數次）
  let hint = '';
  for (let i = 0; i < 8 && !hint.includes('園區已滿'); i++) {
    await G(page, () => {
      const t = window.__TPT__;
      for (let k = 0; k < 50 && t.game.guests.count < 50; k++) t.game.guests.spawnNow();
    });
    await sleep(350);
    hint = await ctxText(page);
  }
  await G(page, () => window.__TPT__.ops.setSpeed(0)); // 暫停後再讀營運面板
  check(`[${L}] 提示列：園區已滿（50 人上限）`, hint.includes('園區已滿') && hint.includes('50 人上限'), hint);
  await openOps(page);
  txt = await opsText(page);
  check(`[${L}] 營運面板：園區容量不足提示、未入園原因含人數上限`, txt.includes('園區容量不足') && txt.includes('人數上限') && /園內人數 \d+／50 人/.test(txt), txt.slice(0, 900));
  await layoutCheck(page, `${L} 營運面板（容量不足）`);
  await scrollOps(page, '.ops-card .fame-cap');
  await page.screenshot({ path: join(SHOTS, 'rep-capacity-desktop.png') });
  await page.click('.ops-close');
  await G(page, () => window.__TPT__.ops.setSpeed(1));

  // —— 結算：聲望更新一次、升級 Lv.2 通知 ——
  await playToSettlement(page);
  const reports = await G(page, () => window.__TPT__.ops.reports());
  const r1 = reports.at(-1);
  r = await rep(page);
  const expect1 = 59 + (r1.rating.score - 59) * 0.25 * Math.min(r1.rating.samples / 10, 1);
  check(`[${L}] Day 1 結算：新聲望＝59＋(評價−59)×0.25×權重`, close(r.value, expect1) && close(r1.reputation.after, expect1) && r1.reputation.before === 59, `${r1.rating.score?.toFixed(2)} (${r1.rating.samples}) → ${r.value.toFixed(3)}`);
  check(`[${L}] 升級 Lv.2 地方遊樂園（unlocked [2]）`, r.maxLevel === 2 && JSON.stringify(r1.reputation.unlocked) === '[2]', JSON.stringify(r1.reputation));
  const t1 = await toast(page);
  check(`[${L}] 升級通知：園區升級為 Lv.2 地方遊樂園`, t1.includes('園區升級為 Lv.2 地方遊樂園'), t1);
  txt = await opsText(page);
  check(
    `[${L}] 結算報表：聲望與客源、🎉 升級、聲望 59.0 → 新值、潛在客源、人數上限`,
    txt.includes('聲望與客源') && txt.includes('🎉 園區升級') && txt.includes(`59.0 → ${(Math.round(expect1 * 10) / 10).toFixed(1)}`) && txt.includes(`潛在客源 ${r1.demand.potential} 人`) && txt.includes('人數上限'),
    txt.slice(0, 1200),
  );
  check(`[${L}] 報表客源加總一致`, r1.demand.potential === r1.demand.admitted + r1.demand.rejected + r1.demand.capacity + r1.demand.unreachable && r1.demand.admitted === r1.admissions);
  await layoutCheck(page, `${L} 結算報表`);
  await scrollOps(page, '.ops-card .fame-up');
  await page.screenshot({ path: join(SHOTS, 'rep-report-levelup-desktop.png') });
  const hud1 = await hudRep(page);
  check(`[${L}] 狀態列顯示 Lv.2 與新聲望`, hud1.includes('Lv.2') && hud1.includes((Math.round(r.value * 10) / 10).toFixed(1)), hud1);
  results.push(`ℹ Day 1：評價 ${r1.rating.score?.toFixed(1)}（${r1.rating.samples} 人）、聲望 59 → ${r.value.toFixed(2)}、Lv.${r.maxLevel}、潛在 ${r1.demand.potential}、入園 ${r1.admissions}、拒絕 ${r1.rejected}、人數上限 ${r1.demand.capacity}、利潤 ${r1.operatingProfit}`);

  // —— 結算後重複讀取 → 不變；結算畫面存檔 → 重新整理 → 繼續 ——
  for (let i = 0; i < 3; i++) {
    await openOps(page, '每日報表');
    await page.click('.ops-close');
  }
  check(`[${L}] 重複開啟報表聲望不變`, (await rep(page)).value === r.value);
  const saved = await G(page, () => window.__TPT__.save.read('main'));
  check(`[${L}] 結算後自動存檔：v8（M09-C）、聲望、最高等級、lastDay＝1`, saved.file.version === 8 && close(saved.file.park.ops.reputation.value, r.value) && saved.file.park.ops.reputation.maxLevel === 2 && saved.file.park.ops.reputation.lastDay === 1, JSON.stringify(saved.file.park.ops.reputation).slice(0, 200));
  await page.reload();
  await page.waitForFunction(() => window.__TPT__?.ready === true);
  await sleep(600);
  await page.click('[data-action="menu-continue"]');
  await page.waitForFunction(() => !window.__TPT__.save.menuOpen());
  await sleep(400);
  const rl = await rep(page);
  const st = await opsState(page);
  check(`[${L}] 讀檔回到 Day 1 結算畫面：聲望、等級、歷史不變（不重複更新）`, st.phase === 'settlement' && rl.value === r.value && rl.maxLevel === 2 && rl.history.length === 1 && rl.lastDay === 1, JSON.stringify({ st: st.phase, v: rl.value }));
  await G(page, () => window.__TPT__.ops.simulate(5));
  check(`[${L}] 結算畫面推進模擬不重複結算`, (await rep(page)).history.length === 1 && (await G(page, () => window.__TPT__.ops.reports().length)) === 1);

  // —— 下一日：倍率依新聲望 ——
  await G(page, () => window.__TPT__.ops.nextDay());
  await sleep(300);
  r = await rep(page);
  check(`[${L}] Day 2 準備中：吸引力預估＝0.5＋聲望/100`, close(r.attraction.value, 0.5 + r.value / 100) && !r.attraction.fixed);
  check(`[${L}] Day 2 開始營業`, await startDayUi(page));
  await playToSettlement(page);
  const r2 = (await G(page, () => window.__TPT__.ops.reports())).at(-1);
  r = await rep(page);
  check(`[${L}] Day 2 結算：聲望只更新一次、倍率＝開園時聲望`, r.history.length === 2 && close(r2.reputation.before, r1.reputation.after) && close(r2.demand.attraction, 0.5 + r1.reputation.after / 100));
  results.push(`ℹ Day 2：評價 ${r2.rating.score?.toFixed(1)}（${r2.rating.samples} 人）、聲望 ${r2.reputation.before.toFixed(2)} → ${r2.reputation.after.toFixed(2)}、倍率 ×${r2.demand.attraction.toFixed(3)}、潛在 ${r2.demand.potential}、入園 ${r2.admissions}、人數上限 ${r2.demand.capacity}、利潤 ${r2.operatingProfit}`);
  await G(page, () => window.__TPT__.ops.nextDay());
  await sleep(300);
  await openOps(page);
  txt = await opsText(page);
  check(`[${L}] 營運面板：近 2 日聲望趨勢（2 個資料點）`, txt.includes('近 2 日聲望') && (await page.locator('.ops-card .ops-dynamic .fame-trend .fdot').count()) === 2);
  await scrollOps(page, '.ops-card .fame-trend');
  await page.screenshot({ path: join(SHOTS, 'rep-ops-trend-desktop.png') });
  await page.click('.ops-close');
  await finish(ctx);
}

// ———————————————————— 舊存檔：v0.2.0 真實存檔匯入 ————————————————————
if (only('legacy')) {
  const L = 'rep-legacy';
  const ctx = await openPage({ viewport: { width: 1280, height: 800 } }, L, { menu: 'keep' });
  const { page } = ctx;
  const buf = await readFile(join(ROOT, 'tests/fixtures/save-v0.2.0-day4.json'));
  const old = JSON.parse(buf.toString());
  await page.setInputFiles('.menu-file', { name: 'v020.json', mimeType: 'application/json', buffer: buf });
  await page.waitForFunction(() => window.__TPT__.save.dialog() === 'confirm-import', null, { timeout: 5000 }).catch(() => {});
  const preview = (await page.locator('.dialog-card').innerText()).replace(/\s+/g, ' ');
  check(`[${L}] 匯入預覽：v0.2.0、Day 4`, preview.includes('v0.2.0') && preview.includes('Day 4'), preview);
  await page.click('[data-action="dialog-confirm"]');
  await page.waitForFunction(() => !window.__TPT__.save.menuOpen());
  await sleep(400);
  const st = await opsState(page);
  const r = await rep(page);
  check(`[${L}] 遷移：資金、營業日不變；聲望 50、Lv.1、無歷史`, st.money === old.park.money && st.day === 4 && r.value === 50 && r.maxLevel === 1 && r.history.length === 0 && r.lastDay === 3, JSON.stringify({ money: st.money, day: st.day, v: r.value }));
  const rides = await G(page, () => window.__TPT__.rides.list());
  check(`[${L}] 遷移：設施耐久度與已安排保養保留`, JSON.stringify(rides.map((x) => Math.round(x.durability * 10) / 10)) === JSON.stringify(old.park.rides.map((x) => Math.round(x.durability * 10) / 10)), JSON.stringify(rides.map((x) => x.durability)));
  check(`[${L}] 遷移：員工 2 名保留`, (await G(page, () => window.__TPT__.staff.list().length)) === 2);
  const saved = await G(page, () => window.__TPT__.save.read('main'));
  check(`[${L}] 匯入後主存檔為 v8（M09-C）`, saved.file.version === 8 && saved.file.park.ops.reputation.value === 50);
  await openOps(page, '每日報表');
  const txt = await opsText(page);
  check(`[${L}] 舊報表顯示「沒有聲望與客源資料」`, txt.includes('沒有聲望與客源資料'), txt.slice(0, 300));
  await page.screenshot({ path: join(SHOTS, 'rep-legacy-report-desktop.png') });
  await page.click('.ops-close');
  check(`[${L}] Day 4 開始營業`, await startDayUi(page));
  await playToSettlement(page);
  const r4 = (await G(page, () => window.__TPT__.ops.reports())).at(-1);
  const after = await rep(page);
  check(`[${L}] Day 4 結算：聲望自 50 更新一次`, r4.day === 4 && r4.reputation.before === 50 && after.history.length === 1 && close(after.value, r4.reputation.after));
  results.push(`ℹ v0.2.0 存檔（Day 4）：評價 ${r4.rating.score?.toFixed(1)}（${r4.rating.samples} 人）、聲望 50 → ${after.value.toFixed(2)}、潛在 ${r4.demand.potential}、入園 ${r4.admissions}`);
  await finish(ctx);
}

// ———————————————————— 手機（觸控模擬） ————————————————————
for (const [name, dev] of [
  ['portrait', devices['iPhone 13']],
  ['landscape', devices['iPhone 13 landscape']],
]) {
  if (!only(name)) continue;
  const L = `rep-mobile-${name}`;
  const ctx = await openPage({ ...dev }, L);
  const { page } = ctx;
  const built = await buildPark(page);
  check(`[${L}] 建造測試園區`, built.ok);
  await layoutCheck(page, `${L} 狀態列`);
  const box = await page.locator('.stat-rep').boundingBox();
  check(`[${L}] 狀態列聲望可見`, !!box && box.width > 20 && (await hudRep(page)).includes('Lv.1'), JSON.stringify(box));
  await page.screenshot({ path: join(SHOTS, `rep-hud-mobile-${name}.png`) });
  await page.tap('[data-action="open-ops"]');
  await sleep(300);
  await layoutCheck(page, `${L} 營運面板`);
  check(`[${L}] 營運面板顯示園區聲望`, (await opsText(page)).includes('園區聲望'));
  await page.screenshot({ path: join(SHOTS, `rep-ops-mobile-${name}.png`) });
  await page.tap('.ops-close');
  await G(page, () => window.__TPT__.ops.setReputation(59));
  await page.tap('[data-action="start-day"]');
  await page.waitForFunction(() => window.__TPT__.ops.state().phase === 'open');
  await playToSettlement(page);
  await sleep(300);
  await layoutCheck(page, `${L} 結算報表`);
  const t = await opsText(page);
  check(`[${L}] 結算報表顯示聲望與客源`, t.includes('聲望與客源') && t.includes('潛在客源'));
  await scrollOps(page, '.ops-card .ops-report .fame-up, .ops-card .ops-report .fame-trend');
  await page.screenshot({ path: join(SHOTS, `rep-report-mobile-${name}.png`) });
  await finish(ctx);
}

await done();
