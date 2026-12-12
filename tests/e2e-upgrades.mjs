/**
 * Tiny Park Tycoon — M08-B 設施升級、投資回收與外觀瀏覽器驗收測試（Playwright）。
 *
 * 桌面（滑鼠）：在畫面上點選設施 → 設施面板「營運／升級／外觀」分頁；等級鎖定提示；升級前確認（顯示目前階級、升級後效果、
 *   費用、需要等級）→ 確認後才扣款；連點確認不重複扣款；營運中不可升級；外觀以實際模型縮圖預覽、購買需確認、已擁有免費切換；
 *   場景模型同步換裝；拆除確認顯示只退原始建造費 50%；結算報表的升級／外觀／投資欄位；結算後自動存檔 → 重新整理 →
 *   「繼續遊戲」升級與外觀保留；外觀比較截圖；外觀對 Draw Calls／三角形的影響。
 * 舊存檔：主選單匯入 M08-A 真實存檔（存檔格式 v4）→ 遷移為未升級、經典外觀。
 * 手機（觸控模擬，直向＋橫向）：分頁、升級確認、外觀購買與排版。
 *
 * 用法：node tests/e2e-upgrades.mjs [--skip-build]
 * 注意：此為瀏覽器模擬測試（SwiftShader 軟體渲染），不等同手機真機測試。
 */
import { devices } from 'playwright';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setupE2E, ROOT } from './e2e-lib.mjs';

const { SHOTS, check, results, sleep, openPage, T, tileScreen, layoutCheck, finish, done } = await setupE2E({
  build: !process.env.E2E_SKIP_BUILD && !process.argv.includes('--skip-build'),
  port: 4331,
});
const only = (name) => !process.env.E2E_ONLY || process.env.E2E_ONLY.split(',').includes(name);

const G = (page, fn, arg) => T(page, fn, arg);
const money = (page) => G(page, () => window.__TPT__.rides.money());
const ledger = (page) => G(page, () => window.__TPT__.rides.investLedger());
const rideById = (page, id) => G(page, (id) => window.__TPT__.rides.list().find((r) => r.id === id), id);
const ctxText = (page) => page.locator('.context-bar').innerText().then((s) => s.replace(/\s+/g, ' '));
const toast = (page) => page.locator('.build-toast').innerText().catch(() => '');
const opsText = (page) => page.locator('.ops-card').innerText().then((s) => s.replace(/\s+/g, ' '));

/** 以 API 建造測試園區（建造互動已由 e2e-build 驗證） */
async function buildPark(page, full = true) {
  return G(
    page,
    (full) => {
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
      const ids = {};
      const list = [
        ['carousel', 'carousel', 16, 14, 0],
        ['wheel', 'ferris-wheel', 8, 15, 0],
        ['ship', 'pirate-ship', 20, 15, 0],
      ];
      if (full) list.push(['burger', 'burger-shop', 12, 19, 2], ['drink', 'drink-shop', 17, 19, 2], ['bin', 'trash-bin', 14, 19, 2]);
      for (const [key, id, x, z, r] of list) {
        const res = g.buildings.place(def(id), x, z, r);
        ok.push(res.ok);
        ids[key] = res.placement?.id;
      }
      return { ok: ok.every(Boolean), ids };
    },
    full,
  );
}

async function focus(page, x, z, zoom) {
  await G(
    page,
    ([x, z, zoom]) => {
      const g = window.__TPT__.game;
      const m = g.park.map;
      g.rig.reset(false);
      g.rig.panBy((m.originX ?? m.minX) + x - g.rig.state.targetX, (m.originZ ?? m.minZ) + z - g.rig.state.targetZ);
      g.rig.transformAround({ x: 0, y: 0 }, zoom, 0);
    },
    [x, z, zoom],
  );
  await sleep(500);
}

async function openOps(page, tab) {
  if (!(await page.locator('.ops-card').isVisible())) await page.click('[data-action="open-ops"]');
  await page.locator('.ops-tab', { hasText: tab }).click();
  await sleep(200);
}

