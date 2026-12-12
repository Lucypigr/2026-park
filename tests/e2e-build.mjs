/**
 * Tiny Park Tycoon — M02 建造系統瀏覽器驗收測試（Playwright）。
 *
 * 桌面（滑鼠＋鍵盤）：選單選擇 → 游標預覽 → R 旋轉 → 點擊建造；所有設施可建造、扣款正確；
 *   無效位置（重疊、超出範圍、入口、入口通道、資金不足）紅色預覽且不扣款；拖曳鋪路；
 *   道路連通與警告；移動（失敗保留原位、成功免費）；拆除（確認、退還 50%、釋放土地）；
 *   Esc 取消；拖曳鏡頭／點 UI／一般點擊不會誤建造。
 * 手機（觸控模擬，直向＋橫向）：點地面只預覽、按「確認」才建造；單指拖曳只移動鏡頭；
 *   道路起點／終點點選後確認；拆除需明確確認；排版檢查與截圖。
 *
 * 用法：npm run test:e2e（會在 M01 測試之後執行）或 node tests/e2e-build.mjs [--skip-build]
 * 注意：此為瀏覽器模擬測試，不等同手機真機測試。
 */
import { devices } from 'playwright';
import { join } from 'node:path';
import { setupE2E } from './e2e-lib.mjs';

const { SHOTS, check, results, sleep, openPage, T, cam, tileScreen, onCanvas, layoutCheck, finish, touch, touchPath, done } = await setupE2E({
  build: !process.env.E2E_SKIP_BUILD && !process.argv.includes('--skip-build'),
  port: 4322,
});

// —— 建造相關查詢 ——
const money = (page) => T(page, () => window.__TPT__.game.state.money);
const tool = (page) => T(page, () => window.__TPT__.build.state());
const preview = (page) => T(page, () => window.__TPT__.build.preview());
const placements = (page) => T(page, () => window.__TPT__.build.placements());
const occupant = (page, x, z) => T(page, ([x, z]) => window.__TPT__.build.occupant(x, z), [x, z]);
const disconnected = (page) => T(page, () => window.__TPT__.build.disconnected());
const connectedId = (page, id) => T(page, (id) => window.__TPT__.build.connected(id), id);
const ctxText = (page) => page.locator('.context-bar').innerText().then((s) => s.replace(/\s+/g, ' '));
const countOf = async (page, def) => (await placements(page)).filter((p) => p.def === def).length;
const findAt = async (page, x, z) => {
  const id = await occupant(page, x, z);
  return id === null ? null : (await placements(page)).find((p) => p.id === id);
};

/** 鏡頭聚焦到地格並設定縮放（不經動畫） */
async function focus(page, x, z, zoom) {
  await T(page, ([x, z, zoom]) => {
    const g = window.__TPT__.game;
    g.rig.cancelAnimation();
    const s = g.rig.state;
    if (zoom) g.rig.transformAround({ x: 0, y: 0 }, zoom / s.zoom, 0);
    const c = g.park.map.tileCenter(x, z);
    g.rig.panBy(c.x - g.rig.state.targetX, c.z - g.rig.state.targetZ);
  }, [x, z, zoom ?? 0]);
  await sleep(150);
}

/** 取得地格螢幕座標，並確認該點位於畫布上（未被介面遮擋） */
async function visibleTile(page, x, z, label) {
  const p = await tileScreen(page, x, z);
  const ok = await onCanvas(page, p);
  if (!ok) check(`[${label}] 測試地格 (${x}, ${z}) 可見`, false, JSON.stringify(p));
  return p;
}

/** 從建造選單選擇項目（必要時開啟分類） */
async function pickItem(page, category, id, how = 'click') {
  const tray = page.locator(`.build-tray [data-facility="${id}"]`);
  if (!(await tray.isVisible())) await page.locator(`.build-dock [data-category="${category}"]`)[how]();
  await page.locator(`.build-tray [data-facility="${id}"]`)[how]();
  await sleep(80);
}

// 只執行部分情境：E2E_ONLY=desktop|mobile|showcase
const only = (name) => !process.env.E2E_ONLY || process.env.E2E_ONLY.split(',').includes(name);

