/**
 * M08-C e2e：土地購買、園區擴建與動態地圖範圍（桌面滑鼠＋手機觸控模擬）。
 * 情境：初始園區 → 未擁有土地拒絕建造 → 土地模式 → 等級／相鄰／資金條件 → 確認購買（重複點擊只扣一次）
 * → 不規則邊界 → 跨地塊道路與設施 → 新區域遊客、清潔與維修 → 營業中不能購買 → 買滿 12 塊
 * → 存檔重新整理繼續 → 匯入舊存檔（v0.2.0、M08-B）→ 手機直向／橫向（點擊選取、拖曳／雙指不選取、排版）。
 * 執行：node tests/e2e-land.mjs [--skip-build]；E2E_ONLY=desktop,legacy,mobile 可只跑部分情境。
 * 手機為 Playwright 裝置模擬（SwiftShader 軟體渲染），不等同真機測試。
 */
import { devices } from 'playwright';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setupE2E, ROOT } from './e2e-lib.mjs';

const { SHOTS, check, results, sleep, openPage, T, layoutCheck, finish, touch, touchPath, done } = await setupE2E({
  build: !process.env.E2E_SKIP_BUILD && !process.argv.includes('--skip-build'),
  port: 4332,
  outDir: process.env.E2E_OUT ?? 'dist-e2e',
});
const only = (name) => !process.env.E2E_ONLY || process.env.E2E_ONLY.split(',').includes(name);

const G = (page, fn, arg) => T(page, fn, arg);
const money = (page) => G(page, () => window.__TPT__.rides.money());
const land = (page) => G(page, () => ({ summary: window.__TPT__.land.summary(), owned: window.__TPT__.land.owned(), purchases: window.__TPT__.land.purchases(), mode: window.__TPT__.land.mode(), view: window.__TPT__.land.view() }));
const panelText = (page) => page.locator('.land-card').innerText().then((s) => s.replace(/\s+/g, ' '));
const visible = (page, sel) => G(page, (sel) => {
  const e = document.querySelector(sel);
  return !!e && !e.hidden && getComputedStyle(e).display !== 'none' && getComputedStyle(e).visibility !== 'hidden' && e.getBoundingClientRect().width > 0;
}, sel);
const chunkPt = (page, id) => G(page, (id) => window.__TPT__.land.chunkScreen(id), id);
const facilityCount = (page) => G(page, () => [...window.__TPT__.game.buildings.all].length);

/** 以 API 建造測試園區（建造互動已由 e2e-build 驗證） */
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
      ['burger', 'burger-shop', 12, 19, 2],
      ['bin', 'trash-bin', 14, 19, 2],
      ['room', 'staff-room', 22, 20, 0],
    ]) {
      const res = g.buildings.place(def(id), x, z, r);
      ok.push(res.ok);
      ids[key] = res.placement?.id;
    }
    return { ok: ok.every(Boolean), ids };
  });
}

/** 透過介面購買：點選地塊 → 「購買此地塊」→ 確認 */
async function uiBuy(page, id, click = (sel) => page.click(sel)) {
  const p = await chunkPt(page, id);
  await page.mouse.click(p.x, p.y);
  await sleep(250);
  await click('.land-card [data-act="buy"]');
  await sleep(150);
  await click('.land-card [data-act="confirm"]');
  await sleep(250);
}

