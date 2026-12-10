/**
 * Tiny Park Tycoon — M06-B 存檔系統與完整 MVP 流程瀏覽器驗收測試（Playwright）。
 *
 * 每個情境使用獨立的瀏覽器環境（獨立 localStorage）：
 *  A. 桌面完整流程：主選單 → 新遊戲（$50,000、空地）→ 建造道路、遊樂設施、商店與服務 → 以介面設定門票與票價（自動存檔）
 *     → 開始營業（開園前檢查點）→ 遊客入園、排隊、搭乘、購買、使用廁所與長椅 → 收入、成本與評價 → 閉園結算（自動存檔）
 *     → 下一日（自動存檔）連續 3 天 → 營業中重新整理（回到開園前檢查點、沒有離線收益）→ 讀檔後再營運一天
 *     → 關閉頁面重新開啟 → 繼續遊戲；資金、建築、報表與評價延續；重複讀檔不增加場景物件與主迴圈；匯出存檔；返回主選單確認。
 *  B. 損毀與備份：主存檔損毀 → 由備份還原；匯入錯誤檔案（JSON 錯誤、版本、座標、重疊、過大）不影響目前存檔；
 *     匯入有效檔案（預覽 → 確認 → 原存檔保留為備份）；新遊戲取消保留存檔；存檔失敗（容量不足）保留原存檔、開園前提示。
 *  C. 多分頁衝突：舊分頁不會自動覆寫較新的存檔，可載入最新存檔。
 *  D. 瀏覽器限制本機儲存：主選單提示、可遊玩、開園前提示無法存檔。
 *  E. 手機直向／橫向（觸控模擬）：主選單、存檔面板、對話框排版與觸控不穿透到場景。
 *
 * 用法：node tests/e2e-save.mjs [--skip-build]
 * 注意：此為瀏覽器模擬測試（SwiftShader 軟體渲染），不等同手機真機測試；效能數據不代表真機。
 */
import { devices } from 'playwright';
import { join } from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';
import { setupE2E } from './e2e-lib.mjs';

const { SHOTS, check, results, sleep, openPage, T, layoutCheck, finish, done, touch } = await setupE2E({
  build: !process.env.E2E_SKIP_BUILD && !process.argv.includes('--skip-build'),
  port: 4327,
});
const only = (name) => !process.env.E2E_ONLY || process.env.E2E_ONLY.split(',').includes(name);

const G = (page, fn, arg) => T(page, fn, arg);
const ops = (page) => G(page, () => window.__TPT__.ops.state());
const fin = (page) => G(page, () => window.__TPT__.ops.finance());
const saveStatus = (page) => G(page, () => window.__TPT__.save.status());
const readSlot = (page, slot = 'main') => G(page, (slot) => window.__TPT__.save.read(slot), slot);
const rawSlot = (page, slot = 'main') => G(page, (slot) => window.__TPT__.save.raw(slot), slot);
const money$ = (n) => `${n < 0 ? '−' : ''}$${Math.abs(n).toLocaleString('en-US')}`;
const placements = (page) => G(page, () => window.__TPT__.build.placements());
const dialogId = (page) => G(page, () => window.__TPT__.save.dialog());
/** 與鍵順序無關的比較（讀檔驗證會重建物件） */
const canon = (v) => JSON.stringify(v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.localeCompare(b))) : x));
const EXPORT_FILE = join(SHOTS, 'save-export-day1.json');

/** 等待自動存檔（延遲合併）寫入 */
async function waitSaved(page, label, timeout = 5000) {
  const ok = await page
    .waitForFunction(() => {
      const s = window.__TPT__.save.status();
      return !s.pending && !s.dirty;
    }, null, { timeout })
    .then(() => true)
    .catch(() => false);
  if (!ok) check(`[${label}] 自動存檔完成`, false, JSON.stringify(await saveStatus(page)));
  return ok;
}

/** 以 API 建造測試園區（建造互動已由 e2e-build 驗證；建造事件同樣觸發自動存檔） */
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
      ['bench', 'bench', 9, 19, 2],
      ['bench2', 'bench', 17, 23, 2],
      ['tree1', 'park-tree', 13, 23, 0],
      ['tree2', 'park-tree', 14, 21, 1],
    ]) {
      const res = g.buildings.place(def(id), x, z, r);
      ok.push(res.ok);
      ids[key] = res.placement?.id;
    }
    return { ok: ok.every(Boolean), ids };
  });
}

/** 以介面開始營業（HUD「開始營業」），等待開園 */
async function startDayUi(page) {
  await page.click('[data-action="start-day"]');
  return page
    .waitForFunction(() => window.__TPT__.ops.state().phase === 'open', null, { timeout: 5000 })
    .then(() => true)
    .catch(() => false);
}

/** 推進到結算（固定步長），等待結算後自動存檔 */
async function playToSettlement(page) {
  await G(page, () => window.__TPT__.ops.simulateUntil('settlement', 2500));
  await sleep(200);
}

/** 以介面進入下一日（報表的「下一日」按鈕） */
async function nextDayUi(page) {
  const opened = await G(page, () => window.__TPT__.ops.panel().open);
  if (!opened) await page.click('[data-action="show-report"]');
  await page.click('.ops-card [data-action="next-day"]');
  await page.waitForFunction(() => window.__TPT__.ops.state().phase === 'preparing', null, { timeout: 5000 });
}

