/**
 * Tiny Park Tycoon — M06-A 遊客需求、商店與園區評價瀏覽器驗收測試（Playwright）。
 *
 * 桌面：建造含漢堡店、飲料店、公共廁所、長椅與景觀樹的園區；商店面板（售價調整、成本、排隊、今日銷售／收入／淨額、
 *   開放／停止營運，按鈕不因刷新被替換）；廁所與長椅使用人數／容量；遊客資訊（金錢、四項需求、滿意度、行為與目標、
 *   近期想法）；長椅就座；營運面板（餐飲收支、園區評價、平均滿意度）；財務紀錄篩選餐飲；結算報表（餐飲、滿意度、
 *   主要不滿、商店表現）與對帳。
 * 手機（觸控模擬，直向＋橫向）：商店面板、售價調整、遊客資訊、營運面板、結算報表、排版。
 *
 * 用法：node tests/e2e-services.mjs [--skip-build]
 * 注意：此為瀏覽器模擬測試（SwiftShader 軟體渲染），不等同手機真機測試。
 */
import { devices } from 'playwright';
import { join } from 'node:path';
import { setupE2E } from './e2e-lib.mjs';

const { SHOTS, check, results, sleep, openPage, T, layoutCheck, finish, done } = await setupE2E({
  build: !process.env.E2E_SKIP_BUILD && !process.argv.includes('--skip-build'),
  port: 4326,
});
const only = (name) => !process.env.E2E_ONLY || process.env.E2E_ONLY.split(',').includes(name);

const G = (page, fn, arg) => T(page, fn, arg);
const ops = (page) => G(page, () => window.__TPT__.ops.state());
const fin = (page) => G(page, () => window.__TPT__.ops.finance());
const services = (page) => G(page, () => window.__TPT__.services.list());
const ctxText = (page) => page.locator('.context-bar').innerText().then((s) => s.replace(/\s+/g, ' '));
const panelText = (page) => page.locator('.ops-card').innerText().then((s) => s.replace(/\s+/g, ' '));
const money$ = (n) => `${n < 0 ? '−' : ''}$${Math.abs(n).toLocaleString('en-US')}`;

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
      ['tree2', 'park-tree', 14, 21, 0],
      ['tree3', 'park-tree', 12, 23, 0],
    ]) {
      const res = g.buildings.place(def(id), x, z, r);
      ok.push(res.ok);
      ids[key] = res.placement?.id;
    }
    return { ok: ok.every(Boolean), ids };
  });
}

/**
 * 營業並推進模擬：新入園遊客依編號指定一項偏低的需求（測試注入，讓各設施在短時間內都有顧客）。
 * 其餘行為（選擇設施、排隊、付款）完全由模擬決定。
 */
async function playWithNeeds(page, seconds) {
  return G(page, (seconds) => {
    const t = window.__TPT__;
    const done = (window.__needsSet ??= new Set());
    const keys = ['hunger', 'hydration', 'bladder', 'energy'];
    for (let s = 0; s < seconds; s += 2) {
      for (const g of t.guests.list()) {
        if (done.has(g.id)) continue;
        done.add(g.id);
        t.guests.setNeeds(g.id, { [keys[g.id % 4]]: 15 });
      }
      t.guests.simulate(2);
    }
    return t.guests.count();
  }, seconds);
}

/** 情境列內部：數據格項目互不重疊、不超出情境列、不與按鈕重疊（HUD 排版檢查只比較面板之間） */
async function contextInner(page, label) {
  const bad = await G(page, () => {
    const box = (e) => e.getBoundingClientRect();
    const hit = (a, b) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
    const bar = box(document.querySelector('.context-bar'));
    const items = [...document.querySelectorAll('.ctx-detail .d-item, .ctx-head > *:not([hidden]), .ctx-thoughts li')].filter((e) => e.offsetParent);
    const parts = [...document.querySelectorAll('.ctx-detail .d-k, .ctx-detail .d-v, .ctx-btn')].filter((e) => e.offsetParent);
    const out = [];
    for (const e of [...items, ...parts]) {
      const r = box(e);
      if (r.left < bar.left - 0.5 || r.right > bar.right + 0.5 || r.top < bar.top - 0.5 || r.bottom > bar.bottom + 0.5) out.push(`outside:${e.className}:${e.textContent}`);
    }
    const acts = document.querySelector('.ctx-actions');
    const ar = acts && acts.offsetParent ? box(acts) : null;
    for (let i = 0; i < parts.length; i++) {
      const a = parts[i];
      if (ar && !a.classList.contains('ctx-btn') && hit(box(a), ar)) out.push(`over-actions:${a.textContent}`);
      for (let j = i + 1; j < parts.length; j++) if (hit(box(a), box(parts[j]))) out.push(`${a.textContent}×${parts[j].textContent}`);
    }
    return out;
  });
  check(`[${label}] 情境列內文字互不重疊、未超出`, bad.length === 0, bad.slice(0, 6).join(' | '));
}