// ———————————————————— 桌面 ————————————————————
if (only('desktop')) {
  const L = 'land-desktop';
  const ctx = await openPage({ viewport: { width: 1440, height: 900 } }, L);
  const { page } = ctx;
  const built = await buildPark(page);
  check(`[${L}] 建造測試園區`, built.ok);
  await sleep(800);
  let s = await land(page);
  check(`[${L}] 初始：擁有 4 塊（32×32＝1,024 格）、最大 9,216 格（M11 96×96）、可購買 32 塊、外框 4 段`, s.owned.join() === '9,10,13,14' && s.summary.ownedArea === 1024 && s.summary.maxArea === 9216 && s.summary.purchasable === 32 && s.view.fenceSegments === 4, JSON.stringify(s.summary));
  check(`[${L}] 初始鏡頭範圍限制在擁有土地附近（±20）`, s.view.bounds.panMinX >= -21 && s.view.bounds.panMaxX <= 21, JSON.stringify(s.view.bounds));
  await page.screenshot({ path: join(SHOTS, 'land-01-initial.png') });

  // —— 未擁有土地：建造被拒絕（建造模式點擊不建造） ——
  const n0 = await facilityCount(page);
  const m0 = await money(page);
  const reject = await G(page, () => {
    const g = window.__TPT__.game;
    g.build.selectFacility('carousel');
    const d = g.build.state.def;
    g.build.cancel();
    const r = g.buildings.place(d, -4, 10, 0);
    return r.ok ? 'ok' : r.reason;
  });
  check(`[${L}] 未擁有土地拒絕建造（尚未擁有此土地）`, /尚未擁有/.test(reject) && (await facilityCount(page)) === n0 && (await money(page)) === m0, reject);
  await G(page, () => window.__TPT__.game.build.selectFacility('bench'));
  await sleep(200);
  const tp = await G(page, () => window.__TPT__.tileToScreen(-2, 12));
  await page.mouse.move(tp.x, tp.y);
  await sleep(200);
  await page.mouse.click(tp.x, tp.y);
  await sleep(300);
  const ctxReason = await page.locator('.context-bar').innerText().catch(() => '');
  check(`[${L}] 建造模式點擊未擁有地格：不建造、不扣款，提示需購買`, (await facilityCount(page)) === n0 && (await money(page)) === m0 && /尚未擁有|土地管理/.test(ctxReason), ctxReason.replace(/\s+/g, ' ').slice(0, 120));
  await page.keyboard.press('Escape');
  await sleep(200);

  // —— 進入土地模式 ——
  await page.click('[data-action="open-land"]');
  await sleep(1200);
  s = await land(page);
  check(`[${L}] 土地按鈕：進入土地模式、顯示覆蓋層與面板`, s.mode.on && s.mode.panel && s.view.overlay, JSON.stringify(s.mode));
  check(`[${L}] 土地模式隱藏建造選單`, !(await visible(page, '.build-dock')));
  check(`[${L}] 土地按鈕 aria-pressed=true`, (await page.getAttribute('[data-action="open-land"]', 'aria-pressed')) === 'true');
  check(`[${L}] 土地模式鏡頭顯示整張最大地圖`, s.view.bounds.panMinX <= -32 && s.view.bounds.panMaxX >= 32 && s.view.bounds.panMinZ <= -48, JSON.stringify(s.view.bounds));
  let t = await panelText(page);
  check(`[${L}] 面板：擁有／最大面積、已購買塊數、下一塊費用與等級`, t.includes('1,024') && t.includes('9,216') && t.includes('0 / 32') && t.includes('$8,000') && t.includes('Lv.2'), t.slice(0, 200));
  const labels = await page.locator('.land-labels .land-label').count();
  check(`[${L}] 地圖上顯示 36 個地塊標籤（費用與條件，M11 96×96）`, labels === 36, String(labels));
  await page.screenshot({ path: join(SHOTS, 'land-02-mode.png') });

  // —— 等級不足 ——
  let p = await chunkPt(page, 5);
  await page.mouse.click(p.x, p.y);
  await sleep(300);
  s = await land(page);
  t = await panelText(page);
  const buyDisabled = await page.locator('.land-card [data-act="buy"]').isDisabled();
  check(`[${L}] 點選 B2：顯示位置、面積、費用與「需要 Lv.2」，購買按鈕停用`, s.mode.selected === 5 && t.includes('B2') && t.includes('256') && t.includes('$8,000') && /需要園區 Lv\.2/.test(t) && buyDisabled, t.slice(0, 260));
  check(`[${L}] 點選地塊不建造、不扣款`, (await facilityCount(page)) === n0 && (await money(page)) === m0);
  await G(page, () => window.__TPT__.ops.setReputation(65, 2));
  await sleep(200);

  // —— 非相鄰 ——
  p = await chunkPt(page, 0);
  await page.mouse.click(p.x, p.y);
  await sleep(300);
  t = await panelText(page);
  check(`[${L}] 非相鄰地塊 A1：不能購買（共用一條邊）`, /相鄰/.test(t) && (await page.locator('.land-card [data-act="buy"]').count()) === 0 || (await page.locator('.land-card [data-act="buy"]').isDisabled()), t.slice(0, 200));

  // —— 資金不足 ——
  check(`[${L}] 測試資金設為 $5,000`, await G(page, () => window.__TPT__.land.setFunds(5000)));
  await sleep(300);
  await page.click('[data-action="open-land"]');
  await sleep(800);
  p = await chunkPt(page, 5);
  await page.mouse.click(p.x, p.y);
  await sleep(300);
  t = await panelText(page);
  check(`[${L}] 資金不足：顯示原因與購買後資金為負，按鈕停用`, /資金不足/.test(t) && /[-−]\$3,000/.test(t) && (await page.locator('.land-card [data-act="buy"]').isDisabled()), t.slice(0, 260));
  await G(page, () => window.__TPT__.land.setFunds(300000));
  await sleep(300);
  await page.click('[data-action="open-land"]');
  await sleep(800);

  // —— 第一次購買：確認畫面 → 連點確認只扣一次 ——
  p = await chunkPt(page, 5);
  await page.mouse.click(p.x, p.y);
  await sleep(300);
  await page.click('.land-card [data-act="buy"]');
  await sleep(200);
  t = await panelText(page);
  const mBuy = await money(page);
  check(`[${L}] 確認畫面：地塊、方向、面積、費用、購買後資金；尚未扣款`, (await G(page, () => window.__TPT__.land.mode().confirming)) && t.includes('確定以 $8,000 購買地塊 B2') && t.includes('256 格') && t.includes('$292,000') && mBuy === 300000, t.slice(0, 300));
  await page.screenshot({ path: join(SHOTS, 'land-03-confirm.png') });
  await page.locator('.land-card [data-act="confirm"]').dblclick();
  await sleep(300);
  const again = await G(page, () => window.__TPT__.land.buy(5, 0));
  s = await land(page);
  check(`[${L}] 連點確認＋過期確認：只扣款 $8,000 一次、購買 1 塊`, (await money(page)) === 292000 && s.purchases.length === 1 && s.summary.purchased === 1 && !again.ok, JSON.stringify([s.purchases, again]));
  check(`[${L}] 購買後立即更新：外框 6 段、擁有 1,280 格`, s.view.fenceSegments === 6 && s.summary.ownedArea === 1280, JSON.stringify(s.view));
  const today = await G(page, () => window.__TPT__.game.finance.todayTotals.land);
  check(`[${L}] 財務：今日土地購買支出 $8,000`, today === 8000, String(today));
  t = await panelText(page);
  check(`[${L}] 已擁有地塊顯示「已擁有」`, t.includes('已擁有'), t.slice(0, 120));

  // —— 介面購買 3 塊（第 2–4 塊 $8,000）→ 第 5 塊需要 Lv.3 ——
  for (const id of [12, 8, 4]) await uiBuy(page, id);
  s = await land(page);
  check(`[${L}] 介面購買 12、8、4：每塊 $8,000，共 4 塊`, s.summary.purchased === 4 && (await money(page)) === 300000 - 32000, JSON.stringify(s.purchases));
  p = await chunkPt(page, 0);
  await page.mouse.click(p.x, p.y);
  await sleep(300);
  t = await panelText(page);
  check(`[${L}] 第 5 塊：$12,000、需要 Lv.3`, t.includes('$12,000') && /需要園區 Lv\.3/.test(t), t.slice(0, 260));
  await page.screenshot({ path: join(SHOTS, 'land-04-irregular-mode.png') });
  // 離開土地模式（✕）→ 恢復建造選單
  await page.click('.land-card [data-act="close"]');
  await sleep(1000);
  s = await land(page);
  check(`[${L}] ✕ 離開土地模式：恢復建造選單、覆蓋層關閉、鏡頭範圍回到擁有土地`, !s.mode.on && !s.view.overlay && (await visible(page, '.build-dock')) && s.view.bounds.panMinX >= -37 && s.view.bounds.panMaxX <= 21, JSON.stringify(s.view.bounds));
  check(`[${L}] 不規則邊界（L 形）：外框 6 段（含凹角）`, s.view.fenceSegments === 6, String(s.view.fenceSegments));
  await page.screenshot({ path: join(SHOTS, 'land-04-irregular.png') });

  // —— 跨地塊道路與設施 ——
  const cross = await G(page, () => {
    const g = window.__TPT__.game;
    const def = (id) => {
      g.build.selectFacility(id);
      const d = g.build.state.def;
      g.build.cancel();
      return d;
    };
    const road = g.buildings.buildPath(def('stone-path'), { x: -8, z: 18 }, { x: 8, z: 18 });
    const c = g.buildings.place(def('carousel'), -2, 14, 0);
    const bin = g.buildings.place(def('trash-bin'), -6, 19, 2);
    const north = g.buildings.buildPath(def('stone-path'), { x: 8, z: 18 }, { x: 8, z: -6 });
    return { road: road.ok, built: road.built, c: c.ok ? c.placement.id : c.reason, bin: bin.ok, north: north.ok, northBuilt: north.built };
  });
  check(`[${L}] 跨地塊道路（x=0 邊界）與跨 4 塊的旋轉木馬`, cross.road && typeof cross.c === 'number' && cross.bin && cross.north, JSON.stringify(cross));
  await sleep(500);
  const rideNew = await G(page, (id) => window.__TPT__.rides.list().find((r) => r.id === id), cross.c);
  check(`[${L}] 新土地上的設施與入口連通`, rideNew?.connected === true, JSON.stringify(rideNew).slice(0, 200));

  // —— 營業中不能購買；新區域遊客、清潔、維修 ——
  await G(page, () => {
    window.__TPT__.staff.hire(undefined, 'janitor');
    window.__TPT__.staff.hire(undefined, 'mechanic');
  });
  // 結算與買滿測試需要 Lv.4（只在準備中注入）
  check(`[${L}] 聲望注入 Lv.4`, await G(page, () => window.__TPT__.ops.setReputation(90, 4)));
  check(`[${L}] 開始營業`, await G(page, () => window.__TPT__.ops.open()));
  await page.click('[data-action="open-land"]');
  await sleep(600);
  t = await panelText(page);
  const openBuy = await G(page, () => window.__TPT__.land.buy(0));
  check(`[${L}] 營業中：面板只能查看，購買被拒絕`, /營業中只能查看/.test(t) && !openBuy.ok && /準備中或結算/.test(openBuy.reason), JSON.stringify(openBuy));
  await page.keyboard.press('Escape');
  await sleep(300);
  check(`[${L}] Esc 離開土地模式`, !(await G(page, () => window.__TPT__.land.mode().on)));
  // 在新區域道路上放垃圾、讓新設施故障
  const litterId = await G(page, (id) => {
    const g = window.__TPT__.game;
    window.__TPT__.rides.setCondition(id, 10);
    return g.guests.cleaning.drop(g.park.map.index(-5, 18))?.id ?? null;
  }, cross.c);
  await G(page, () => window.__TPT__.ops.simulateUntil('settlement', 4000));
  await sleep(600);
  const rep = (await G(page, () => window.__TPT__.ops.reports())).at(-1);
  const newStats = rep.rides.find((r) => r.id === cross.c);
  const rideAfter = await G(page, (id) => window.__TPT__.rides.list().find((r) => r.id === id), cross.c);
  check(`[${L}] 新土地設施：故障後由技師修復並恢復營運（有遊客搭乘）`, rideAfter.repairs >= 1 && !rideAfter.broken && newStats && newStats.runs > 0, JSON.stringify({ newStats, repairs: rideAfter.repairs, broken: rideAfter.broken }));
  const litLeft = await G(page, (id) => [...window.__TPT__.game.guests.cleaning.litter].some((l) => l.id === id), litterId);
  check(`[${L}] 新區域道路垃圾已被清潔人員清除`, litterId !== null && !litLeft, String(litterId));
  check(`[${L}] 報表：當日土地購買支出 $32,000、累計 $32,000、期初＋淨變化＝期末`, rep.landSpend === 32000 && rep.landTotal === 32000 && Math.abs(rep.startMoney + rep.netChange - rep.endMoney) < 1e-6, JSON.stringify({ landSpend: rep.landSpend, landTotal: rep.landTotal, invest: rep.investment }));
  check(`[${L}] 報表：投資合計含土地，營業損益不含土地`, rep.investment >= rep.buildSpend + 32000 && Math.abs(rep.operatingProfit - (rep.operatingRevenue - rep.operatingCost)) < 1e-6);

  // —— 結算時購買 → 歸入下一日；已結算報表不變 ——
  const repBefore = JSON.stringify(rep);
  const settleBuy = await G(page, () => window.__TPT__.land.buy(0));
  check(`[${L}] 結算時可以購買（$12,000，Lv.3 以上）；已結算報表不變`, settleBuy.ok && settleBuy.cost === 12000 && JSON.stringify((await G(page, () => window.__TPT__.ops.reports())).at(-1)) === repBefore, JSON.stringify(settleBuy));
  await G(page, () => window.__TPT__.ops.nextDay());
  await sleep(300);

  // —— 買滿 12 塊（Lv.4）——
  const order = [1, 2, 6, 3, 7, 11, 15];
  const all = await G(page, (order) => order.map((id) => window.__TPT__.land.buy(id)), order);
  // 場景在下一個影格才依 revision 更新外框；等待更新完成再讀取（避免讀到上一個狀態）
  await page.waitForFunction(() => window.__TPT__.land.view().fenceSegments === 4, null, { timeout: 5000 }).catch(() => {});
  s = await land(page);
  check(`[${L}] 依級距購買：第 6–8 塊 $12,000、第 9–12 塊 $18,000`, all.map((r) => r.cost).join() === '12000,12000,12000,18000,18000,18000,18000', JSON.stringify(all));
  check(`[${L}] 原 64×64 全部擴建：4,096 格、外框 4 段、累計土地支出 $152,000；下一塊為外圍 $25,000（Lv.4）`, s.summary.ownedArea === 4096 && s.summary.purchased === 12 && s.view.fenceSegments === 4 && s.summary.spent === 152000 && s.summary.nextPrice === 25000, JSON.stringify(s.summary));
  const over = await G(page, () => [window.__TPT__.land.buy(0), window.__TPT__.land.buy(36), window.__TPT__.land.buy(16)]);
  check(`[${L}] 拒絕：已擁有、超出範圍、不相鄰／等級不足的外圍地塊`, !over[0].ok && !over[1].ok && !over[2].ok, JSON.stringify(over));
  await sleep(800);
  await page.screenshot({ path: join(SHOTS, 'land-05-full.png') });
  await page.click('[data-action="open-land"]');
  await sleep(1200);
  t = await panelText(page);
  check(`[${L}] 面板：原 64×64 已買滿，顯示外圍地塊費用 $25,000 與 12 / 32`, t.includes('12 / 32') && t.includes('$25,000'), t.slice(0, 200));
  await page.screenshot({ path: join(SHOTS, 'land-05-full-mode.png') });
  await layoutCheck(page, `${L} 土地模式`);
  await page.keyboard.press('Escape');
  await sleep(600);
  s = await land(page);
  check(`[${L}] 全部擴建：鏡頭範圍涵蓋最大地圖`, s.view.bounds.panMinX <= -32 && s.view.bounds.panMaxX >= 32, JSON.stringify(s.view.bounds));
  // 擴建後的最遠角落可以建造
  const corner = await G(page, () => {
    const g = window.__TPT__.game;
    g.build.selectFacility('bench');
    const d = g.build.state.def;
    g.build.cancel();
    return [g.buildings.place(d, -16, -32, 0).ok, g.buildings.place(d, 46, -32, 0).ok, g.buildings.place(d, 48, 0, 0).ok];
  });
  check(`[${L}] 最大地圖四角可建造，範圍外拒絕`, corner[0] && corner[1] && !corner[2], JSON.stringify(corner));

  // —— 存檔 → 重新整理 → 繼續 ——
  await sleep(1500);
  const cp = await G(page, () => window.__TPT__.save.checkpoint());
  check(`[${L}] 存檔檢查點成功`, cp?.ok === true, JSON.stringify(cp));
  await sleep(500);
  const saved = await G(page, () => window.__TPT__.save.read('main'));
  const sl = saved?.file?.park?.land;
  check(`[${L}] 自動存檔 v10（M11）：地圖版本、16 塊擁有、12 筆購買`, saved?.file?.version === 10 && sl?.mapVersion === 2 && sl.owned.length === 16 && sl.purchases.length === 12, JSON.stringify(sl).slice(0, 200));
  const before = { money: await money(page), n: await facilityCount(page), land: (await land(page)).purchases };
  await page.reload();
  await page.waitForFunction(() => window.__TPT__?.ready === true);
  await sleep(600);
  await page.click('[data-action="menu-continue"]');
  await page.waitForFunction(() => !window.__TPT__.save.menuOpen());
  await sleep(1000);
  s = await land(page);
  check(`[${L}] 重新整理後：土地、購買紀錄、建築與資金完整保留`, s.summary.ownedArea === 4096 && JSON.stringify(s.purchases) === JSON.stringify(before.land) && (await money(page)) === before.money && (await facilityCount(page)) === before.n && s.view.fenceSegments === 4);
  const rep2 = await G(page, () => window.__TPT__.ops.reputation());
  check(`[${L}] 重新整理後：聲望歷史最高等級保留`, rep2.maxLevel >= 3, JSON.stringify(rep2).slice(0, 120));
  await page.screenshot({ path: join(SHOTS, 'land-06-reload.png') });
  await finish(ctx);
}