function reconciled(r) {
  return (
    r.operatingRevenue === r.ticketRevenue + r.rideRevenue + r.foodRevenue &&
    r.operatingCost === r.rideCosts + r.maintenance + r.foodCost &&
    r.operatingProfit === r.operatingRevenue - r.operatingCost &&
    r.netChange === r.operatingProfit - r.buildSpend + r.refunds &&
    r.endMoney === r.startMoney + r.netChange
  );
}

/** 主選單排版：卡片在畫面內、按鈕文字未裁切、場景不接收點擊 */
async function menuLayout(page, label) {
  const info = await G(page, () => {
    const card = document.querySelector('.menu-layer:not([hidden]) .menu-card, .modal-layer .dialog-card');
    const r = card?.getBoundingClientRect().toJSON();
    const btns = [...document.querySelectorAll('.menu-layer:not([hidden]) .menu-btn, .modal-layer .menu-btn')].filter((e) => e.offsetParent);
    const clipped = btns.filter((e) => e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 1).map((e) => e.textContent);
    const small = btns.filter((e) => e.getBoundingClientRect().height < 36).map((e) => e.textContent);
    const center = card ? document.elementFromPoint(r.left + r.width / 2, r.top + 8) : null;
    const corner = document.elementFromPoint(4, innerHeight - 4);
    return {
      r,
      vw: innerWidth,
      vh: innerHeight,
      clipped,
      small,
      inCard: !!center && card.contains(center),
      cornerIsCanvas: corner?.classList.contains('game-canvas') ?? false,
      scroll: [scrollX, scrollY],
    };
  });
  const r = info.r;
  check(`[${label}] 選單卡片在畫面內`, !!r && r.left >= -0.5 && r.top >= -0.5 && r.right <= info.vw + 0.5 && r.bottom <= info.vh + 0.5, JSON.stringify(r));
  check(`[${label}] 選單按鈕文字未裁切`, info.clipped.length === 0, info.clipped.join(','));
  check(`[${label}] 選單按鈕高度 ≥ 36px（觸控）`, info.small.length === 0, info.small.join(','));
  check(`[${label}] 選單遮罩覆蓋場景（點擊不穿透）`, info.inCard && !info.cornerIsCanvas);
  check(`[${label}] 頁面未捲動`, info.scroll[0] === 0 && info.scroll[1] === 0);
}