/** 報表對帳（含餐飲） */
function reconciled(r) {
  return (
    r.operatingRevenue === r.ticketRevenue + r.rideRevenue + r.foodRevenue &&
    r.operatingCost === r.rideCosts + r.maintenance + r.foodCost &&
    r.operatingProfit === r.operatingRevenue - r.operatingCost &&
    r.foodNet === r.foodRevenue - r.foodCost &&
    r.netChange === r.operatingProfit - r.buildSpend + r.refunds &&
    r.endMoney === r.startMoney + r.netChange &&
    r.services.reduce((s, x) => s + x.revenue, 0) === r.foodRevenue &&
    r.services.reduce((s, x) => s + x.cost, 0) === r.foodCost
  );
}

// ═══════════════ 桌面 ═══════════════
if (only('desktop')) {
  const L = '桌面服務';
  const ctx = await openPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 }, L);
  const { page } = ctx;
  const built = await buildPark(page);
  check(`[${L}] 建造含商店、廁所、長椅與景觀樹的測試園區`, built.ok);
  const m0 = (await ops(page)).money;

  // —— 商店面板（準備中） ——
  await G(page, (id) => window.__TPT__.game.build.inspect(id), built.ids.burger);
  await sleep(300);
  let txt = await ctxText(page);
  check(`[${L}] 漢堡店面板：售價、成本、排隊、今日銷售、收入、商品成本、淨額、道路`, ['漢堡店', '售價', '成本', '$4／份', '排隊', '0／6', '今日', '售出 0 份', '收入', '商品成本', '淨額', '已連接', '飽食度 +60・3 秒'].every((s) => txt.includes(s)), txt);
  check(`[${L}] 售價輸入框顯示預設 $12`, (await page.getByRole('spinbutton', { name: '商品售價（$0–100）' }).inputValue()) === '12');
  await page.getByRole('button', { name: '商品售價提高 $1' }).click();
  let burger = (await services(page)).find((s) => s.id === built.ids.burger);
  check(`[${L}] ＋ 調整售價 $12 → $13`, burger.price === 13, String(burger.price));
  const input = page.getByRole('spinbutton', { name: '商品售價（$0–100）' });
  await input.fill('150');
  await input.press('Enter');
  burger = (await services(page)).find((s) => s.id === built.ids.burger);
  check(`[${L}] 輸入 150 限制為 $100`, burger.price === 100 && (await input.inputValue()) === '100', String(burger.price));
  await input.fill('12');
  await input.press('Enter');
  burger = (await services(page)).find((s) => s.id === built.ids.burger);
  check(`[${L}] 恢復 $12`, burger.price === 12);
  check(`[${L}] 遊樂設施票價控制不顯示於商店面板`, !(await page.getByRole('group', { name: '設施票價設定' }).isVisible()));
  await contextInner(page, `${L}+商店面板`);
  await page.screenshot({ path: join(SHOTS, 'services-desktop-shop-prep.png') });
  await page.getByRole('button', { name: '關閉設施資訊' }).click();

  // —— 營業 ——
  await page.getByRole('button', { name: '開始營業' }).click();
  check(`[${L}] 開始營業`, (await ops(page)).phase === 'open');
  await G(page, () => window.__TPT__.ops.setSpeed(0));
  await playWithNeeds(page, 150);
  const svc = await services(page);
  const by = (k) => svc.find((s) => s.id === built.ids[k]);
  check(`[${L}] 漢堡店與飲料店有銷售`, by('burger').uses > 0 && by('drink').uses > 0, svc.map((s) => `${s.def}:${s.uses}`).join(' '));
  check(`[${L}] 廁所與長椅有人使用`, by('restroom').uses > 0 && by('bench').uses + by('bench2').uses > 0, svc.map((s) => `${s.def}:${s.uses}`).join(' '));
  const f1 = await fin(page);
  check(`[${L}] 餐飲收入紀錄＝各店收入；商品成本＝各店成本`, f1.totals['food-sale'] === by('burger').revenue + by('drink').revenue && f1.totals['food-cost'] === by('burger').cost + by('drink').cost && f1.counts['food-sale'] === by('burger').uses + by('drink').uses, JSON.stringify(f1.totals));
  const st1 = await ops(page);
  const t = f1.totals;
  check(`[${L}] 資金變化＝門票＋票價＋餐飲−營運成本−商品成本−建造`, st1.money - m0 === t.ticket + t['ride-fare'] + t['food-sale'] - t['ride-cost'] - t['food-cost'] - t.maintenance - (t.build - (50000 - m0)) + t.refund, `${m0} → ${st1.money}`);
  check(`[${L}] 遊客金錢與需求在有效範圍`, (await G(page, () => window.__TPT__.guests.list().every((g) => g.money >= 0 && Object.values(g.needs).every((v) => v >= 0 && v <= 100) && g.satisfaction >= 0 && g.satisfaction <= 100))));

  // —— 商店面板（營業中）：即時資料，按鈕不被替換 ——
  // 推進到漢堡店有人排隊或使用
  await G(page, (id) => {
    const t = window.__TPT__;
    for (let i = 0; i < 60; i++) {
      const s = t.services.list().find((x) => x.id === id);
      if (s.queue + s.users > 0) break;
      for (const g of t.guests.list()) if (!g.svcId) t.guests.setNeeds(g.id, { hunger: Math.min(g.needs.hunger, 15) });
      t.guests.simulate(1);
    }
  }, built.ids.burger);
  await G(page, (id) => window.__TPT__.game.build.inspect(id), built.ids.burger);
  await sleep(400);
  burger = (await services(page)).find((s) => s.id === built.ids.burger);
  txt = await ctxText(page);
  const today = await G(page, (id) => window.__TPT__.services.today(id), built.ids.burger);
  check(`[${L}] 營業中商店面板與資料一致（服務、排隊、今日銷售與收入）`, txt.includes(`${burger.users}／1`) && txt.includes(`${burger.queue}／6`) && txt.includes(`售出 ${today.uses} 份`) && txt.includes(money$(today.revenue)), txt);
  await contextInner(page, `${L}+營業中商店面板`);
  await page.screenshot({ path: join(SHOTS, 'services-desktop-shop.png') });
  const stopBtn = await page.$('.ctx-btn[data-action="service-close"]');
  await G(page, () => window.__TPT__.ops.setSpeed(1));
  await sleep(1200);
  check(`[${L}] 營業中定期刷新不替換按鈕（避免點擊遺失）`, await stopBtn.evaluate((b) => b.isConnected));
  await G(page, () => window.__TPT__.ops.setSpeed(0));
  const sales0 = (await fin(page)).counts['food-sale'];
  await page.getByRole('button', { name: '停止營運此設施' }).click();
  await sleep(300);
  burger = (await services(page)).find((s) => s.id === built.ids.burger);
  check(`[${L}] 停止營運：排隊與服務取消、不收費`, !burger.open && burger.queue === 0 && burger.users === 0 && (await fin(page)).counts['food-sale'] === sales0);
  txt = await ctxText(page);
  check(`[${L}] 面板顯示停止營運與「開放營運」`, txt.includes('停止營運') && (await page.getByRole('button', { name: '開放營運此設施' }).isVisible()), txt);
  await page.getByRole('button', { name: '開放營運此設施' }).click();
  check(`[${L}] 重新開放`, (await services(page)).find((s) => s.id === built.ids.burger).open);

  // —— 廁所與長椅 ——
  await G(page, (id) => window.__TPT__.game.build.inspect(id), built.ids.restroom);
  await sleep(300);
  txt = await ctxText(page);
  const rest = (await services(page)).find((s) => s.id === built.ids.restroom);
  check(`[${L}] 廁所面板：使用人數／容量 2、排隊、免費、如廁舒適度 +80`, txt.includes(`使用 ${rest.users}／2`) && txt.includes('免費') && txt.includes('如廁舒適度 +80') && !(await page.getByRole('group', { name: '商品售價設定' }).isVisible()), txt);
  await G(page, (id) => window.__TPT__.game.build.inspect(id), built.ids.bench);
  await sleep(300);
  txt = await ctxText(page);
  check(`[${L}] 長椅面板：休息人數／容量 2、免費、體力 +40`, /休息 \d／2/.test(txt) && txt.includes('免費') && txt.includes('體力 +40') && !txt.includes('排隊'), txt);
  await page.getByRole('button', { name: '關閉設施資訊' }).click();

  // —— 長椅就座 ——
  const seated = await G(page, () => {
    const t = window.__TPT__;
    for (let i = 0; i < 90; i++) {
      const g = t.guests.list().find((x) => x.svcPhase === 'using' && t.services.list().find((s) => s.id === x.svcId)?.kind === 'bench');
      if (g) return { id: g.id, x: g.x, z: g.z };
      for (const g of t.guests.list()) if (!g.svcId && g.id % 2 === 0) t.guests.setNeeds(g.id, { energy: Math.min(g.needs.energy, 15) });
      t.guests.simulate(0.5);
    }
    return null;
  });
  check(`[${L}] 遊客坐在長椅上休息`, seated !== null);
  if (seated) {
    await G(page, (s) => {
      const g = window.__TPT__.game;
      g.rig.cancelAnimation();
      g.rig.transformAround({ x: 0, y: 0 }, 5 / g.rig.state.zoom, 0);
      const c = g.park.map.tileCenter(Math.floor(s.x), Math.floor(s.z));
      g.rig.panBy(c.x - g.rig.state.targetX, c.z - g.rig.state.targetZ);
    }, seated);
    await G(page, (id) => window.__TPT__.guests.select(id), seated.id);
    // 以 API 在暫停中推進的模擬不會播放就座過渡動畫（動畫依模擬時間）：短暫以 1× 實際時間播放後再暫停截圖
    await G(page, () => window.__TPT__.ops.setSpeed(1));
    await sleep(700);
    await G(page, () => window.__TPT__.ops.setSpeed(0));
    await sleep(300);
    check(`[${L}] 截圖時遊客仍坐在長椅上`, await G(page, (id) => window.__TPT__.guests.list().find((g) => g.id === id)?.svcPhase === 'using', seated.id));
    txt = await ctxText(page);
    check(`[${L}] 就座遊客資訊顯示「坐著休息中」`, txt.includes('坐著休息中'), txt);
    await page.screenshot({ path: join(SHOTS, 'services-desktop-bench.png') });
    await G(page, () => window.__TPT__.guests.select(null));
  }

  // —— 遊客資訊 ——
  const gid = await G(page, () => {
    const l = window.__TPT__.guests.list();
    return (l.find((g) => g.thoughts.length >= 2 && g.state !== 'service') ?? l[0]).id;
  });
  await G(page, (id) => window.__TPT__.guests.select(id), gid);
  await sleep(500);
  txt = await ctxText(page);
  const gi = (await G(page, () => window.__TPT__.guests.list())).find((g) => g.id === gid);
  check(`[${L}] 遊客資訊：金錢、四項需求、滿意度、行為與目標`, [`遊客 #${gid}`, `剩餘 $${gi.money}`, '飽食度', '水分', '如廁舒適度', '體力', '滿意度', String(Math.round(gi.satisfaction))].every((s) => txt.includes(s)), txt);
  // M09-B：四項需求＋滿意度＋暈眩值（越高越不舒服）＝ 6 條
  check(`[${L}] 需求量條 6 條（四項需求、滿意度、M09-B 暈眩值）`, (await page.locator('.ctx-detail .d-bar').count()) === 6 && txt.includes('暈眩值'));
  check(`[${L}] 近期想法（新到舊）`, gi.thoughts.length === 0 || txt.includes(gi.thoughts[gi.thoughts.length - 1]), `${JSON.stringify(gi.thoughts)} / ${txt}`);
  const firstItem = await page.$('.ctx-detail .d-item');
  const closeBtn = await page.$('.ctx-btn[data-action="close-guest"]');
  await sleep(1000);
  check(`[${L}] 暫停時遊客資訊不重建 DOM`, (await firstItem.evaluate((e) => e.isConnected)) && (await closeBtn.evaluate((e) => e.isConnected)));
  await layoutCheck(page, `${L}+遊客資訊`);
  await contextInner(page, `${L}+遊客資訊`);
  await page.screenshot({ path: join(SHOTS, 'services-desktop-guest.png') });
  await page.getByRole('button', { name: '關閉遊客資訊' }).click();

  // —— 營運面板 ——
  await page.getByRole('button', { name: '營運', exact: true }).click();
  await sleep(400);
  txt = await panelText(page);
  const sat = await G(page, () => window.__TPT__.services.rating());
  const f2 = await fin(page);
  check(`[${L}] 營運面板：餐飲收入、餐飲商品成本`, txt.includes('餐飲收入') && txt.includes('餐飲商品成本') && txt.includes(money$(f2.totals['food-sale'])), txt.slice(0, 500));
  check(`[${L}] 營運面板：園區評價、平均滿意度、今日離園、主要不滿`, ['遊客滿意度', '園區評價', '園內平均滿意度', '今日離園', '主要不滿'].every((s) => txt.includes(s)) && (sat.rating.score === null ? txt.includes('尚無評價') : txt.includes(sat.rating.stars.toFixed(1))), JSON.stringify(sat.rating));
  await layoutCheck(page, `${L}+營運面板`);
  await page.screenshot({ path: join(SHOTS, 'services-desktop-ops.png') });
  // 財務紀錄篩選餐飲
  await page.getByRole('tab', { name: '財務紀錄' }).click();
  await page.getByRole('combobox', { name: '篩選財務紀錄類型' }).selectOption('food-sale');
  await sleep(300);
  txt = await panelText(page);
  check(`[${L}] 財務紀錄可篩選餐飲收入`, txt.includes('餐飲收入：') && txt.includes('遊客 #') && txt.includes('漢堡店'), txt.slice(0, 300));
  await page.getByRole('combobox', { name: '篩選財務紀錄類型' }).selectOption('food-cost');
  await sleep(300);
  check(`[${L}] 財務紀錄可篩選餐飲商品成本`, (await panelText(page)).includes('餐飲商品成本：'));
  await page.getByRole('button', { name: '關閉營運面板' }).click();

  // —— 結算 ——
  await G(page, () => {
    window.__TPT__.ops.setClock(18 * 60);
    window.__TPT__.ops.simulateUntil('settlement', 400);
  });
  await sleep(600);
  const reps = await G(page, () => window.__TPT__.ops.reports());
  const r = reps[reps.length - 1];
  check(`[${L}] 結算報表含餐飲並對帳`, reconciled(r) && r.foodRevenue > 0, JSON.stringify({ food: r.foodRevenue, cost: r.foodCost }));
  check(`[${L}] 清場完成，園內無遊客`, (await ops(page)).guests === 0);
  check(`[${L}] 評價樣本＝正常離園人數`, r.rating.samples === r.guestsLeft && r.rating.score !== null, JSON.stringify(r.rating));
  txt = await panelText(page);
  check(`[${L}] 報表顯示餐飲收入、餐飲商品成本、餐飲淨額、園區評價、平均滿意度、提早離園、主要不滿、商店與服務設施`, ['餐飲收入', '餐飲商品成本', '餐飲淨額', '園區評價', '平均滿意度', '提早離園', '主要不滿', '商店與服務設施', '漢堡店', '公共廁所'].every((s) => txt.includes(s)), txt.slice(0, 600));
  await layoutCheck(page, `${L}+結算報表`);
  await page.screenshot({ path: join(SHOTS, 'services-desktop-report.png'), fullPage: false });
  results.push(
    `ℹ ${L} Day ${r.day}：入園 ${r.admissions}、餐飲收入 ${money$(r.foodRevenue)}、商品成本 ${money$(r.foodCost)}、餐飲淨額 ${money$(r.foodNet)}、評價 ${r.rating.score?.toFixed(1)}（${r.rating.stars}★，${r.rating.samples} 人）、提早離園 ${r.earlyLeaves}、異常清除 ${r.abnormalLeaves}、主要不滿 ${r.complaints.map((c) => c.label).join('／') || '無'}`,
  );
  await finish(ctx);
}