// ———————————————————— 桌面 1280：工具列含「土地」不溢出 ————————————————————
if (only('desktop')) {
  const L = 'land-1280';
  const ctx = await openPage({ viewport: { width: 1280, height: 800 } }, L);
  const { page } = ctx;
  await layoutCheck(page, L);
  await page.click('[data-action="open-land"]');
  await sleep(1000);
  await layoutCheck(page, `${L} 土地模式`);
  await page.screenshot({ path: join(SHOTS, 'land-panel-1280.png') });
  await finish(ctx);
}

// ———————————————————— 舊存檔：v0.2.0（v3）與 M08-B（v5）真實存檔匯入 → 預設 32×32 ————————————————————
for (const [tag, fixture] of [
  ['v020', 'save-v0.2.0-day4.json'],
  ['m08b', 'save-m08b-day4.json'],
]) {
  if (!only('legacy')) break;
  const L = `land-legacy-${tag}`;
  const ctx = await openPage({ viewport: { width: 1280, height: 800 } }, L, { menu: 'keep' });
  const { page } = ctx;
  const buf = await readFile(join(ROOT, 'tests/fixtures', fixture));
  const old = JSON.parse(buf.toString());
  await page.setInputFiles('.menu-file', { name: `${tag}.json`, mimeType: 'application/json', buffer: buf });
  await page.waitForFunction(() => window.__TPT__.save.dialog() === 'confirm-import', null, { timeout: 5000 }).catch(() => {});
  await page.click('[data-action="dialog-confirm"]');
  await page.waitForFunction(() => !window.__TPT__.save.menuOpen());
  await sleep(600);
  const s = await land(page);
  check(`[${L}] 存檔 v${old.version} 遷移：原 32×32（4 塊）、無購買紀錄、資金與建築不變`, s.owned.join() === '9,10,13,14' && s.purchases.length === 0 && (await money(page)) === old.park.money && (await facilityCount(page)) === old.park.placements.length, JSON.stringify(s.summary));
  if (old.version >= 5) {
    const rides = await G(page, () => window.__TPT__.rides.list().map((r) => [r.id, r.upgrades, r.skin, r.skins]));
    const want = old.park.rides.map((r) => [r.id, r.upgrades, r.skin, r.skins]);
    check(`[${L}] M08-B 升級與外觀完整保留`, JSON.stringify(rides) === JSON.stringify(want), JSON.stringify(rides));
    const rep = await G(page, () => window.__TPT__.ops.reputation());
    check(`[${L}] 聲望與歷史最高等級保留`, Math.abs(rep.value - old.park.ops.reputation.value) < 1e-9 && rep.maxLevel === old.park.ops.reputation.maxLevel);
  }
  const saved = await G(page, () => window.__TPT__.save.read('main'));
  check(`[${L}] 匯入後主存檔為 v10（M11）`, saved.file.version === 10 && saved.file.park.land.owned.length === 4);
  await G(page, () => window.__TPT__.ops.setReputation(window.__TPT__.ops.reputation().value, 2));
  const b = await G(page, () => window.__TPT__.land.buy(5));
  check(`[${L}] 遷移後可購買土地`, b.ok && b.cost === 8000, JSON.stringify(b));
  await finish(ctx);
}