// ═══════════════ 桌面 ═══════════════
if (only('desktop')) {
  const L = '桌面建造';
  const ctx = await openPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 }, L);
  const { page } = ctx;
  await focus(page, 15, 20, 1.7);

  /** 滑鼠移到地格並等待預覽更新 */
  async function hoverTile(x, z) {
    const p = await visibleTile(page, x, z, L);
    await page.mouse.move(p.x, p.y);
    const building = await T(page, () => window.__TPT__.game.build.isBuilding);
    if (building)
      await page
      .waitForFunction(
        ([x, z]) => {
          const t = window.__TPT__.game.build.state;
          const at = t.pointer ?? t.start;
          return at && at.x === x && at.z === z;
        },
        [x, z],
        { timeout: 3000 },
      )
      .catch(() => {});
    await sleep(40);
    return p;
  }
  async function clickTile(x, z) {
    const p = await hoverTile(x, z);
    await page.mouse.click(p.x, p.y);
    await sleep(120);
  }

  // —— 建造選單 ——
  const dockLabels = await page.locator('.build-dock .dock-btn').evaluateAll((bs) => bs.map((b) => b.getAttribute('aria-label')));
  check(`[${L}] 建造分類：道路／遊樂設施／餐飲／服務設施／景觀裝飾`, JSON.stringify(dockLabels) === JSON.stringify(['道路', '遊樂設施', '餐飲', '服務設施', '景觀裝飾']), JSON.stringify(dockLabels));
  await page.getByRole('button', { name: '遊樂設施' }).click();
  const trayText = (await page.locator('.build-tray').innerText()).replace(/\s+/g, ' ');
  check(`[${L}] 項目清單顯示名稱、價格與尺寸`, ['旋轉木馬', '$6,000', '4×4', '摩天輪', '$12,000', '5×3', '海盜船', '$9,000'].every((s) => trayText.includes(s)), trayText);
  await page.screenshot({ path: join(SHOTS, 'build-desktop-menu.png') });
  await page.getByRole('button', { name: '遊樂設施' }).click();
  check(`[${L}] 再按一次分類收合清單`, await page.locator('.build-tray').isHidden());

  let m0 = await money(page);
  check(`[${L}] 初始資金 $50,000`, m0 === 50000, String(m0));

  // —— 一般模式點擊不建造 ——
  await clickTile(10, 10);
  check(`[${L}] 未選擇項目時點擊地面不建造`, (await placements(page)).length === 0 && (await money(page)) === 50000);
  check(`[${L}] 一般點擊仍顯示地格資訊`, (await ctxText(page)).includes('(10, 10)'));

  // —— 拖曳鋪路（主幹道：入口 → 北） ——
  await pickItem(page, 'path', 'stone-path');
  check(`[${L}] 選擇石板道路進入鋪路模式`, (await tool(page)).kind === 'path');
  await hoverTile(15, 29);
  const camBeforeDrag = await cam(page);
  await page.mouse.down();
  for (let z = 28; z >= 18; z--) {
    const q = await tileScreen(page, 15, z);
    await page.mouse.move(q.x, q.y, { steps: 2 });
    await sleep(25);
  }
  const pvDrag = await preview(page);
  check(`[${L}] 拖曳中預覽道路格數與費用`, pvDrag?.kind === 'path' && pvDrag.newCount === 12 && pvDrag.cost === 600, JSON.stringify(pvDrag && { n: pvDrag.newCount, c: pvDrag.cost }));
  await page.screenshot({ path: join(SHOTS, 'build-desktop-path-drag.png') });
  const q18 = await tileScreen(page, 15, 18);
  await page.mouse.up();
  await sleep(150);
  const camAfterDrag = await cam(page);
  check(`[${L}] 拖曳連續鋪設 12 格道路，扣款 $600`, (await countOf(page, 'stone-path')) === 12 && (await money(page)) === 50000 - 600, `paths=${await countOf(page, 'stone-path')} money=${await money(page)}`);
  check(`[${L}] 鋪路模式左鍵拖曳不移動鏡頭`, camAfterDrag.targetX === camBeforeDrag.targetX && camAfterDrag.targetZ === camBeforeDrag.targetZ);
  check(`[${L}] 主幹道與入口連通`, (await T(page, () => window.__TPT__.build.roadConnected(15, 18))) === true);

  // 東西向道路（L 形以較長軸優先，跳過既有道路格）
  await hoverTile(6, 18);
  await page.mouse.down();
  for (const x of [8, 11, 14, 17, 20, 24]) {
    const q = await tileScreen(page, x, 18);
    await page.mouse.move(q.x, q.y, { steps: 3 });
    await sleep(25);
  }
  await page.mouse.up();
  await sleep(150);
  check(`[${L}] 橫向道路跳過既有道路格（新增 18 格，$900）`, (await countOf(page, 'stone-path')) === 30 && (await money(page)) === 50000 - 1500, `paths=${await countOf(page, 'stone-path')} money=${await money(page)}`);

  // 單擊單格鋪設
  await clickTile(6, 19);
  check(`[${L}] 滑鼠單擊鋪設單格道路 $50`, (await countOf(page, 'stone-path')) === 31 && (await money(page)) === 50000 - 1550);
  await clickTile(6, 19);
  check(`[${L}] 已有道路處不重複扣款`, (await countOf(page, 'stone-path')) === 31 && (await money(page)) === 50000 - 1550);
  await page.keyboard.press('Escape');
  check(`[${L}] Esc 結束鋪路`, (await tool(page)).kind === 'none');

  // —— 設施建造（游標預覽 → 點擊確認） ——
  let money1 = await money(page);
  await pickItem(page, 'ride', 'carousel');
  await hoverTile(17, 15);
  let pv = await preview(page);
  check(`[${L}] 旋轉木馬綠色預覽（可建造）`, pv?.ok === true && pv.x === 16 && pv.z === 14, JSON.stringify(pv));
  check(`[${L}] 預覽期間不扣款`, (await money(page)) === money1);
  check(`[${L}] 情境列顯示「可以建造」`, (await ctxText(page)).includes('可以建造'));
  await page.screenshot({ path: join(SHOTS, 'build-desktop-preview-ok.png') });
  await page.mouse.click((await tileScreen(page, 17, 15)).x, (await tileScreen(page, 17, 15)).y);
  await sleep(150);
  let car = await findAt(page, 16, 14);
  check(`[${L}] 點擊建造旋轉木馬，扣款 $6,000`, car?.def === 'carousel' && (await money(page)) === money1 - 6000, JSON.stringify(car));
  check(`[${L}] 建造後維持同一設施可繼續放置`, (await tool(page)).kind === 'place' && (await tool(page)).def === 'carousel');
  check(`[${L}] 旋轉木馬入口連接道路`, (await connectedId(page, car.id)) === true);
  check(`[${L}] 占地 4×4 全部被占用`, (await occupant(page, 19, 17)) === car.id && (await occupant(page, 20, 17)) === null);

  // 重疊
  money1 = await money(page);
  await hoverTile(18, 16);
  pv = await preview(page);
  check(`[${L}] 重疊：紅色預覽並顯示原因`, pv?.ok === false && pv.reason.includes('重疊') && (await ctxText(page)).includes('重疊'), pv?.reason);
  await page.screenshot({ path: join(SHOTS, 'build-desktop-preview-invalid.png') });
  await page.mouse.click((await tileScreen(page, 18, 16)).x, (await tileScreen(page, 18, 16)).y);
  await sleep(120);
  check(`[${L}] 重疊位置點擊不建造、不扣款`, (await countOf(page, 'carousel')) === 1 && (await money(page)) === money1);

  // 阻擋入口通道（M09-A：建造預覽多了體驗評分，情境列較高；先把鏡頭移到入口附近，避免測試地格被情境列遮住）
  await focus(page, 17, 24);
  await hoverTile(18, 27);
  pv = await preview(page);
  check(`[${L}] 阻擋入口通道：紅色預覽`, pv?.ok === false && pv.reason.includes('入口通道'), pv?.reason);

  // —— R 旋轉 ——
  await pickItem(page, 'ride', 'pirate-ship');
  await hoverTile(22, 12);
  pv = await preview(page);
  const r0 = pv.rot;
  await page.keyboard.press('KeyR');
  await sleep(60);
  pv = await preview(page);
  const ctxRot = await ctxText(page);
  check(`[${L}] R 鍵旋轉 90°，占地 5×3 → 3×5`, pv.rot === (r0 + 1) % 4 && ctxRot.includes('3×5'), `rot=${pv.rot} ${ctxRot}`);
  await page.locator('.context-bar [data-action="rotate"]').click();
  await page.keyboard.press('KeyR');
  await page.keyboard.press('KeyR');
  await sleep(60);
  pv = await preview(page);
  check(`[${L}] 旋轉按鈕與 R 鍵共轉一圈回到原方向`, pv.rot === r0 && (await ctxText(page)).includes('5×3'));

  // 海盜船、摩天輪
  money1 = await money(page);
  await clickTile(22, 16);
  const ship = await findAt(page, 20, 15);
  check(`[${L}] 建造海盜船 $9,000（5×3）`, ship?.def === 'pirate-ship' && (await money(page)) === money1 - 9000 && (await occupant(page, 24, 17)) === ship?.id, JSON.stringify(ship));
  await pickItem(page, 'ride', 'ferris-wheel');
  money1 = await money(page);
  await clickTile(10, 16);
  const wheel = await findAt(page, 8, 15);
  check(`[${L}] 建造摩天輪 $12,000（5×3）`, wheel?.def === 'ferris-wheel' && (await money(page)) === money1 - 12000, JSON.stringify(wheel));

  // —— 旋轉影響入口方向：漢堡店入口朝北接上道路 ——
  await pickItem(page, 'food', 'burger-shop');
  await page.keyboard.press('KeyR');
  await page.keyboard.press('KeyR');
  money1 = await money(page);
  await clickTile(12, 19);
  const burger = await findAt(page, 12, 19);
  check(`[${L}] 漢堡店旋轉 180° 後建造 $2,500`, burger?.def === 'burger-shop' && burger.rot === 2 && (await money(page)) === money1 - 2500, JSON.stringify(burger));
  check(`[${L}] 漢堡店入口朝北連接道路`, (await connectedId(page, burger.id)) === true);
  await pickItem(page, 'food', 'drink-shop');
  money1 = await money(page);
  await clickTile(17, 19);
  const drink = await findAt(page, 17, 19);
  check(`[${L}] 飲料店 $1,500（沿用上一個旋轉方向）`, drink?.def === 'drink-shop' && (await money(page)) === money1 - 1500 && (await connectedId(page, drink.id)) === true, JSON.stringify(drink));

  // —— 長椅、景觀樹 ——
  await pickItem(page, 'service', 'bench');
  money1 = await money(page);
  await clickTile(9, 19);
  const bench = await findAt(page, 9, 19);
  check(`[${L}] 休息長椅 $100（2×1，沿用入口朝北）`, bench?.def === 'bench' && (await money(page)) === money1 - 100 && (await connectedId(page, bench.id)) === true, JSON.stringify(bench));
  await pickItem(page, 'scenery', 'park-tree');
  money1 = await money(page);
  await clickTile(11, 23);
  await clickTile(12, 24);
  check(`[${L}] 連續放置兩棵景觀樹 $300`, (await countOf(page, 'park-tree')) === 2 && (await money(page)) === money1 - 300);

  // 景觀樹放在入口上
  await hoverTile(15, 30);
  pv = await preview(page);
  check(`[${L}] 入口地格：紅色預覽`, pv?.ok === false && pv.reason.includes('入口上'), pv?.reason);
  await hoverTile(16, 29);
  pv = await preview(page);
  check(`[${L}] 入口通道（僅道路）：紅色預覽`, pv?.ok === false && pv.reason.includes('入口通道'), pv?.reason);
  money1 = await money(page);
  await page.mouse.click((await tileScreen(page, 16, 29)).x, (await tileScreen(page, 16, 29)).y);
  await sleep(100);
  check(`[${L}] 入口通道點擊不建造、不扣款`, (await money(page)) === money1 && (await occupant(page, 16, 29)) === null);

  // 超出範圍（鏡頭移到地圖東北角）
  await focus(page, 28, 4, 1.7);
  await pickItem(page, 'ride', 'carousel');
  await hoverTile(31, 3);
  pv = await preview(page);
  check(`[${L}] 超出擁有土地：紅色預覽（尚未擁有此土地）`, pv?.ok === false && pv.reason.includes('尚未擁有'), pv?.reason);
  await page.mouse.click((await tileScreen(page, 31, 3)).x, (await tileScreen(page, 31, 3)).y);
  await sleep(100);
  check(`[${L}] 超出範圍點擊不建造`, (await countOf(page, 'carousel')) === 1 && (await money(page)) === money1);
  await focus(page, 15, 20, 1.7);

  // —— 未連接道路的設施：可建造但有警告 ——
  await pickItem(page, 'service', 'restroom');
  await page.keyboard.press('KeyR');
  await page.keyboard.press('KeyR');
  await sleep(50);
  check(`[${L}] 公共廁所回到入口朝南`, (await tool(page)).rot === 0, JSON.stringify(await tool(page)));
  await hoverTile(20, 22);
  check(`[${L}] 未連接道路時預覽提示（可先建造）`, (await ctxText(page)).includes('入口尚未連接道路'));
  money1 = await money(page);
  await page.mouse.click((await tileScreen(page, 20, 22)).x, (await tileScreen(page, 20, 22)).y);
  await sleep(150);
  const wc = await findAt(page, 20, 22);
  check(`[${L}] 公共廁所 $1,000，允許未連接道路`, wc?.def === 'restroom' && (await money(page)) === money1 - 1000, JSON.stringify(wc));
  check(`[${L}] 未連接設施列入警告`, JSON.stringify(await disconnected(page)) === JSON.stringify([wc.id]));
  await page.keyboard.press('Escape');
  await sleep(80);
  const warnText = await ctxText(page);
  check(`[${L}] 一般模式顯示「1 項設施未連接道路」`, warnText.includes('1 項設施未連接道路'), warnText);
  await page.screenshot({ path: join(SHOTS, 'build-desktop-disconnected.png') });

  // 鋪路連接 → 警告消失
  await pickItem(page, 'path', 'stone-path');
  await hoverTile(20, 24);
  await page.mouse.down();
  for (const x of [19, 18, 17, 16]) {
    const q = await tileScreen(page, x, 24);
    await page.mouse.move(q.x, q.y, { steps: 2 });
    await sleep(25);
  }
  await page.mouse.up();
  await sleep(150);
  check(`[${L}] 鋪路接上後公共廁所連通、警告消失`, (await connectedId(page, wc.id)) === true && (await disconnected(page)).length === 0);
  await page.keyboard.press('Escape');

  // —— 拆除道路 → 連通即時更新 ——
  money1 = await money(page);
  await clickTile(16, 24);
  let tl = await tool(page);
  check(`[${L}] 點擊道路顯示資訊`, tl.kind === 'inspect', JSON.stringify(tl));
  check(`[${L}] 道路資訊顯示退還 $25`, (await ctxText(page)).includes('+$25'));
  await page.getByRole('button', { name: '拆除', exact: true }).click();
  check(`[${L}] 拆除需再次確認（尚未退款）`, (await tool(page)).kind === 'inspect' && (await money(page)) === money1 && (await occupant(page, 16, 24)) !== null);
  await page.getByRole('button', { name: '確認拆除' }).click();
  await sleep(150);
  check(`[${L}] 拆除道路退還 $25 並釋放土地`, (await money(page)) === money1 + 25 && (await occupant(page, 16, 24)) === null);
  check(`[${L}] 拆除道路後公共廁所重新出現未連接警告`, JSON.stringify(await disconnected(page)) === JSON.stringify([wc.id]) && (await T(page, () => window.__TPT__.build.roadConnected(17, 24))) === false);

  // —— 移動 ——
  await clickTile(21, 23);
  tl = await tool(page);
  check(`[${L}] 點擊設施進入檢視`, tl.kind === 'inspect' && tl.id === wc.id, JSON.stringify(tl));
  await page.screenshot({ path: join(SHOTS, 'build-desktop-inspect.png') });
  money1 = await money(page);
  await page.getByRole('button', { name: '移動設施' }).click();
  check(`[${L}] 進入移動模式`, (await tool(page)).kind === 'move');
  await hoverTile(18, 16);
  pv = await preview(page);
  check(`[${L}] 移動到重疊位置：紅色預覽`, pv?.ok === false && pv.reason.includes('重疊'), pv?.reason);
  await page.mouse.click((await tileScreen(page, 18, 16)).x, (await tileScreen(page, 18, 16)).y);
  await sleep(100);
  let wcNow = (await placements(page)).find((p) => p.id === wc.id);
  check(`[${L}] 移動失敗保留原位置`, wcNow.x === 20 && wcNow.z === 22 && (await tool(page)).kind === 'move');
  await page.keyboard.press('Escape');
  await sleep(80);
  wcNow = (await placements(page)).find((p) => p.id === wc.id);
  check(`[${L}] 取消移動保留原位置`, wcNow.x === 20 && wcNow.z === 22 && (await tool(page)).kind === 'inspect' && (await T(page, () => window.__TPT__.build.notice())).includes('保留在原位置'));
  await page.getByRole('button', { name: '移動設施' }).click();
  await hoverTile(21, 19);
  await page.keyboard.press('KeyR');
  await page.keyboard.press('KeyR');
  await sleep(60);
  pv = await preview(page);
  check(`[${L}] 移動預覽可旋轉`, pv?.ok === true && pv.rot === 2, JSON.stringify(pv));
  await page.mouse.click((await tileScreen(page, 21, 19)).x, (await tileScreen(page, 21, 19)).y);
  await sleep(150);
  wcNow = (await placements(page)).find((p) => p.id === wc.id);
  check(`[${L}] 移動成功、免費、旋轉後連接道路`, wcNow.x === 21 && wcNow.z === 19 && wcNow.rot === 2 && (await money(page)) === money1 && (await connectedId(page, wc.id)) === true, JSON.stringify(wcNow));
  check(`[${L}] 原位置土地已釋放`, (await occupant(page, 20, 23)) === null && (await occupant(page, 22, 20)) === wc.id);
  await page.getByRole('button', { name: '關閉設施資訊' }).click();

  // —— 資金不足 ——
  const drained = await T(page, () => {
    const s = window.__TPT__.game.state;
    const amount = s.money - 1000;
    s.spend(amount);
    return amount;
  });
  await page.getByRole('button', { name: '遊樂設施' }).click();
  const unaffordable = await page.locator('.build-tray [data-facility="ferris-wheel"]').getAttribute('class');
  check(`[${L}] 資金不足的項目標示為無法負擔`, unaffordable.includes('unaffordable'), unaffordable);
  await page.locator('.build-tray [data-facility="ferris-wheel"]').click();
  await hoverTile(10, 12);
  pv = await preview(page);
  check(`[${L}] 資金不足：紅色預覽與原因`, pv?.ok === false && pv.reason.includes('資金不足'), pv?.reason);
  check(`[${L}] 資金不足時「確認」按鈕停用`, await page.locator('.context-bar [data-action="confirm"]').isDisabled());
  await page.screenshot({ path: join(SHOTS, 'build-desktop-no-funds.png') });
  await page.mouse.click((await tileScreen(page, 10, 12)).x, (await tileScreen(page, 10, 12)).y);
  await sleep(100);
  check(`[${L}] 資金不足點擊不建造、資金不變`, (await countOf(page, 'ferris-wheel')) === 1 && (await money(page)) === 1000);
  await T(page, (a) => window.__TPT__.game.state.credit(a), drained);

  // —— 誤觸防護 ——
  await pickItem(page, 'scenery', 'park-tree');
  const nBefore = (await placements(page)).length;
  money1 = await money(page);
  // 拖曳鏡頭
  const c0 = await cam(page);
  const s0 = await tileScreen(page, 4, 12);
  await page.mouse.move(s0.x, s0.y);
  await page.mouse.down();
  await page.mouse.move(s0.x + 140, s0.y + 60, { steps: 8 });
  await page.mouse.up();
  await sleep(120);
  const c1 = await cam(page);
  check(`[${L}] 建造模式中拖曳鏡頭只移動鏡頭、不建造`, Math.hypot(c1.targetX - c0.targetX, c1.targetZ - c0.targetZ) > 0.5 && (await placements(page)).length === nBefore && (await money(page)) === money1);
  await focus(page, 15, 20, 1.7);
  // 點擊 UI（格線按鈕位於畫布上方）
  await page.getByRole('button', { name: /格線/ }).click();
  await page.getByRole('button', { name: /格線/ }).click();
  await page.getByRole('button', { name: '景觀裝飾' }).click();
  await page.getByRole('button', { name: '景觀裝飾' }).click();
  await sleep(100);
  check(`[${L}] 建造模式中點擊介面不建造`, (await placements(page)).length === nBefore && (await money(page)) === money1);
  // Enter 確認 / Esc 取消（先移除按鈕焦點，避免 Enter 觸發按鈕）
  await T(page, () => document.activeElement?.blur());
  await hoverTile(4, 21);
  await page.keyboard.press('Enter');
  await sleep(100);
  check(`[${L}] Enter 鍵確認建造`, (await occupant(page, 4, 21)) !== null && (await money(page)) === money1 - 150);
  await hoverTile(4, 23);
  money1 = await money(page);
  await page.keyboard.press('Escape');
  await sleep(80);
  check(`[${L}] Esc 取消建造、不扣款`, (await tool(page)).kind === 'none' && (await money(page)) === money1 && (await occupant(page, 4, 23)) === null);
  check(`[${L}] 取消後預覽清除`, (await preview(page)) === null);

  // —— 總帳 ——
  const all = await placements(page);
  const paid = all.reduce((s, p) => s + p.paid, 0);
  check(`[${L}] 資金 + 已建造成本 + 已退款損失 = 初始資金`, (await money(page)) + paid - 25 === 50000 - 50, `money=${await money(page)} paid=${paid}`);
  const kinds = new Set(all.map((p) => p.def));
  check(`[${L}] 九種項目皆已成功建造`, ['stone-path', 'carousel', 'ferris-wheel', 'pirate-ship', 'burger-shop', 'drink-shop', 'restroom', 'bench', 'park-tree'].every((k) => kinds.has(k)), [...kinds].join(','));
  check(`[${L}] HUD 資金即時更新`, (await page.locator('.hud-top').innerText()).includes((await money(page)).toLocaleString('en-US')));

  await page.getByRole('button', { name: /重置視角/ }).click();
  await page.waitForFunction(() => !window.__TPT__.game.rig.animating, null, { timeout: 5000 }).catch(() => {});
  await sleep(300);
  await page.mouse.move(5, 400);
  await page.screenshot({ path: join(SHOTS, 'build-desktop-overview.png') });
  await focus(page, 15, 18, 2.4);
  await page.mouse.move(5, 400);
  await sleep(200);
  await page.screenshot({ path: join(SHOTS, 'build-desktop-closeup.png') });
  await layoutCheck(page, L);
  await page.getByRole('button', { name: /效能/ }).click();
  await sleep(1500);
  const perf = await T(page, () => window.__TPT__.perf());
  results.push(`ℹ 桌面建造後（${all.length} 個物件）：FPS ${perf.fps.toFixed(1)}，Draw Calls ${perf.drawCalls}，Triangles ${perf.triangles}`);
  await finish(ctx);
}