// ═══════════════ 手機 ═══════════════
for (const [label, device, shot] of [
  ['手機直向服務', devices['iPhone 13'], 'services-mobile-portrait'],
  ['手機橫向服務', devices['iPhone 13 landscape'], 'services-mobile-landscape'],
]) {
  if (!only('mobile')) break;
  const L = label;
  const ctx = await openPage({ ...device }, L);
  const { page } = ctx;
  const vp = page.viewportSize();
  const built = await buildPark(page);
  check(`[${L}] 建造測試園區`, built.ok);
  await page.getByRole('button', { name: '開始營業' }).tap();
  check(`[${L}] 觸控開始營業`, (await ops(page)).phase === 'open');
  await G(page, () => window.__TPT__.ops.setSpeed(0));
  await playWithNeeds(page, 120);
  // 商店面板
  await G(page, (id) => window.__TPT__.game.build.inspect(id), built.ids.burger);
  await sleep(400);
  await page.getByRole('button', { name: '商品售價提高 $1' }).tap();
  const b = (await services(page)).find((s) => s.id === built.ids.burger);
  check(`[${L}] 觸控 ＋ 調整商品售價（$12 → $13）`, b.price === 13, String(b.price));
  const txt = await ctxText(page);
  check(`[${L}] 商店面板顯示售價、成本、排隊、今日銷售`, ['售價', '成本', '排隊', '售出'].every((s) => txt.includes(s)), txt);
  await layoutCheck(page, `${L}+商店面板`);
  await contextInner(page, `${L}+商店面板`);
  await page.screenshot({ path: join(SHOTS, `${shot}-shop.png`) });
  await page.getByRole('button', { name: '關閉設施資訊' }).tap();
  // 遊客資訊
  const gid = await G(page, () => {
    const l = window.__TPT__.guests.list();
    return (l.find((g) => g.thoughts.length >= 2) ?? l[0]).id;
  });
  await G(page, (id) => window.__TPT__.guests.select(id), gid);
  await sleep(500);
  const gt = await ctxText(page);
  check(`[${L}] 遊客資訊顯示四項需求、滿意度與暈眩值（M09-B）`, ['飽食度', '水分', '如廁舒適度', '體力', '滿意度', '暈眩值'].every((s) => gt.includes(s)) && (await page.locator('.ctx-detail .d-bar').count()) === 6, gt);
  await layoutCheck(page, `${L}+遊客資訊`);
  await contextInner(page, `${L}+遊客資訊`);
  await page.screenshot({ path: join(SHOTS, `${shot}-guest.png`) });
  await page.getByRole('button', { name: '關閉遊客資訊' }).tap();
  // 營運面板
  await page.getByRole('button', { name: '營運', exact: true }).tap();
  await sleep(400);
  const pt = await panelText(page);
  check(`[${L}] 營運面板顯示餐飲收支與園區評價`, ['餐飲收入', '餐飲商品成本', '園區評價'].every((s) => pt.includes(s)));
  await layoutCheck(page, `${L}+營運面板`);
  await page.locator('.ops-card h3', { hasText: '遊客滿意度' }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(SHOTS, `${shot}-ops.png`) });
  await page.getByRole('button', { name: '關閉營運面板' }).tap();
  // 結算
  await G(page, () => {
    window.__TPT__.ops.setClock(18 * 60);
    window.__TPT__.ops.simulateUntil('settlement', 400);
  });
  await sleep(600);
  const reps = await G(page, () => window.__TPT__.ops.reports());
  check(`[${L}] 結算報表含餐飲並對帳`, reps.length === 1 && reconciled(reps[0]) && reps[0].foodRevenue > 0);
  await layoutCheck(page, `${L}+結算報表`);
  await page.locator('.ops-card h3', { hasText: '商店與服務設施' }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(SHOTS, `${shot}-report.png`) });
  results.push(`ℹ ${L} ${vp.width}×${vp.height}：餐飲收入 ${money$(reps[0].foodRevenue)}、評價 ${reps[0].rating.score?.toFixed(1)}（${reps[0].rating.stars}★）`);
  await finish(ctx);
}

await done();