// ═══════════════ A. 桌面完整 MVP 流程 ═══════════════
const perfNotes = {};
if (only('desktop')) {
  const L = '桌面存檔';
  const ctx = await openPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 }, L, { menu: 'keep' });
  const { page } = ctx;

  // —— 主選單 ——
  check(`[${L}] 啟動顯示主選單`, await G(page, () => window.__TPT__.save.menuOpen()));
  const menuText = (await page.locator('.menu-card').innerText()).replace(/\s+/g, ' ');
  check(`[${L}] 主選單：繼續遊戲／開始新遊戲／匯入存檔／遊戲設定`, ['繼續遊戲', '開始新遊戲', '匯入存檔', '遊戲設定'].every((s) => menuText.includes(s)), menuText);
  check(`[${L}] 沒有存檔時「繼續遊戲」停用`, await page.locator('[data-action="menu-continue"]').isDisabled());
  check(`[${L}] 提示存檔不跨裝置同步、清除瀏覽器資料會遺失`, menuText.includes('不會跨裝置同步') && menuText.includes('清除瀏覽器資料'));
  await menuLayout(page, L);
  const f0 = await G(page, () => window.__TPT__.save.frames());
  await sleep(500);
  check(`[${L}] 主選單背景場景持續繪製`, (await G(page, () => window.__TPT__.save.frames())) > f0);
  await page.screenshot({ path: join(SHOTS, 'save-menu-desktop.png') });
  // 鍵盤快捷鍵不作用於背後的遊戲
  await page.keyboard.press('KeyR');
  check(`[${L}] 主選單開啟時遊戲快捷鍵無作用`, (await G(page, () => window.__TPT__.build.state().kind)) === 'none');

  // —— 遊戲設定 ——
  await page.click('[data-action="menu-settings"]');
  await page.click('[data-setting="quality:low"]');
  check(`[${L}] 設定：切換為低畫質`, (await G(page, () => window.__TPT__.quality().quality)) === 'low');
  await page.click('[data-setting="quality:high"]');
  await page.click('[data-setting="grid:off"]');
  check(`[${L}] 設定：隱藏格線`, (await G(page, () => window.__TPT__.game.world.grid.visible)) === false);
  await page.click('[data-setting="grid:on"]');
  await page.click('[data-action="menu-settings-back"]');
  check(`[${L}] 設定返回主選單`, await page.locator('[data-action="menu-new"]').isVisible());

  // —— 新遊戲 ——
  await page.click('[data-action="menu-new"]');
  await page.waitForFunction(() => !window.__TPT__.save.menuOpen());
  check(`[${L}] 沒有存檔時開始新遊戲不需確認`, (await dialogId(page)) === null);
  let st = await ops(page);
  check(`[${L}] 新遊戲：$50,000、Day 1、09:00 準備中、空地`, st.money === 50000 && st.day === 1 && st.minute === 540 && st.phase === 'preparing' && (await placements(page)).length === 0, JSON.stringify(st));
  let main = await readSlot(page);
  check(`[${L}] 新遊戲立即自動存檔`, main.status === 'ok' && main.file.park.money === 50000 && main.file.park.ops.day === 1 && main.file.park.placements.length === 0);

  // —— 建造與定價（自動存檔） ——
  const built = await buildPark(page);
  check(`[${L}] 建造道路、遊樂設施、商店、廁所、長椅與景觀`, built.ok);
  const ids = built.ids;
  check(`[${L}] 建造後標記為未保存`, (await saveStatus(page)).dirty === true);
  await waitSaved(page, L);
  main = await readSlot(page);
  const pl = await placements(page);
  check(`[${L}] 建造後自動存檔（延遲合併）：建築與資金一致`, main.status === 'ok' && main.file.park.placements.length === pl.length && main.file.park.money === (await ops(page)).money, `${main.file?.park.placements.length} vs ${pl.length}`);
  // 門票（營運面板）與設施票價（設施面板）以介面調整
  await page.click('.ops-btn');
  const ticketInput = page.getByRole('spinbutton', { name: /入園門票/ });
  await ticketInput.fill('12');
  await ticketInput.press('Enter');
  await page.click('.ops-card .ops-close');
  await G(page, (id) => window.__TPT__.game.build.inspect(id), ids.carousel);
  await sleep(200);
  const fare = page.getByRole('spinbutton', { name: /設施票價/ });
  await fare.fill('16');
  await fare.press('Enter');
  await G(page, (id) => window.__TPT__.game.build.inspect(id), ids.burger);
  await sleep(200);
  const sp = page.getByRole('spinbutton', { name: '商品售價（$0–100）' });
  await sp.fill('13');
  await sp.press('Enter');
  await G(page, () => window.__TPT__.game.build.cancel());
  await waitSaved(page, L);
  main = await readSlot(page);
  const rideSave = main.file.park.rides.find((r) => r.id === ids.carousel);
  const shopSave = main.file.park.services.find((r) => r.id === ids.burger);
  check(`[${L}] 價格變更後自動存檔（門票 $12、旋轉木馬 $16、漢堡 $13）`, main.file.park.ops.ticketPrice === 12 && rideSave?.price === 16 && shopSave?.price === 13);
  check(`[${L}] 存檔不含模型、材質或 DOM（純資料）`, !main.file.park.placements.some((p) => 'def' in p || 'obj' in p) && !JSON.stringify(main.file).includes('"uuid"'));

  // —— 存檔面板 ——
  await page.click('[data-action="open-save"]');
  let panel = (await page.locator('.save-card').innerText()).replace(/\s+/g, ' ');
  check(`[${L}] 存檔面板：最後存檔時間、立即存檔、匯出、返回主選單`, panel.includes('最後存檔') && panel.includes('立即存檔') && panel.includes('匯出存檔') && panel.includes('返回主選單'), panel);
  await layoutCheck(page, `${L}・存檔面板`);
  await page.screenshot({ path: join(SHOTS, 'save-panel-desktop.png') });
  const rev0 = main.file.revision;
  await page.click('[data-action="save-now"]');
  main = await readSlot(page);
  check(`[${L}] 手動存檔（修訂編號遞增）`, main.file.revision === rev0 + 1);
  // 匯出
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('[data-action="save-export"]')]);
  const exported = await readFile(await download.path(), 'utf8');
  check(`[${L}] 匯出檔名與內容（與最新存檔一致）`, /^tiny-park-tycoon-day1-\d{8}-\d{4}\.json$/.test(download.suggestedFilename()) && canon(JSON.parse(exported).park) === canon(main.file.park), download.suggestedFilename());
  await page.click('.save-close');

  // —— 連續 3 天 ——
  const days = [];
  const kinds = new Set();
  for (let d = 1; d <= 3; d++) {
    const before = await readSlot(page);
    check(`[${L}] Day ${d} 開始營業（介面）`, await startDayUi(page));
    const cp = await readSlot(page);
    check(`[${L}] Day ${d} 開園前完成檢查點存檔`, cp.file.revision > before.file.revision && cp.file.park.ops.phase === 'preparing' && cp.file.park.ops.day === d);
    if (d === 1) {
      await G(page, () => window.__TPT__.guests.simulate(60));
      const s = await saveStatus(page);
      check(`[${L}] 營業中：標記未保存`, s.unsaved === true && (await page.locator('[data-action="open-save"]').getAttribute('data-save')) === 'unsaved');
      await page.click('[data-action="open-save"]');
      panel = (await page.locator('.save-card').innerText()).replace(/\s+/g, ' ');
      check(`[${L}] 營業中提示進度不會保存、立即存檔停用`, panel.includes('營業中的進度不會保存') && (await page.locator('[data-action="save-now"]').isDisabled()), panel);
      await page.screenshot({ path: join(SHOTS, 'save-panel-open-desktop.png') });
      // 返回主選單需確認；取消後遊戲繼續
      await page.click('[data-action="save-to-menu"]');
      check(`[${L}] 營業中返回主選單需確認`, (await dialogId(page)) === 'confirm-to-menu');
      await page.screenshot({ path: join(SHOTS, 'save-confirm-menu-desktop.png') });
      await page.click('[data-action="dialog-cancel"]');
      check(`[${L}] 取消返回：遊戲繼續、主選單未開啟`, !(await G(page, () => window.__TPT__.save.menuOpen())) && (await ops(page)).phase === 'open');
      await page.click('.save-close');
      const mid = await readSlot(page);
      check(`[${L}] 營業中不寫入存檔`, mid.file.revision === cp.file.revision);
    }
    await playToSettlement(page);
    const after = await readSlot(page);
    const rep = (await G(page, () => window.__TPT__.ops.reports())).at(-1);
    check(`[${L}] Day ${d} 結算後自動存檔（已結算營業日 ${d}）`, after.file.park.ops.phase === 'settlement' && after.file.park.ops.settledDay === d && after.file.park.ops.reports.at(-1).day === d);
    const svc = Object.fromEntries(rep.services.map((s) => [s.defId, s.uses]));
    for (const s of rep.services) if (s.uses > 0) kinds.add(s.defId);
    days.push(rep);
    check(
      `[${L}] Day ${d}：遊客入園、搭乘、餐飲收入、成本、評價；報表對帳`,
      rep.admissions > 20 && rep.ridesCompleted > 20 && rep.foodRevenue > 0 && rep.rideCosts > 0 && rep.maintenance === 50 && rep.rating.score !== null && reconciled(rep),
      `入園 ${rep.admissions}、搭乘 ${rep.ridesCompleted}、餐飲 ${rep.foodRevenue}、評價 ${rep.rating.score?.toFixed(1)}、服務 ${JSON.stringify(svc)}`,
    );
    await nextDayUi(page);
    const nd = await readSlot(page);
    check(`[${L}] 進入 Day ${d + 1} 後自動存檔`, nd.file.park.ops.phase === 'preparing' && nd.file.park.ops.day === d + 1);
  }
  check(`[${L}] 3 天內遊客使用漢堡店、飲料店、廁所與長椅`, ['burger-shop', 'drink-shop', 'restroom', 'bench'].every((k) => kinds.has(k)), [...kinds].join(','));
  check(`[${L}] 連續 3 天資金延續（前一日期末＝下一日期初）`, days[1].startMoney === days[0].endMoney && days[2].startMoney === days[1].endMoney);
  for (const r of days)
    results.push(
      `ℹ Day ${r.day}：入園 ${r.admissions}、搭乘 ${r.ridesCompleted}、門票 ${money$(r.ticketRevenue)}、設施 ${money$(r.rideRevenue)}、餐飲 ${money$(r.foodRevenue)}、營運成本 ${money$(r.rideCosts + r.foodCost)}、維護 ${money$(r.maintenance)}、利潤 ${money$(r.operatingProfit)}、評價 ${r.rating.score?.toFixed(1)}（${r.rating.stars}★）、期末 ${money$(r.endMoney)}`,
    );

  // —— Day 4：營業中重新整理 → 回到開園前檢查點 ——
  check(`[${L}] Day 4 開始營業`, await startDayUi(page));
  const cp4 = await readSlot(page);
  await G(page, () => window.__TPT__.guests.simulate(90));
  const midMoney = (await ops(page)).money;
  check(`[${L}] Day 4 營業中資金已變動`, midMoney !== cp4.file.park.money);
  await page.reload();
  await page.waitForFunction(() => window.__TPT__?.ready === true);
  await sleep(800);
  check(`[${L}] 重新整理後顯示主選單`, await G(page, () => window.__TPT__.save.menuOpen()));
  const cont = (await page.locator('[data-action="menu-continue"]').innerText()).replace(/\s+/g, ' ');
  check(`[${L}] 「繼續遊戲」顯示營業日、階段、資金、存檔時間`, cont.includes('Day 4') && cont.includes('準備中') && cont.includes(money$(cp4.file.park.money)) && /\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}/.test(cont), cont);
  await sleep(2500); // 停留在主選單：不應產生任何收益
  const t0 = Date.now();
  await page.click('[data-action="menu-continue"]');
  await page.waitForFunction(() => !window.__TPT__.save.menuOpen());
  perfNotes.continueClick = Date.now() - t0;
  st = await ops(page);
  check(`[${L}] 讀檔回到 Day 4 開園前（準備中）、資金＝檢查點，沒有離線收益`, st.day === 4 && st.phase === 'preparing' && st.money === cp4.file.park.money && st.guests === 0, JSON.stringify({ day: st.day, phase: st.phase, money: st.money, cp: cp4.file.park.money }));
  check(`[${L}] 讀檔後建築、道路、價格完整`, JSON.stringify(await placements(page)) === JSON.stringify(pl) && st.ticket === 12 && (await G(page, (id) => window.__TPT__.rides.list().find((r) => r.id === id).price, ids.carousel)) === 16);
  const hist = await G(page, () => window.__TPT__.ops.reports());
  check(`[${L}] 讀檔後報表與評價延續（Day 1–3）`, hist.length === 3 && canon(hist) === canon(days));
  const rides4 = await G(page, () => window.__TPT__.rides.list());
  check(`[${L}] 讀檔後設施累計統計延續`, rides4.every((r) => r.runs > 0 && r.served > 0 && r.revenue > 0));
  const fin4 = await fin(page);
  check(`[${L}] 讀檔後財務：交易總數、維護費 3 次、對帳`, fin4.count === cp4.file.park.finance.nextId - 1 && fin4.counts.maintenance === 3 && 50000 + fin4.net === st.money);
  check(`[${L}] 模型已還原（設施模型數＝非道路建築數）`, (await G(page, () => window.__TPT__.save.sceneStats().facilities)) === pl.filter((p) => p.def !== 'stone-path').length);
  await page.screenshot({ path: join(SHOTS, 'save-continue-desktop.png') });

  // 讀檔後再營運一天
  check(`[${L}] 讀檔後 Day 4 開始營業`, await startDayUi(page));
  await playToSettlement(page);
  const r4 = (await G(page, () => window.__TPT__.ops.reports())).at(-1);
  const fin5 = await fin(page);
  check(`[${L}] 讀檔後 Day 4 正常結算：維護費只扣一次（共 4 次）、報表對帳`, r4.day === 4 && fin5.counts.maintenance === 4 && reconciled(r4) && r4.startMoney === days[2].endMoney && 50000 + fin5.net === (await ops(page)).money);
  results.push(`ℹ Day 4（讀檔後）：入園 ${r4.admissions}、搭乘 ${r4.ridesCompleted}、餐飲 ${money$(r4.foodRevenue)}、利潤 ${money$(r4.operatingProfit)}、評價 ${r4.rating.score?.toFixed(1)}、期末 ${money$(r4.endMoney)}`);

  // —— 關閉頁面 → 重新開啟（同一瀏覽器環境）→ 繼續 ——
  const endMoney = (await ops(page)).money;
  await page.close();
  const page2 = await ctx.context.newPage();
  page2.on('pageerror', (e) => ctx.errors.push(e.message));
  await page2.goto(page.url());
  await page2.waitForFunction(() => window.__TPT__?.ready === true);
  await sleep(800);
  await page2.click('[data-action="menu-continue"]');
  await page2.waitForFunction(() => !window.__TPT__.save.menuOpen());
  st = await ops(page2);
  const hist2 = await G(page2, () => window.__TPT__.ops.reports());
  check(`[${L}] 重新開啟頁面：Day 4 已結算、資金、報表與評價延續`, st.day === 4 && st.phase === 'settlement' && st.money === endMoney && hist2.length === 4 && hist2[3].rating.score === r4.rating.score);
  check(`[${L}] 已結算的一天不會重複結算`, (await G(page2, () => { window.__TPT__.ops.simulate(30); return window.__TPT__.ops.finance().counts.maintenance; })) === 4);
  check(`[${L}] 結算階段顯示「查看結算」`, await page2.locator('[data-action="show-report"]').isVisible());
  await nextDayUi(page2);
  check(`[${L}] 繼續到 Day 5 準備中`, (await ops(page2)).day === 5);

  // —— 重複讀檔：場景物件、設施紀錄與主迴圈不重複 ——
  const s0 = await G(page2, () => window.__TPT__.save.sceneStats());
  const rate = async () => {
    const a = await G(page2, () => window.__TPT__.save.frames());
    await sleep(1000);
    return (await G(page2, () => window.__TPT__.save.frames())) - a;
  };
  const fps0 = await rate();
  const loadTimes = [];
  for (let i = 0; i < 5; i++) {
    await page2.click('[data-action="open-save"]');
    await page2.click('[data-action="save-to-menu"]');
    if (await dialogId(page2)) await page2.click('[data-action="dialog-confirm"]');
    await page2.waitForFunction(() => window.__TPT__.save.menuOpen());
    await page2.click('[data-action="menu-continue"]');
    await page2.waitForFunction(() => !window.__TPT__.save.menuOpen());
    loadTimes.push((await saveStatus(page2)).perf.lastLoadMs);
  }
  const s1 = await G(page2, () => window.__TPT__.save.sceneStats());
  const fps1 = await rate();
  check(`[${L}] 重複讀檔 5 次：場景物件、模型、設施紀錄、DOM 不增加`, JSON.stringify({ ...s0, programs: 0, geometries: 0 }) === JSON.stringify({ ...s1, programs: 0, geometries: 0 }) && s1.geometries <= s0.geometries + 2, `${JSON.stringify(s0)} → ${JSON.stringify(s1)}`);
  check(`[${L}] 重複讀檔後只有一個主迴圈（影格速率未倍增）`, fps1 <= fps0 * 1.6 + 3, `${fps0} → ${fps1} frames/s`);
  const finalSave = await readSlot(page2);
  perfNotes.bytes = finalSave.bytes;
  perfNotes.write = (await G(page2, () => window.__TPT__.save.checkpoint())).ms;
  perfNotes.load = Math.max(...loadTimes);
  perfNotes.loadAvg = loadTimes.reduce((a, b) => a + b, 0) / loadTimes.length;
  perfNotes.placements = finalSave.file.park.placements.length;
  perfNotes.records = finalSave.file.park.finance.recent.length;
  perfNotes.txCount = finalSave.file.park.finance.nextId - 1;
  results.push(
    `ℹ 存檔效能（SwiftShader 模擬，非真機）：Day 5 存檔 ${(perfNotes.bytes / 1024).toFixed(1)} KB（${perfNotes.placements} 筆建築、${perfNotes.records} 筆最近交易／共 ${perfNotes.txCount} 筆）、寫入＋驗證 ${perfNotes.write.toFixed(1)} ms、讀檔（驗證＋還原場景）平均 ${perfNotes.loadAvg.toFixed(1)} ms／最長 ${perfNotes.load.toFixed(1)} ms`,
  );
  await writeFile(EXPORT_FILE, exported);
  ctx.page = page2;
  await finish(ctx);
}