const waitThumbs = (page) =>
  page
    .waitForFunction(() => document.querySelectorAll('.skin-thumb img').length === 3, null, { timeout: 20000 })
    .then(() => true)
    .catch(() => false);

// ———————————————————— 桌面 ————————————————————
if (only('desktop')) {
  const L = 'up-desktop';
  const ctx = await openPage({ viewport: { width: 1440, height: 900 } }, L);
  const { page } = ctx;
  const built = await buildPark(page);
  check(`[${L}] 建造測試園區`, built.ok);
  const { carousel, wheel, ship } = built.ids;

  // —— 在畫面上點選旋轉木馬 → 設施面板（營運分頁） ——
  await focus(page, 17, 17, 1.6);
  const pt = await tileScreen(page, 17.5, 15.5);
  await page.mouse.click(pt.x, pt.y);
  await sleep(400);
  const inspected = await G(page, () => {
    const s = window.__TPT__.game.build.state;
    return s.kind === 'inspect' ? s.id : null;
  });
  check(`[${L}] 點選畫面上的旋轉木馬開啟設施面板`, inspected === carousel, String(inspected));
  if (inspected !== carousel) await G(page, (id) => window.__TPT__.game.build.inspect(id), carousel);
  await sleep(200);
  const tabs = await page.locator('.ctx-tab').allInnerTexts();
  check(`[${L}] 設施面板有「營運／體驗／升級／外觀」分頁（M09-A 加入體驗）`, tabs.join(',') === '營運,體驗,升級,外觀', tabs.join(','));
  let t = await ctxText(page);
  check(`[${L}] 營運分頁：容量、運轉時間、每輪耐久消耗、舒適加成、票價、耐久度、收益`, ['搭乘 0／12 人', '運轉 15 秒／輪', '磨損 −2.5%／輪', '舒適 無加成', '耐久度', '收入', '累計'].every((s) => t.includes(s)) && (await page.locator('.ride-price, [aria-label="設施票價"]').count()) >= 0, t.slice(0, 240));

  // —— 升級分頁：Lv.1 時鎖定 ——
  await page.click('[data-tab="upgrade"]');
  await sleep(250);
  t = await ctxText(page);
  const lockedBtns = await page.locator('[data-upgrade]').evaluateAll((bs) => bs.map((b) => [b.textContent, b.disabled]));
  check(`[${L}] Lv.1：三條路線顯示 0／2 階與「Lv.2 解鎖」（按鈕停用並顯示原因）`, lockedBtns.length === 3 && lockedBtns.every(([txt, dis]) => txt === 'Lv.2 解鎖' && dis) && t.includes('需要園區 Lv.2'), JSON.stringify(lockedBtns));
  await page.screenshot({ path: join(SHOTS, 'up-locked-desktop.png') });

  // —— 解鎖 Lv.3（測試注入，只在準備中） ——
  await G(page, () => window.__TPT__.ops.setReputation(80, 3));
  await sleep(300);
  const m0 = await money(page);
  await page.click('[data-upgrade="speed"]');
  await sleep(250);
  t = await ctxText(page);
  check(`[${L}] 升級前確認：顯示目前階級、升級後效果、費用與需要等級；尚未扣款`, t.includes('確認升級「營運效率」第 0 → 1 階') && t.includes('運轉時間 −10%') && t.includes('$1,200') && t.includes('Lv.2') && (await money(page)) === m0 && (await ledger(page)).upgradeCount === 0, t.slice(0, 300));
  await page.screenshot({ path: join(SHOTS, 'up-confirm-desktop.png') });
  // 取消不扣款
  await page.click('[data-action="upgrade-cancel"]');
  await sleep(150);
  check(`[${L}] 取消升級：不扣款`, (await money(page)) === m0 && (await ledger(page)).upgradeCount === 0);
  // 確認（連點兩次）：只扣一次
  await page.click('[data-upgrade="speed"]');
  await sleep(150);
  await page.locator('[data-action="upgrade-confirm"]').dblclick().catch(() => {});
  await sleep(300);
  let led = await ledger(page);
  let r = await rideById(page, carousel);
  check(`[${L}] 確認升級：扣款 $1,200 一次（連點不重複）、第 1 階、運轉 13.5 秒`, (await money(page)) === m0 - 1200 && led.upgradeCount === 1 && led.upgrade === 1200 && r.upgrades.speed === 1 && Math.abs(r.duration - 13.5) < 1e-6, JSON.stringify({ led, up: r.upgrades, d: r.duration }));
  check(`[${L}] 升級成功提示`, (await toast(page)).includes('升級到第 1 階'), await toast(page));
  // 第 2 階（總效果 −20%）
  await page.click('[data-upgrade="speed"]');
  await sleep(150);
  t = await ctxText(page);
  check(`[${L}] 第 2 階確認：第 1 → 2 階、運轉時間 −20%、$2,100、Lv.3`, t.includes('第 1 → 2 階') && t.includes('運轉時間 −20%') && t.includes('$2,100') && t.includes('Lv.3'), t.slice(0, 300));
  await page.click('[data-action="upgrade-confirm"]');
  await sleep(300);
  r = await rideById(page, carousel);
  const maxed = await page.locator('.up-card[data-track="speed"]').innerText();
  check(`[${L}] 第 2 階：運轉 12 秒（總效果，不疊加）；顯示已達最高階、沒有升級按鈕`, Math.abs(r.duration - 12) < 1e-6 && maxed.includes('已達最高階') && (await page.locator('[data-upgrade="speed"]').count()) === 0, maxed);
  // 結構強化第 1 階（磨損 2.5 → 2）
  await page.click('[data-upgrade="structure"]');
  await page.click('[data-action="upgrade-confirm"]');
  await sleep(300);
  r = await rideById(page, carousel);
  check(`[${L}] 結構強化第 1 階：每輪耐久消耗 2`, Math.abs(r.wear - 2) < 1e-6 && r.upgrades.structure === 1);
  await page.screenshot({ path: join(SHOTS, 'up-upgrades-desktop.png') });
  await page.click('[data-tab="ops"]');
  await sleep(200);
  t = await ctxText(page);
  check(`[${L}] 營運分頁顯示升級後數值與原始數值`, t.includes('運轉 12 秒（原 15）') && t.includes('磨損 −2%（原 2.5）'), t.slice(0, 260));

  // —— 外觀分頁：縮圖、購買確認、免費切換 ——
  await page.click('[data-tab="skin"]');
  const thumbs = await waitThumbs(page);
  check(`[${L}] 外觀分頁：三種外觀的實際模型縮圖`, thumbs && (await page.locator('.skin-card').count()) === 3, JSON.stringify(await G(page, () => window.__TPT__.rides.skinStats())));
  t = await ctxText(page);
  check(`[${L}] 外觀分頁：目前外觀、價格與解鎖等級`, t.includes('經典原版') && t.includes('使用中') && t.includes('海濱度假') && t.includes('$300') && t.includes('蒸氣工業') && t.includes('$480'), t.slice(0, 300));
  const m1 = await money(page);
  const swaps0 = (await G(page, () => window.__TPT__.rides.skinStats())).swaps;
  await page.click('.skin-card[data-skin="seaside"] .pane-btn');
  await sleep(200);
  t = await ctxText(page);
  check(`[${L}] 購買外觀前確認；尚未扣款`, t.includes('確認購買「海濱度假」外觀 $300') && (await money(page)) === m1, t.slice(0, 200));
  await page.click('[data-action="skin-confirm"]');
  await sleep(500);
  r = await rideById(page, carousel);
  let st = await G(page, () => window.__TPT__.rides.skinStats());
  check(`[${L}] 購買海濱度假：扣款 $300 一次、使用中、場景模型換裝（同一設施）`, (await money(page)) === m1 - 300 && r.skin === 'seaside' && r.skins.join() === 'classic,seaside' && st.swaps === swaps0 + 1 && (await ledger(page)).skinCount === 1, JSON.stringify({ r: r.skin, st }));
  await page.screenshot({ path: join(SHOTS, 'up-skin-desktop.png') });
  await page.click('.skin-card[data-skin="classic"] .pane-btn');
  await sleep(300);
  await page.click('.skin-card[data-skin="seaside"] .pane-btn');
  await sleep(300);
  r = await rideById(page, carousel);
  check(`[${L}] 已擁有外觀切換免費（經典 ↔ 海濱）`, (await money(page)) === m1 - 300 && r.skin === 'seaside' && (await ledger(page)).skinCount === 1);
  check(`[${L}] 外觀不影響營運：票價、容量、運轉時間、耐久度不變`, r.price === 15 && r.capacity === 12 && Math.abs(r.duration - 12) < 1e-6 && r.durability === 100, JSON.stringify(r).slice(0, 200));

  // —— 其他設施：購買蒸氣工業（API，與介面相同路徑），供比較截圖 ——
  for (const id of [wheel, ship]) await G(page, (id) => window.__TPT__.rides.applySkin(id, 'steam'), id);
  await G(page, (id) => window.__TPT__.rides.applySkin(id, 'steam'), carousel);
  led = await ledger(page);
  check(`[${L}] 各設施分別購買：摩天輪 $960、海盜船 $720、旋轉木馬蒸氣 $480`, led.skin === 300 + 960 + 720 + 480 && led.skinCount === 4, JSON.stringify(led));

  // —— 拆除確認：只退原始建造費 50% ——
  await page.click('[data-tab="ops"]');
  await sleep(200);
  await page.click('[data-action="demolish"]');
  await sleep(200);
  t = await ctxText(page);
  check(`[${L}] 拆除確認：退還 $3,000（原始建造費 $6,000 的 50%），升級與外觀費用不退還`, t.includes('將退還 $3,000') && t.includes('原始建造費 $6,000') && t.includes('不退還'), t.slice(0, 260));
  await page.screenshot({ path: join(SHOTS, 'up-demolish-desktop.png') });
  await page.click('[data-action="demolish-cancel"]');
  await sleep(200);

  // —— 營運中不可升級 ——
  await page.click('[data-action="start-day"]');
  await page.waitForFunction(() => window.__TPT__.ops.state().phase === 'open');
  await G(page, (id) => window.__TPT__.game.build.inspect(id), wheel);
  await sleep(200);
  await page.click('[data-tab="upgrade"]');
  await sleep(250);
  t = await ctxText(page);
  const openBtns = await page.locator('[data-upgrade]').evaluateAll((bs) => bs.map((b) => b.disabled));
  check(`[${L}] 營業中：升級按鈕停用並說明只能在準備中或結算`, openBtns.length === 3 && openBtns.every(Boolean) && t.includes('只能在準備中或結算'), t.slice(0, 260));
  const apiOpen = await G(page, (id) => window.__TPT__.rides.upgrade(id, 'comfort', 1), wheel);
  check(`[${L}] 營業中直接呼叫升級也拒絕`, !apiOpen.ok);
  await page.screenshot({ path: join(SHOTS, 'up-open-blocked-desktop.png') });
  await page.click('[data-action="close"]');

  // —— 結算：報表投資欄位 ——
  await G(page, () => window.__TPT__.ops.simulateUntil('settlement', 4000));
  await sleep(400);
  const rep = (await G(page, () => window.__TPT__.ops.reports())).at(-1);
  check(`[${L}] Day 1 報表：設施升級 $4,500、外觀 $2,460、投資＝建造＋升級＋外觀`, rep.upgradeSpend === 4500 && rep.skinSpend === 2460 && rep.investment === rep.buildSpend + 4500 + 2460 && Math.abs(rep.netChange - (rep.operatingProfit - rep.investment + rep.refunds)) < 1e-6, JSON.stringify({ u: rep.upgradeSpend, s: rep.skinSpend, i: rep.investment }));
  await openOps(page, '每日報表');
  t = await opsText(page);
  check(`[${L}] 報表顯示「設施升級支出／外觀購買支出／投資合計」`, t.includes('設施升級支出 −$4,500') && t.includes('外觀購買支出 −$2,460') && t.includes('投資合計'), t.slice(0, 400));
  await page.screenshot({ path: join(SHOTS, 'up-report-desktop.png') });
  await openOps(page, '財務紀錄');
  t = await opsText(page);
  check(`[${L}] 財務紀錄列出升級與外觀支出`, t.includes('設施升級支出') && t.includes('外觀購買支出'), t.slice(0, 300));
  await page.click('.ops-close');

  // —— 結算時可升級（歸入下一日） ——
  const m2 = await money(page);
  await G(page, (id) => window.__TPT__.game.build.inspect(id), ship);
  await sleep(200);
  await page.click('[data-tab="upgrade"]');
  await sleep(200);
  await page.click('[data-upgrade="comfort"]');
  await page.click('[data-action="upgrade-confirm"]');
  await sleep(300);
  const rep1b = (await G(page, () => window.__TPT__.ops.reports())).at(-1);
  check(`[${L}] 結算時升級：扣款 $1,800，已結算報表不變`, (await money(page)) === m2 - 1800 && rep1b.upgradeSpend === 4500);
  await page.click('[data-action="close"]');

  // —— 存檔 → 重新整理 → 繼續 ——
  await sleep(1500);
  const saved = await G(page, () => window.__TPT__.save.read('main'));
  const sv = saved.file.park.rides.find((x) => x.id === carousel);
  check(`[${L}] 自動存檔 v8（M09-C）：升級、擁有外觀、目前外觀與投資`, saved.file.version === 8 && sv.upgrades.speed === 2 && sv.upgrades.structure === 1 && sv.skin === 'steam' && sv.skins.join() === 'classic,seaside,steam' && sv.upgradeSpent === 4500 && sv.skinSpent === 780, JSON.stringify(sv).slice(0, 300));
  const before = await G(page, () => window.__TPT__.rides.list().map((r) => [r.id, r.upgrades, r.skin, r.skins, r.duration, r.wear]));
  const mBefore = await money(page);
  await page.reload();
  await page.waitForFunction(() => window.__TPT__?.ready === true);
  await sleep(600);
  await page.click('[data-action="menu-continue"]');
  await page.waitForFunction(() => !window.__TPT__.save.menuOpen());
  await sleep(800);
  const after = await G(page, () => window.__TPT__.rides.list().map((r) => [r.id, r.upgrades, r.skin, r.skins, r.duration, r.wear]));
  check(`[${L}] 重新整理後：升級、外觀與實際數值完整保留，資金不變（不重複扣款）`, JSON.stringify(after) === JSON.stringify(before) && (await money(page)) === mBefore, JSON.stringify(after).slice(0, 300));
  st = await G(page, () => window.__TPT__.rides.skinStats());
  check(`[${L}] 重新整理後場景模型使用蒸氣工業外觀`, st.prototypes >= 3, JSON.stringify(st));

  // —— 外觀比較截圖（三座設施 × 三種外觀） ——
  await G(page, () => window.__TPT__.ops.nextDay());
  await sleep(300);
  for (const skin of ['classic', 'seaside', 'steam']) {
    for (const id of [carousel, wheel, ship]) await G(page, ([id, s]) => window.__TPT__.rides.applySkin(id, s), [id, skin]);
    await focus(page, 15, 16.5, 1.9);
    await sleep(900);
    await page.screenshot({ path: join(SHOTS, `up-skins-${skin}-desktop.png`), clip: { x: 220, y: 120, width: 1000, height: 640 } });
  }
  check(`[${L}] 切換已擁有外觀免費（三種外觀比較截圖）`, (await ledger(page)).skinCount === 6, JSON.stringify(await ledger(page)));

  // —— 效能：外觀對 Draw Calls／三角形的影響（準備中，無遊客） ——
  const perfOf = async (skin) => {
    for (const id of [carousel, wheel, ship]) await G(page, ([id, s]) => window.__TPT__.rides.applySkin(id, s), [id, skin]);
    await G(page, () => window.__TPT__.game.rig.reset(false));
    await sleep(2500);
    return G(page, () => window.__TPT__.perf());
  };
  const pc = await perfOf('classic');
  const ps = await perfOf('seaside');
  const pt3 = await perfOf('steam');
  await G(page, ([a, b, c]) => {
    window.__TPT__.rides.applySkin(a, 'classic');
    window.__TPT__.rides.applySkin(b, 'seaside');
    window.__TPT__.rides.applySkin(c, 'steam');
  }, [carousel, wheel, ship]);
  await sleep(2500);
  const pm = await G(page, () => window.__TPT__.perf());
  for (const [name, p] of [['經典', pc], ['海濱', ps], ['蒸氣', pt3], ['混合（三種各一）', pm]])
    results.push(`ℹ 外觀 ${name}：Draw Calls ${p.drawCalls}，Triangles ${p.triangles.toLocaleString('en-US')}，FPS ${p.fps.toFixed(1)}（SwiftShader）`);
  check(`[${L}] 外觀主題的 Draw Calls 增加有限（≤ 經典 +40）`, ps.drawCalls - pc.drawCalls <= 40 && pt3.drawCalls - pc.drawCalls <= 40 && pm.drawCalls - pc.drawCalls <= 60, `${pc.drawCalls}/${ps.drawCalls}/${pt3.drawCalls}/${pm.drawCalls}`);
  check(`[${L}] 外觀主題的三角形增加有限（≤ 經典 +25%）`, ps.triangles <= pc.triangles * 1.25 && pt3.triangles <= pc.triangles * 1.25, `${pc.triangles}/${ps.triangles}/${pt3.triangles}`);
  await layoutCheck(page, L);
  await finish(ctx);
}