// ═══════════════ 手機（觸控模擬） ═══════════════
for (const [label, device, shot] of [
  ['手機直向建造', devices['iPhone 13'], 'build-mobile-portrait'],
  ['手機橫向建造', devices['iPhone 13 landscape'], 'build-mobile-landscape'],
]) {
  if (!only('mobile')) break;
  const L = label;
  const ctx = await openPage({ ...device }, L);
  const { page } = ctx;
  const cdp = await ctx.context.newCDPSession(page);
  const vp = page.viewportSize();
  await focus(page, 15, 22, vp.width < vp.height ? 1.5 : 1.6);

  async function tapTile(x, z) {
    const p = await visibleTile(page, x, z, L);
    await touch(cdp, 'touchStart', [[p.x, p.y]]);
    await sleep(40);
    await touch(cdp, 'touchEnd', []);
    await sleep(120);
  }

  // 開啟選單（排版檢查：清單開啟時）
  await page.locator('.build-dock [data-category="ride"]').tap();
  await sleep(100);
  check(`[${L}] 點分類開啟項目清單`, await page.locator('.build-tray').isVisible());
  await layoutCheck(page, `${L}+清單`);
  await page.screenshot({ path: join(SHOTS, `${shot}-menu.png`) });
  await page.locator('.build-tray [data-facility="carousel"]').tap();
  await sleep(100);
  check(`[${L}] 選擇項目後自動收合清單`, (await page.locator('.build-tray').isHidden()) && (await tool(page)).kind === 'place');

  // 點地面只預覽
  await tapTile(15, 20);
  let pv = await preview(page);
  check(`[${L}] 點擊地面顯示預覽，尚未建造`, pv?.ok === true && (await placements(page)).length === 0 && (await money(page)) === 50000, JSON.stringify(pv));
  const status = await ctxText(page);
  check(`[${L}] 提示按「確認」建造（觸控不提 R 鍵）`, status.includes('確認') && !status.includes('R 旋轉'), status);
  await tapTile(16, 20);
  pv = await preview(page);
  check(`[${L}] 再點其他地格只移動預覽`, pv?.x === 15 && pv?.z === 19 && (await placements(page)).length === 0, JSON.stringify(pv));

  // 單指拖曳：只移動鏡頭
  const c0 = await cam(page);
  const cx = vp.width / 2;
  const cy = vp.height * 0.4;
  await touch(cdp, 'touchStart', [[cx, cy]]);
  await touchPath(cdp, [[cx, cy]], [[cx - 60, cy + 40]]);
  await touch(cdp, 'touchEnd', []);
  await sleep(120);
  const c1 = await cam(page);
  const pvAfter = await preview(page);
  check(`[${L}] 單指拖曳只移動鏡頭、不建造、不改變預覽`, Math.hypot(c1.targetX - c0.targetX, c1.targetZ - c0.targetZ) > 0.3 && (await placements(page)).length === 0 && pvAfter?.x === 15 && pvAfter?.z === 19);
  await focus(page, 15, 22, vp.width < vp.height ? 1.5 : 1.6);

  // 旋轉按鈕
  await page.locator('.context-bar [data-action="rotate"]').tap();
  pv = await preview(page);
  check(`[${L}] 觸控旋轉按鈕`, pv?.rot === 1);
  await layoutCheck(page, `${L}+預覽`);
  await page.screenshot({ path: join(SHOTS, `${shot}-preview.png`) });

  // 確認建造
  await page.locator('.context-bar [data-action="confirm"]').tap();
  await sleep(150);
  const car = (await placements(page)).find((p) => p.def === 'carousel');
  check(`[${L}] 按「確認」建造，扣款 $6,000`, !!car && (await money(page)) === 44000, JSON.stringify(car));
  await page.locator('.context-bar [data-action="cancel"]').tap();
  check(`[${L}] 「取消」離開建造模式`, (await tool(page)).kind === 'none');

  // 道路：起點、終點、確認
  await focus(page, 15, 26, vp.width < vp.height ? 1.5 : 1.6);
  await page.locator('.build-dock [data-category="path"]').tap();
  await page.locator('.build-tray [data-facility="stone-path"]').tap();
  await tapTile(15, 29);
  await tapTile(15, 24);
  pv = await preview(page);
  check(`[${L}] 點選起點與終點預覽道路（6 格 $300）`, pv?.kind === 'path' && pv.newCount === 6 && pv.cost === 300 && (await countOf(page, 'stone-path')) === 0, JSON.stringify(pv && { n: pv.newCount, c: pv.cost }));
  await page.screenshot({ path: join(SHOTS, `${shot}-path.png`) });
  await page.locator('.context-bar [data-action="confirm"]').tap();
  await sleep(150);
  check(`[${L}] 確認鋪設道路並扣款`, (await countOf(page, 'stone-path')) === 6 && (await money(page)) === 44000 - 300);
  await tapTile(16, 24);
  await page.locator('.context-bar [data-action="confirm"]').tap();
  await sleep(120);
  check(`[${L}] 以上一段終點為起點繼續鋪設`, (await countOf(page, 'stone-path')) === 7 && (await occupant(page, 16, 24)) !== null);
  await page.locator('.context-bar [data-action="cancel"]').tap();

  // 拆除：點設施 → 拆除 → 確認
  const m1 = await money(page);
  const center = { x: car.x + 2, z: car.z + 2 };
  await tapTile(center.x, center.z);
  let tl = await tool(page);
  check(`[${L}] 點設施顯示設施資訊`, tl.kind === 'inspect' && tl.id === car.id, JSON.stringify(tl));
  await page.locator('.context-bar [data-action="demolish"]').tap();
  await sleep(80);
  check(`[${L}] 拆除需明確確認（尚未退款）`, (await money(page)) === m1 && (await page.locator('.context-bar [data-action="demolish-confirm"]').isVisible()));
  await layoutCheck(page, `${L}+拆除確認`);
  await page.screenshot({ path: join(SHOTS, `${shot}-demolish.png`) });
  await page.locator('.context-bar [data-action="demolish-cancel"]').tap();
  check(`[${L}] 取消拆除保留設施`, (await findAt(page, car.x, car.z))?.id === car.id && (await money(page)) === m1);
  await page.locator('.context-bar [data-action="demolish"]').tap();
  await page.locator('.context-bar [data-action="demolish-confirm"]').tap();
  await sleep(150);
  check(`[${L}] 確認拆除退還 $3,000 並釋放土地`, (await money(page)) === m1 + 3000 && (await occupant(page, car.x, car.z)) === null);

  if (label === '手機直向建造') {
    // 方向切換後介面仍可用
    await page.setViewportSize({ width: vp.height, height: vp.width });
    await T(page, () => window.dispatchEvent(new Event('orientationchange')));
    await sleep(400);
    await page.locator('.build-dock [data-category="food"]').tap();
    await layoutCheck(page, `${L}→橫向+清單`);
    await page.locator('.build-tray [data-facility="burger-shop"]').tap();
    await layoutCheck(page, `${L}→橫向+建造`);
    await page.locator('.context-bar [data-action="cancel"]').tap();
  }
  await finish(ctx);
}