// ═══════════════ B. 損毀、備份、匯入、存檔失敗 ═══════════════
if (only('recovery')) {
  const L = '備份與匯入';
  const ctx = await openPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 }, L);
  const { page } = ctx;
  await buildPark(page);
  await waitSaved(page, L);
  await G(page, () => window.__TPT__.game.saves.checkpoint('manual'));
  const good = await readSlot(page);
  const backup = await readSlot(page, 'backup');
  check(`[${L}] 主存檔與上一份備份皆有效`, good.status === 'ok' && backup.status === 'ok' && backup.file.revision === good.file.revision - 1);

  // 主存檔損毀 → 主選單提供備份還原
  await G(page, () => {
    const k = window.__TPT__.save.keys().main;
    localStorage.setItem(k, localStorage.getItem(k).slice(0, 300));
  });
  await page.reload();
  await page.waitForFunction(() => window.__TPT__?.ready === true);
  await sleep(600);
  const notice = await page.locator('.menu-notice').innerText();
  check(`[${L}] 主存檔損毀：繼續遊戲停用、顯示原因與備份還原`, (await page.locator('[data-action="menu-continue"]').isDisabled()) && notice.includes('存檔無法讀取') && (await page.locator('[data-action="menu-restore-backup"]').isVisible()), notice);
  await page.screenshot({ path: join(SHOTS, 'save-corrupt-desktop.png') });
  await page.click('[data-action="menu-restore-backup"]');
  check(`[${L}] 還原前確認`, (await dialogId(page)) === 'confirm-restore-backup');
  await page.click('[data-action="dialog-confirm"]');
  await page.waitForFunction(() => !window.__TPT__.save.menuOpen());
  const st = await ops(page);
  check(`[${L}] 由備份還原並載入遊戲`, st.money === backup.file.park.money && (await placements(page)).length === backup.file.park.placements.length && (await readSlot(page)).status === 'ok');

  // 匯入錯誤檔案：不影響目前存檔
  await page.click('[data-action="open-save"]');
  await page.click('[data-action="save-to-menu"]');
  if (await dialogId(page)) await page.click('[data-action="dialog-confirm"]');
  const before = await rawSlot(page);
  const base = JSON.parse(before);
  const variants = {
    'JSON 格式錯誤': '{"format": "tiny-park-tycoon-save", ',
    '不支援的版本': JSON.stringify({ ...base, version: 99 }),
    '座標超出土地': JSON.stringify({ ...base, park: { ...base.park, placements: base.park.placements.map((p, i) => (i === 0 ? { ...p, x: 77 } : p)) } }),
    '設施重疊': JSON.stringify({ ...base, park: { ...base.park, placements: base.park.placements.map((p, i, a) => (i === a.length - 1 ? { ...p, x: 16, z: 14 } : p)) } }),
    '資金被竄改': JSON.stringify({ ...base, park: { ...base.park, money: 9_999_999 } }),
    '不是存檔': JSON.stringify({ hello: 'world' }),
  };
  for (const [name, text] of Object.entries(variants)) {
    await page.setInputFiles('.menu-file', { name: 'bad.json', mimeType: 'application/json', buffer: Buffer.from(text) });
    await page.waitForFunction(() => !!window.__TPT__.save.dialog(), null, { timeout: 5000 }).catch(() => {});
    const msg = await page.locator('.dialog-card').innerText().catch(() => '');
    check(`[${L}] 拒絕匯入：${name}`, (await dialogId(page)) === 'import-error' && msg.includes('沒有任何變更'), msg.replace(/\s+/g, ' ').slice(0, 120));
    if (name === '設施重疊') await page.screenshot({ path: join(SHOTS, 'save-import-error-desktop.png') });
    await page.click('[data-action="dialog-confirm"]');
  }
  await page.setInputFiles('.menu-file', { name: 'huge.json', mimeType: 'application/json', buffer: Buffer.alloc(3 * 1024 * 1024, 32) });
  await page.waitForFunction(() => !!window.__TPT__.save.dialog(), null, { timeout: 5000 }).catch(() => {});
  check(`[${L}] 拒絕匯入：檔案過大`, (await dialogId(page)) === 'import-error' && (await page.locator('.dialog-card').innerText()).includes('過大'));
  await page.click('[data-action="dialog-confirm"]');
  check(`[${L}] 匯入失敗後存檔完全未變更`, (await rawSlot(page)) === before);

  // 匯入有效檔案（桌面情境匯出的 Day 1 存檔）：預覽 → 取消 → 再匯入 → 確認
  let exported = null;
  try {
    exported = await readFile(EXPORT_FILE);
  } catch {
    /* 桌面情境未執行時使用目前存檔 */
  }
  const importBuf = exported ?? Buffer.from(before);
  const imp = JSON.parse(importBuf.toString());
  await page.setInputFiles('.menu-file', { name: 'park.json', mimeType: 'application/json', buffer: importBuf });
  await page.waitForFunction(() => window.__TPT__.save.dialog() === 'confirm-import', null, { timeout: 5000 }).catch(() => {});
  const preview = (await page.locator('.dialog-card').innerText()).replace(/\s+/g, ' ');
  check(`[${L}] 匯入預覽：營業日、資金、版本、存檔時間`, preview.includes(`Day ${imp.park.ops.day}`) && preview.includes(money$(imp.park.money)) && preview.includes(`v${imp.gameVersion}`) && preview.includes('存檔時間'), preview);
  await page.screenshot({ path: join(SHOTS, 'save-import-preview-desktop.png') });
  await page.click('[data-action="dialog-cancel"]');
  check(`[${L}] 取消匯入：存檔未變更`, (await rawSlot(page)) === before);
  await page.setInputFiles('.menu-file', { name: 'park.json', mimeType: 'application/json', buffer: importBuf });
  await page.waitForFunction(() => window.__TPT__.save.dialog() === 'confirm-import');
  await page.click('[data-action="dialog-confirm"]');
  await page.waitForFunction(() => !window.__TPT__.save.menuOpen());
  const after = await readSlot(page);
  check(`[${L}] 匯入後載入遊戲、寫入主存檔、原存檔保留為備份`, (await ops(page)).money === imp.park.money && canon(after.file.park) === canon(imp.park) && (await rawSlot(page, 'backup')) === before);

  // 新遊戲：已有存檔需確認；取消保留存檔
  await page.click('[data-action="open-save"]');
  await page.click('[data-action="save-to-menu"]');
  if (await dialogId(page)) await page.click('[data-action="dialog-confirm"]');
  const keep = await rawSlot(page);
  await page.click('[data-action="menu-new"]');
  check(`[${L}] 已有存檔時開始新遊戲需確認`, (await dialogId(page)) === 'confirm-new-game');
  await page.screenshot({ path: join(SHOTS, 'save-confirm-new-desktop.png') });
  await page.click('[data-action="dialog-cancel"]');
  check(`[${L}] 取消新遊戲：存檔保留、仍在主選單`, (await rawSlot(page)) === keep && (await G(page, () => window.__TPT__.save.menuOpen())));
  await page.click('[data-action="menu-new"]');
  await page.click('[data-action="dialog-confirm"]');
  await page.waitForFunction(() => !window.__TPT__.save.menuOpen());
  const ng = await readSlot(page);
  check(`[${L}] 確認新遊戲：新存檔 $50,000 空地，原存檔成為備份`, ng.file.park.money === 50000 && ng.file.park.placements.length === 0 && (await rawSlot(page, 'backup')) === keep);

  // 存檔失敗（容量不足）：原存檔不受影響；開園前提示
  await buildPark(page);
  await waitSaved(page, L);
  const valid = await rawSlot(page);
  await G(page, () => {
    const orig = Storage.prototype.setItem;
    window.__origSetItem = orig;
    Storage.prototype.setItem = function (k, v) {
      if (String(k).includes(':save:')) throw new DOMException('quota', 'QuotaExceededError');
      return orig.call(this, k, v);
    };
  });
  await G(page, (id) => window.__TPT__.game.buildings.remove(id), (await placements(page)).at(-1).id);
  await sleep(1300);
  let s = await saveStatus(page);
  check(`[${L}] 容量不足：存檔失敗並顯示，原存檔不變`, s.error?.includes('空間不足') && (await rawSlot(page)) === valid && (await page.locator('[data-action="open-save"]').getAttribute('data-save')) === 'error', JSON.stringify(s.error));
  await page.click('[data-action="start-day"]');
  await page.waitForFunction(() => !!window.__TPT__.save.dialog(), null, { timeout: 5000 }).catch(() => {});
  check(`[${L}] 開園前存檔失敗：明確提示並可取消`, (await dialogId(page)) === 'open-without-save' && (await page.locator('.dialog-card').innerText()).includes('空間不足'));
  await page.screenshot({ path: join(SHOTS, 'save-open-failed-desktop.png') });
  await page.click('[data-action="dialog-cancel"]');
  check(`[${L}] 取消後維持準備中`, (await ops(page)).phase === 'preparing');
  await G(page, () => (Storage.prototype.setItem = window.__origSetItem));
  await page.click('[data-action="start-day"]');
  await page.waitForFunction(() => window.__TPT__.ops.state().phase === 'open');
  s = await saveStatus(page);
  check(`[${L}] 恢復後開園前存檔成功`, s.error === null && (await readSlot(page)).file.park.placements.length === (await placements(page)).length);
  await finish(ctx);
}