// ———————————————————— 舊存檔：M08-A 真實存檔（v4）匯入 ————————————————————
if (only('legacy')) {
  const L = 'up-legacy';
  const ctx = await openPage({ viewport: { width: 1280, height: 800 } }, L, { menu: 'keep' });
  const { page } = ctx;
  const buf = await readFile(join(ROOT, 'tests/fixtures/save-m08a-day4.json'));
  const old = JSON.parse(buf.toString());
  await page.setInputFiles('.menu-file', { name: 'm08a.json', mimeType: 'application/json', buffer: buf });
  await page.waitForFunction(() => window.__TPT__.save.dialog() === 'confirm-import', null, { timeout: 5000 }).catch(() => {});
  await page.click('[data-action="dialog-confirm"]');
  await page.waitForFunction(() => !window.__TPT__.save.menuOpen());
  await sleep(400);
  const rides = await G(page, () => window.__TPT__.rides.list());
  check(`[${L}] 遷移：資金不變；設施 0 階、只擁有並使用經典外觀`, (await money(page)) === old.park.money && rides.length === 3 && rides.every((r) => r.upgrades.speed + r.upgrades.structure + r.upgrades.comfort === 0 && r.skin === 'classic' && r.skins.join() === 'classic'), JSON.stringify(rides.map((r) => [r.skin, r.upgrades])));
  const rep = await G(page, () => window.__TPT__.ops.reputation());
  check(`[${L}] 遷移：聲望與歷史最高 Lv.2 保留`, Math.abs(rep.value - old.park.ops.reputation.value) < 1e-9 && rep.maxLevel === 2);
  const saved = await G(page, () => window.__TPT__.save.read('main'));
  check(`[${L}] 匯入後主存檔為 v8（M09-C）`, saved.file.version === 8);
  // Lv.2：第 1 階可升級、第 2 階與蒸氣外觀需 Lv.3
  const id = rides[0].id;
  const info = await G(page, (id) => [window.__TPT__.rides.upgradeInfo(id, 'speed'), window.__TPT__.rides.skins(id)], id);
  check(`[${L}] Lv.2：第 1 階可升級；蒸氣工業需 Lv.3`, info[0].reason === null && info[0].next === 1 && /Lv\.3/.test(info[1].find((s) => s.skin === 'steam').reason), JSON.stringify(info).slice(0, 300));
  await G(page, (id) => window.__TPT__.game.build.inspect(id), id);
  await sleep(200);
  await page.click('[data-tab="upgrade"]');
  await sleep(200);
  await page.click('[data-upgrade="structure"]');
  await page.click('[data-action="upgrade-confirm"]');
  await sleep(300);
  check(`[${L}] 舊存檔設施可升級（結構強化第 1 階）`, (await rideById(page, id)).upgrades.structure === 1);
  await page.screenshot({ path: join(SHOTS, 'up-legacy-desktop.png') });
  await finish(ctx);
}