// ═══════════════ 展示截圖（高解析度，以 API 直接建造範例園區） ═══════════════
if (only('showcase')) {
  const ctx = await openPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 }, '展示截圖');
  const { page } = ctx;
  const built = await T(page, () => {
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
    const put = [
      ['carousel', 16, 14, 0], ['ferris-wheel', 8, 15, 0], ['pirate-ship', 20, 15, 0],
      ['burger-shop', 12, 19, 2], ['drink-shop', 17, 19, 2], ['bench', 9, 19, 2], ['bench', 19, 19, 2],
      ['restroom', 20, 22, 0], ['restroom', 23, 25, 0],
      ['park-tree', 11, 23, 0], ['park-tree', 12, 25, 0], ['park-tree', 13, 22, 0], ['park-tree', 17, 22, 0], ['park-tree', 18, 26, 0], ['park-tree', 6, 14, 0], ['park-tree', 25, 13, 0],
    ];
    for (const [id, x, z, r] of put) ok.push(g.buildings.place(def(id), x, z, r).ok);
    return ok;
  });
  check('[展示截圖] 範例園區全部建造成功', built.every(Boolean), JSON.stringify(built));
  await page.mouse.move(5, 400);
  await sleep(600);
  await page.screenshot({ path: join(SHOTS, 'build-showcase-overview.png') });
  await focus(page, 15, 19, 2.2);
  await sleep(400);
  await page.screenshot({ path: join(SHOTS, 'build-showcase-closeup.png') });
  // 選取未連接道路的設施（第二間廁所），顯示警告與入口箭頭
  await T(page, () => {
    const g = window.__TPT__.game;
    const id = g.buildings.occupantAt(23, 25).id;
    g.build.inspect(id);
  });
  await focus(page, 21, 23, 2.6);
  await sleep(400);
  await page.screenshot({ path: join(SHOTS, 'build-showcase-disconnected.png') });
  await finish(ctx);
}

await done();