// ═══════════════ C. 多分頁衝突 ═══════════════
if (only('tabs')) {
  const L = '多分頁';
  const ctx = await openPage({ viewport: { width: 1100, height: 760 }, deviceScaleFactor: 1 }, L);
  const a = ctx.page;
  await buildPark(a);
  await waitSaved(a, L);
  const b = await ctx.context.newPage();
  b.on('pageerror', (e) => ctx.errors.push(e.message));
  await b.goto(a.url());
  await b.waitForFunction(() => window.__TPT__?.ready === true);
  await sleep(600);
  await b.click('[data-action="menu-continue"]');
  await b.waitForFunction(() => !window.__TPT__.save.menuOpen());
  // A 繼續存檔（較新）
  await G(a, () => window.__TPT__.ops.setTicket(25));
  await G(a, () => window.__TPT__.game.saves.checkpoint('manual'));
  const newer = await rawSlot(a);
  await sleep(500);
  const sb = await saveStatus(b);
  check(`[${L}] 舊分頁偵測到其他分頁的較新存檔`, sb.conflict === true && (await b.locator('[data-action="open-save"]').getAttribute('data-save')) === 'conflict', JSON.stringify(sb));
  // B 的變更不會自動覆寫
  await G(b, () => window.__TPT__.game.buildings.remove(window.__TPT__.build.placements().at(-1).id));
  await sleep(1300);
  check(`[${L}] 舊分頁不會自動覆寫較新的存檔`, (await rawSlot(b)) === newer);
  await b.click('[data-action="open-save"]');
  check(`[${L}] 存檔面板顯示衝突與處理方式`, (await b.locator('.save-conflict').isVisible()) && (await b.locator('[data-action="save-now"]').isEnabled()));
  await b.screenshot({ path: join(SHOTS, 'save-conflict-desktop.png') });
  await b.click('[data-action="save-now"]');
  check(`[${L}] 手動存檔也不會覆寫（需明確選擇覆寫）`, (await rawSlot(b)) === newer);
  await b.click('[data-action="save-load-latest"]');
  if ((await dialogId(b)) !== null) await b.click('[data-action="dialog-confirm"]');
  await b.waitForFunction(() => window.__TPT__.save.status().conflict === false);
  check(`[${L}] 載入最新存檔：門票 $25、建築一致`, (await ops(b)).ticket === 25 && (await placements(b)).length === (await placements(a)).length);
  // 現在 A 成為舊分頁：明確選擇覆寫
  await G(b, () => window.__TPT__.ops.setTicket(30));
  const wb = await G(b, () => window.__TPT__.save.checkpoint());
  check(`[${L}] 載入最新後此分頁可正常存檔`, wb?.ok === true, JSON.stringify(wb));
  await sleep(500);
  // 使用者切回原分頁（背景分頁可能延後收到 storage 事件，回到前景時再檢查）
  await a.bringToFront();
  await G(a, () => window.dispatchEvent(new Event('focus')));
  await sleep(200);
  const sa = await saveStatus(a);
  check(`[${L}] 原分頁也會偵測到衝突`, sa.conflict === true, JSON.stringify({ a: sa, b: await saveStatus(b), main: (await readSlot(a)).file?.saveId }));
  await a.click('[data-action="open-save"]');
  await a.click('[data-action="save-overwrite"]');
  check(`[${L}] 覆寫前確認`, (await dialogId(a)) === 'confirm-overwrite');
  await a.click('[data-action="dialog-confirm"]');
  const ow = await readSlot(a);
  check(`[${L}] 確認覆寫後寫入此分頁的進度`, ow.file.park.ops.ticketPrice === 25 && (await saveStatus(a)).conflict === false);
  await b.close();
  await finish(ctx);
}