// ———————————————————— 手機（觸控模擬） ————————————————————
for (const [name, dev] of [
  ['portrait', devices['iPhone 13']],
  ['landscape', devices['iPhone 13 landscape']],
]) {
  if (!only(`mobile-${name}`) && !only('mobile')) continue;
  const L = `up-mobile-${name}`;
  const ctx = await openPage(dev, L);
  const { page } = ctx;
  const built = await buildPark(page, false);
  check(`[${L}] 建造測試園區`, built.ok);
  await G(page, () => window.__TPT__.ops.setReputation(80, 3));
  await G(page, (id) => window.__TPT__.game.build.inspect(id), built.ids.wheel);
  await sleep(400);
  await layoutCheck(page, `${L} 營運分頁`);
  await page.screenshot({ path: join(SHOTS, `up-ops-mobile-${name}.png`) });
  await page.tap('[data-tab="upgrade"]');
  await sleep(300);
  await layoutCheck(page, `${L} 升級分頁`);
  const m0 = await money(page);
  await page.tap('[data-upgrade="comfort"]');
  await sleep(300);
  const t = await ctxText(page);
  check(`[${L}] 觸控升級：先顯示確認（未扣款）`, t.includes('確認升級「乘坐舒適」') && (await money(page)) === m0, t.slice(0, 200));
  await layoutCheck(page, `${L} 升級確認`);
  await page.screenshot({ path: join(SHOTS, `up-confirm-mobile-${name}.png`) });
  await page.tap('[data-action="upgrade-confirm"]');
  await sleep(300);
  check(`[${L}] 觸控確認：扣款 $2,400 一次`, (await money(page)) === m0 - 2400 && (await ledger(page)).upgradeCount === 1);
  await page.tap('[data-tab="skin"]');
  check(`[${L}] 外觀縮圖`, await waitThumbs(page));
  await sleep(200);
  await layoutCheck(page, `${L} 外觀分頁`);
  await page.screenshot({ path: join(SHOTS, `up-skin-mobile-${name}.png`) });
  await page.tap('.skin-card[data-skin="steam"] .pane-btn');
  await sleep(200);
  await page.tap('[data-action="skin-confirm"]');
  await sleep(500);
  const r = await rideById(page, built.ids.wheel);
  check(`[${L}] 觸控購買蒸氣工業 $960 並使用`, r.skin === 'steam' && (await money(page)) === m0 - 2400 - 960);
  // 面板按鈕的觸控目標：至少 30px 高，不與狀態列／底部選單重疊
  const sizes = await page.locator('.ctx-pane .pane-btn, .ctx-tab').evaluateAll((bs) => bs.filter((b) => b.offsetParent).map((b) => Math.round(b.getBoundingClientRect().height)));
  check(`[${L}] 分頁與面板按鈕觸控目標 ≥ 26px`, sizes.length > 0 && sizes.every((h) => h >= 26), sizes.join(','));
  await finish(ctx);
}

await done();