// ———————————————————— 手機（觸控模擬） ————————————————————
for (const [name, dev] of [
  ['portrait', devices['iPhone 13']],
  ['landscape', devices['iPhone 13 landscape']],
]) {
  if (!only('mobile') && !only(`mobile-${name}`)) continue;
  const L = `land-mobile-${name}`;
  const ctx = await openPage(dev, L);
  const { page } = ctx;
  const cdp = await page.context().newCDPSession(page);
  await G(page, () => window.__TPT__.ops.setReputation(65, 2));
  await G(page, () => window.__TPT__.land.setFunds(100000));
  await sleep(300);
  await page.tap('[data-action="open-land"]');
  await sleep(1200);
  check(`[${L}] 觸控開啟土地模式`, await G(page, () => window.__TPT__.land.mode().on));
  await layoutCheck(page, `${L} 土地模式`);
  // 點擊選取：選一個中心點在畫布上（未被面板遮擋）的可購買地塊
  const target = await G(page, () => {
    for (const id of [5, 6, 8, 12, 11, 15]) {
      const p = window.__TPT__.land.chunkScreen(id);
      if (document.elementFromPoint(p.x, p.y)?.classList.contains('game-canvas')) return { id, ...p };
    }
    return null;
  });
  check(`[${L}] 有可點選的相鄰地塊`, target !== null);
  await touch(cdp, 'touchStart', [[target.x, target.y]]);
  await touch(cdp, 'touchEnd', []);
  await sleep(500);
  check(`[${L}] 觸控點擊選取地塊`, (await G(page, () => window.__TPT__.land.mode().selected)) === target.id, JSON.stringify(target));
  // 取消選取後測試拖曳與雙指
  await page.tap('.land-card [data-act="deselect"]');
  await sleep(300);
  // 拖曳不選取
  let p = await chunkPt(page, target.id);
  await touch(cdp, 'touchStart', [[p.x, p.y]]);
  await touchPath(cdp, [[p.x, p.y]], [[p.x + 90, p.y + 60]]);
  await touch(cdp, 'touchEnd', []);
  await sleep(400);
  check(`[${L}] 單指拖曳平移鏡頭，不選取地塊`, (await G(page, () => window.__TPT__.land.mode().selected)) === null);
  // 雙指不選取
  p = await chunkPt(page, target.id);
  await touch(cdp, 'touchStart', [[p.x - 40, p.y], [p.x + 40, p.y]]);
  await touchPath(cdp, [[p.x - 40, p.y], [p.x + 40, p.y]], [[p.x - 70, p.y], [p.x + 70, p.y]]);
  await touch(cdp, 'touchEnd', []);
  await sleep(400);
  check(`[${L}] 雙指縮放不選取地塊`, (await G(page, () => window.__TPT__.land.mode().selected)) === null);
  // 鏡頭已移動：以 API 重新選取（觸控點擊選取已在上方驗證）
  await G(page, (id) => window.__TPT__.land.select(id), target.id);
  await sleep(400);
  await layoutCheck(page, `${L} 選取地塊`);
  await page.tap('.land-card [data-act="buy"]');
  await sleep(300);
  await layoutCheck(page, `${L} 購買確認`);
  await page.screenshot({ path: join(SHOTS, `land-panel-mobile-${name}.png`) });
  const m0 = await money(page);
  await page.tap('.land-card [data-act="confirm"]');
  await sleep(400);
  check(`[${L}] 觸控確認購買：扣款 $8,000 一次`, (await money(page)) === m0 - 8000 && (await land(page)).summary.purchased === 1);
  const n0 = await facilityCount(page);
  await page.tap('.land-card [data-act="close"]');
  await sleep(800);
  check(`[${L}] 離開土地模式：恢復建造選單、沒有誤建造`, !(await G(page, () => window.__TPT__.land.mode().on)) && (await visible(page, '.build-dock')) && (await facilityCount(page)) === n0);
  await layoutCheck(page, `${L} 一般模式`);
  await finish(ctx);
}

await done();