// ═══════════════ D. 瀏覽器限制本機儲存 ═══════════════
if (only('restricted')) {
  const L = '儲存受限';
  const ctx = await openPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 }, L, { menu: 'keep' });
  const { page } = ctx;
  await page.context().addInitScript(() => {
    Object.defineProperty(window, 'localStorage', {
      get() {
        throw new DOMException('denied', 'SecurityError');
      },
    });
  });
  await page.reload();
  await page.waitForFunction(() => window.__TPT__?.ready === true);
  await sleep(600);
  const n = await page.locator('.menu-notice').innerText();
  check(`[${L}] 主選單提示無法存檔`, n.includes('限制本機儲存'), n);
  await page.click('[data-action="menu-new"]');
  await page.waitForFunction(() => !window.__TPT__.save.menuOpen());
  check(`[${L}] 仍可開始遊戲`, (await ops(page)).money === 50000);
  await buildPark(page);
  await page.click('[data-action="start-day"]');
  await page.waitForFunction(() => !!window.__TPT__.save.dialog(), null, { timeout: 5000 }).catch(() => {});
  check(`[${L}] 開園前提示無法存檔`, (await dialogId(page)) === 'open-without-save');
  await page.click('[data-action="dialog-confirm"]');
  check(`[${L}] 確認後仍可開始營業`, (await ops(page)).phase === 'open');
  await finish(ctx);
}

// ═══════════════ E. 手機直向／橫向 ═══════════════
for (const [L, device, shot] of [
  ['手機直向存檔', devices['iPhone 13'], 'portrait'],
  ['手機橫向存檔', devices['iPhone 13 landscape'], 'landscape'],
]) {
  if (!only('mobile')) break;
  const ctx = await openPage({ ...device }, L, { menu: 'keep' });
  const { page } = ctx;
  await menuLayout(page, `${L}・主選單`);
  await page.screenshot({ path: join(SHOTS, `save-menu-${shot}.png`) });
  // 觸控點擊主選單空白處不會選取地格
  const cdp = await page.context().newCDPSession(page);
  await touch(cdp, 'touchStart', [[6, device.viewport.height - 6]]);
  await touch(cdp, 'touchEnd', []);
  await sleep(300);
  check(`[${L}] 觸控主選單遮罩不穿透到場景`, (await G(page, () => window.__TPT__.selected())) === null);
  await page.tap('[data-action="menu-new"]');
  await page.waitForFunction(() => !window.__TPT__.save.menuOpen());
  await buildPark(page);
  await waitSaved(page, L);
  await page.tap('[data-action="open-save"]');
  await layoutCheck(page, `${L}・存檔面板`);
  const card = await G(page, () => {
    const r = document.querySelector('.save-card').getBoundingClientRect();
    const clipped = [...document.querySelectorAll('.save-card .menu-btn')].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.textContent);
    return { r: r.toJSON(), vw: innerWidth, vh: innerHeight, clipped };
  });
  check(`[${L}] 存檔面板在畫面內、按鈕未裁切`, card.r.left >= 0 && card.r.top >= 0 && card.r.right <= card.vw && card.r.bottom <= card.vh && card.clipped.length === 0, JSON.stringify(card));
  await page.screenshot({ path: join(SHOTS, `save-panel-${shot}.png`) });
  await page.tap('.save-close');
  await layoutCheck(page, `${L}・遊戲中`);
  await page.tap('[data-action="start-day"]');
  await page.waitForFunction(() => window.__TPT__.ops.state().phase === 'open');
  await G(page, () => window.__TPT__.guests.simulate(30));
  await page.tap('[data-action="open-save"]');
  await page.tap('[data-action="save-to-menu"]');
  check(`[${L}] 營業中返回主選單需確認`, (await dialogId(page)) === 'confirm-to-menu');
  await menuLayout(page, `${L}・確認對話框`);
  await page.screenshot({ path: join(SHOTS, `save-dialog-${shot}.png`) });
  await page.tap('[data-action="dialog-confirm"]');
  await page.waitForFunction(() => window.__TPT__.save.menuOpen());
  const cont = await page.locator('[data-action="menu-continue"]').innerText();
  check(`[${L}] 返回主選單：可繼續 Day 1 存檔`, cont.includes('Day 1') && cont.includes('準備中'));
  await page.tap('[data-action="menu-continue"]');
  await page.waitForFunction(() => !window.__TPT__.save.menuOpen());
  check(`[${L}] 繼續遊戲回到開園前`, (await ops(page)).phase === 'preparing' && (await ops(page)).guests === 0);
  await finish(ctx);
}

await done();
