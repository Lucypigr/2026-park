/**
 * Tiny Park Tycoon — M05 經濟管理與每日營運循環瀏覽器驗收測試（Playwright）。
 *
 * 桌面：初始準備中（Day 1 09:00）、點選園區入口開啟營運面板設定門票、設施面板設定票價、
 *   開始營業、1×／2×／4× 實際時間流速、暫停（時間與模擬停止、仍可建造）、今日收支與 HUD 一致、
 *   財務紀錄、18:00 閉園清場 → 結算報表自動開啟 → 下一日（資金、建築、價格延續）、
 *   連續 3 個完整營業日（報表對帳、趨勢圖、設施排行、與前一日比較）、全部交易紀錄對帳。
 * 手機（觸控模擬，直向＋橫向）：開始營業、倍速、營運面板、設施票價、結算報表、下一日、排版。
 *
 * 用法：npm run test:e2e 或 node tests/e2e-economy.mjs [--skip-build]
 * 注意：此為瀏覽器模擬測試（SwiftShader 軟體渲染），不等同手機真機測試。
 */
import { devices } from 'playwright';
import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { setupE2E } from './e2e-lib.mjs';

const { SHOTS, check, results, sleep, openPage, T, touch, layoutCheck, finish, done } = await setupE2E({
  build: !process.env.E2E_SKIP_BUILD && !process.argv.includes('--skip-build'),
  port: 4325,
});
const only = (name) => !process.env.E2E_ONLY || process.env.E2E_ONLY.split(',').includes(name);

const G = (page, fn, arg) => T(page, fn, arg);
const ops = (page) => G(page, () => window.__TPT__.ops.state());
const fin = (page) => G(page, () => window.__TPT__.ops.finance());
const reports = (page) => G(page, () => window.__TPT__.ops.reports());
const rides = (page) => G(page, () => window.__TPT__.rides.list());
const hudStat = (page, label) => page.locator('.hud-top .stat', { hasText: label }).locator('.stat-value').innerText();
const hudText = (page) => page.locator('.hud-top').innerText().then((s) => s.replace(/\s+/g, ' '));
const panelText = (page) => page.locator('.ops-card').innerText().then((s) => s.replace(/\s+/g, ' '));
const money$ = (n) => `${n < 0 ? '−' : ''}$${Math.abs(n).toLocaleString('en-US')}`;
const signed$ = (n) => `${n < 0 ? '−' : n > 0 ? '+' : ''}$${Math.abs(n).toLocaleString('en-US')}`;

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
    const ids = {};
    for (const [id, x, z, r] of [['carousel', 16, 14, 0], ['ferris-wheel', 8, 15, 0], ['pirate-ship', 20, 15, 0]]) {
      const res = g.buildings.place(def(id), x, z, r);
      ok.push(res.ok);
      ids[id] = res.placement?.id;
    }
    return { ok: ok.every(Boolean), ids };
  });
}

/** 報表對帳（公式與期初＋淨變化＝期末） */
function reconciled(r) {
  return (
    r.operatingRevenue === r.ticketRevenue + r.rideRevenue + r.foodRevenue &&
    r.operatingCost === r.rideCosts + r.maintenance + r.foodCost &&
    r.foodNet === r.foodRevenue - r.foodCost &&
    r.operatingProfit === r.operatingRevenue - r.operatingCost &&
    r.netChange === r.operatingProfit - r.buildSpend + r.refunds &&
    r.endMoney === r.startMoney + r.netChange &&
    r.maintenance === 50 &&
    r.rides.reduce((s, x) => s + x.revenue, 0) === r.rideRevenue &&
    r.rides.reduce((s, x) => s + x.cost, 0) === r.rideCosts
  );
}

/** 營業一整天（模擬秒數，不依賴畫面 FPS）：開始 → 18:00 → 結算 */
async function playDay(page) {
  return G(page, () => {
    const o = window.__TPT__.ops;
    if (o.state().phase === 'preparing') o.open();
    const t1 = o.simulateUntil('closing', 400);
    const t2 = o.simulateUntil('settlement', 400);
    return { phase: o.state().phase, open: t1, closing: t2 };
  });
}

/** 量測現實時間 seconds 秒內遊戲時鐘前進的分鐘數 */
async function clockRate(page, seconds) {
  const a = await G(page, () => ({ m: window.__TPT__.ops.state().minute, t: performance.now() }));
  await sleep(seconds * 1000);
  const b = await G(page, () => ({ m: window.__TPT__.ops.state().minute, t: performance.now(), fps: window.__TPT__.perf().fps }));
  return { perSec: (b.m - a.m) / ((b.t - a.t) / 1000), fps: b.fps };
}

// ═══════════════ 桌面 ═══════════════
if (only('desktop')) {
  const L = '桌面經濟';
  const ctx = await openPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 }, L);
  const { page } = ctx;
  await page.getByRole('button', { name: '低畫質' }).click();

  // —— 初始狀態：Day 1、09:00、準備中 ——
  let st = await ops(page);
  let txt = await hudText(page);
  check(`[${L}] 初始 Day 1、09:00、準備中、門票 $10`, st.day === 1 && st.minute === 540 && st.phase === 'preparing' && st.ticket === 10, JSON.stringify(st));
  check(`[${L}] 狀態列顯示日期、時間、資金、遊客、今日損益、準備中`, ['Day 1', '09:00', '$50,000', '0 人', '今日損益', '準備中'].every((t) => txt.includes(t)), txt);
  check(`[${L}] 準備中顯示「開始營業」、不顯示倍速`, (await page.getByRole('button', { name: '開始營業' }).isVisible()) && !(await page.getByRole('button', { name: '暫停' }).isVisible()));
  check(`[${L}] 工具列「營運」取代「遊客測試」`, (await page.getByRole('button', { name: '營運', exact: true }).isVisible()) && (await page.getByRole('button', { name: '遊客測試' }).count()) === 0);
  await sleep(1500);
  check(`[${L}] 準備中時間不前進、不生成遊客`, (await ops(page)).minute === 540 && (await ops(page)).guests === 0);

  const built = await buildPark(page);
  check(`[${L}] 準備中可建造（三項設施與道路）`, built.ok);
  const f0 = await fin(page);
  check(`[${L}] 開園前建造支出計入財務紀錄`, f0.counts.build > 0 && f0.totals.build === 50000 - (await ops(page)).money, JSON.stringify(f0.totals));

  // —— 點選園區入口 → 營運面板：門票設定 ——
  const ent = await G(page, () => window.__TPT__.tileToScreen(15, 30));
  await page.mouse.click(ent.x, ent.y);
  await sleep(300);
  let panel = await G(page, () => window.__TPT__.ops.panel());
  check(`[${L}] 點選園區入口開啟營運面板（營運分頁）`, panel.open && panel.tab === 'ops', JSON.stringify(panel));
  const ticketInput = page.getByRole('spinbutton', { name: /入園門票/ });
  check(`[${L}] 門票輸入框顯示 $10`, (await ticketInput.inputValue()) === '10');
  await ticketInput.fill('12');
  await ticketInput.press('Enter');
  check(`[${L}] 輸入門票 $12`, (await ops(page)).ticket === 12);
  await page.getByRole('button', { name: '入園門票提高 $1' }).click();
  check(`[${L}] ＋ 按鈕提高門票到 $13`, (await ops(page)).ticket === 13 && (await ticketInput.inputValue()) === '13');
  await ticketInput.fill('150');
  await ticketInput.press('Enter');
  check(`[${L}] 門票上限 $100`, (await ops(page)).ticket === 100 && (await ticketInput.inputValue()) === '100');
  txt = await panelText(page);
  check(`[${L}] 過高門票提示願意入園比例 0%`, txt.includes('0% 遊客願意'), txt.slice(0, 200));
  await ticketInput.fill('-3');
  await ticketInput.press('Enter');
  check(`[${L}] 門票下限 $0`, (await ops(page)).ticket === 0);
  await ticketInput.fill('10');
  await ticketInput.press('Enter');
  check(`[${L}] 門票恢復 $10`, (await ops(page)).ticket === 10);
  txt = await panelText(page);
  check(`[${L}] 營運面板顯示今日收支（建造支出、期初資金）與開始營業按鈕`, ['今日收支', '門票收入', '設施收入', '設施營運成本', '園區維護費', '營業利潤', '建造支出', '淨現金變化', '期初資金', '$50,000'].every((t) => txt.includes(t)) && (await page.locator('.ops-open').isVisible()), txt);
  await layoutCheck(page, `${L}+營運面板`);
  await page.screenshot({ path: join(SHOTS, 'economy-desktop-ops.png') });
  await page.getByRole('button', { name: '關閉營運面板' }).click();

  // —— 設施面板：票價設定 ——
  await G(page, (id) => window.__TPT__.game.build.inspect(id), built.ids['pirate-ship']);
  await sleep(300);
  const priceInput = page.getByRole('spinbutton', { name: /設施票價/ });
  check(`[${L}] 海盜船面板顯示票價 $20`, (await priceInput.inputValue()) === '20');
  await page.getByRole('button', { name: '設施票價降低 $1' }).click();
  await page.getByRole('button', { name: '設施票價降低 $1' }).click();
  let pir = (await rides(page)).find((r) => r.model === 'pirate-ship');
  check(`[${L}] － 按鈕調整票價到 $18（參考價仍為 $20）`, pir.price === 18 && pir.reference === 20, JSON.stringify(pir));
  await priceInput.fill('60');
  await priceInput.press('Enter');
  await sleep(250);
  txt = await page.locator('.context-bar').innerText();
  check(`[${L}] 票價過高時面板警告沒有遊客願意搭乘`, txt.includes('沒有遊客願意搭乘'), txt);
  await priceInput.fill('18');
  await priceInput.press('Enter');
  pir = (await rides(page)).find((r) => r.model === 'pirate-ship');
  check(`[${L}] 票價設定 $18`, pir.price === 18);
  await page.getByRole('button', { name: '關閉設施資訊' }).click();

  // —— 開始營業 ——
  await page.getByRole('button', { name: '開始營業' }).click();
  await sleep(300);
  st = await ops(page);
  txt = await hudText(page);
  check(`[${L}] 開始營業：營業中、顯示暫停與倍速（1× 已選取）`, st.phase === 'open' && txt.includes('營業中') && (await page.getByRole('button', { name: '1 倍速' }).getAttribute('aria-pressed')) === 'true', txt);

  // —— 實際時間流速（現實秒數，依畫面 FPS 推進；SwiftShader 下 FPS 偏低時會略慢） ——
  const r1 = await clockRate(page, 4);
  await page.getByRole('button', { name: '2 倍速' }).click();
  const r2 = await clockRate(page, 4);
  await page.getByRole('button', { name: '4 倍速' }).click();
  const r4 = await clockRate(page, 4);
  results.push(`ℹ 實際時鐘速度（遊戲分鐘／現實秒，理論 1×=1.5、2×=3、4×=6）：1× ${r1.perSec.toFixed(2)}、2× ${r2.perSec.toFixed(2)}、4× ${r4.perSec.toFixed(2)}（FPS ${r1.fps.toFixed(1)}／${r2.fps.toFixed(1)}／${r4.fps.toFixed(1)}）`);
  check(`[${L}] 1× 時鐘約 1.5 遊戲分鐘／秒（完整營業日約 6 分鐘）`, r1.perSec > 1.5 * 0.8 && r1.perSec < 1.5 * 1.1, r1.perSec.toFixed(2));
  check(`[${L}] 2× 約為 1× 的 2 倍`, r2.perSec / r1.perSec > 1.6 && r2.perSec / r1.perSec < 2.3, (r2.perSec / r1.perSec).toFixed(2));
  check(`[${L}] 4× 約為 1× 的 4 倍（每影格最多計入 0.5 現實秒）`, r4.perSec / r1.perSec > 2.6 && r4.perSec / r1.perSec < 4.4, (r4.perSec / r1.perSec).toFixed(2));

  // —— 暫停：時間、遊客、設施、資金全部停止；仍可建造 ——
  await page.getByRole('button', { name: '1 倍速' }).click();
  await G(page, () => window.__TPT__.ops.simulate(45));
  await page.getByRole('button', { name: '暫停' }).click();
  await sleep(200);
  const snap = () =>
    G(page, () => ({
      min: window.__TPT__.ops.state().minute,
      money: window.__TPT__.game.state.money,
      t: window.__TPT__.game.guests.time,
      g: window.__TPT__.guests.list().map((g) => [g.id, g.x.toFixed(4), g.z.toFixed(4), g.state]).join('|'),
      a: window.__TPT__.rides.list().map((r) => r.anim.toFixed(5) + r.status).join('|'),
      n: window.__TPT__.ops.finance().count,
    }));
  const p0 = await snap();
  await sleep(2500);
  const p1 = await snap();
  check(`[${L}] 暫停：時間、遊客移動、設施動畫、資金與紀錄全部不變`, JSON.stringify(p0) === JSON.stringify(p1) && p0.g.length > 0, `${p0.min} → ${p1.min}`);
  check(`[${L}] 暫停時狀態列標示「暫停」`, await G(page, () => document.querySelector('.hud').classList.contains('paused')));
  const benchOk = await G(page, () => {
    const g = window.__TPT__.game;
    g.build.selectFacility('bench');
    const d = g.build.state.def;
    g.build.cancel();
    return g.buildings.place(d, 12, 20, 0).ok;
  });
  const p2 = await snap();
  check(`[${L}] 暫停時仍可建造（扣款並記錄，時間不變）`, benchOk && p2.money < p1.money && p2.n === p1.n + 1 && p2.min === p1.min);
  await page.screenshot({ path: join(SHOTS, 'economy-desktop-paused.png') });
  await page.getByRole('button', { name: '1 倍速' }).click();

  // —— 營業：收入、HUD 與面板一致 ——
  // 比對期間暫停（軟體渲染下讀取與畫面更新之間仍會以現實速度推進，數值會變動）；暫停時面板照常更新
  await G(page, () => window.__TPT__.ops.simulate(120));
  await page.getByRole('button', { name: '暫停' }).click();
  await sleep(500);
  st = await ops(page);
  const f1 = await fin(page);
  check(`[${L}] 營業中有門票、票價收入與營運成本`, f1.totals.ticket > 0 && f1.totals['ride-fare'] > 0 && f1.totals['ride-cost'] > 0, JSON.stringify(f1.totals));
  check(`[${L}] 門票筆數 = 入園人數（每人一次）`, f1.counts.ticket === st.admissions, `${f1.counts.ticket} vs ${st.admissions}`);
  check(`[${L}] 全部交易紀錄淨額 = 資金變化`, f1.net === st.money - 50000, `${f1.net} vs ${st.money - 50000}`);
  check(`[${L}] HUD 資金與今日損益與資料一致`, (await hudStat(page, '資金')) === money$(st.money) && (await hudStat(page, '今日損益')) === signed$(st.today.operatingProfit), `${await hudStat(page, '資金')} ${await hudStat(page, '今日損益')}`);
  await page.getByRole('button', { name: '營運', exact: true }).click();
  await sleep(300);
  txt = await panelText(page);
  check(`[${L}] 營運面板今日收支與財務紀錄一致`, txt.includes(money$(f1.totals.ticket)) && txt.includes(money$(f1.totals['ride-fare'])) && txt.includes(`入園人數 ${st.admissions} 人`), txt.slice(0, 400));
  await page.getByRole('tab', { name: '財務紀錄' }).click();
  await sleep(200);
  txt = await panelText(page);
  check(`[${L}] 財務紀錄列出最近紀錄（含日期時間、類型與對象）`, ['設施收入', 'D1 ', '遊客 #', `共 ${f1.count} 筆`].every((t) => txt.includes(t)), txt.slice(0, 300));
  // 依類型篩選：門票、設施收入、營運成本、建造支出都查得到，筆數與財務資料一致
  const filter = page.getByRole('combobox', { name: '篩選財務紀錄類型' });
  for (const [kind, label, who] of [['ticket', '門票收入', '遊客 #'], ['ride-fare', '設施收入', '遊客 #'], ['ride-cost', '設施營運成本', '#'], ['build', '建造支出', '#']]) {
    await filter.selectOption(kind);
    await sleep(150);
    const rows = await page.locator('.rec-table tbody tr').allInnerTexts();
    // 面板只保留最近 400 筆、顯示其中最近 60 筆
    const n = await G(page, (k) => window.__TPT__.game.finance.entries.filter((r) => r.kind === k).length, kind);
    check(`[${L}] 篩選「${label}」：只列此類型（${Math.min(n, 60)} 筆）`, n > 0 && rows.length === Math.min(n, 60) && rows.every((r) => r.includes(label) && r.includes(who)), `${rows.length} vs ${n}: ${rows[0]}`);
  }
  await filter.selectOption('maintenance');
  await sleep(150);
  check(`[${L}] 篩選「園區維護費」：結算前沒有紀錄`, (await panelText(page)).includes('沒有此類型的紀錄'));
  await filter.selectOption('ticket');
  await sleep(150);
  await layoutCheck(page, `${L}+財務紀錄`);
  await page.screenshot({ path: join(SHOTS, 'economy-desktop-records.png') });
  await filter.selectOption('');
  await page.getByRole('button', { name: '關閉營運面板' }).click();
  await page.getByRole('button', { name: '1 倍速' }).click();
  await page.screenshot({ path: join(SHOTS, 'economy-desktop-open.png') });

  // —— 18:00 閉園清場 → 結算 ——
  await G(page, () => window.__TPT__.ops.setClock(18 * 60 - 3));
  await G(page, () => window.__TPT__.ops.simulate(3));
  await sleep(300);
  st = await ops(page);
  txt = await hudText(page);
  check(`[${L}] 18:00 自動進入閉園清場（時間停在 18:00）`, st.phase === 'closing' && txt.includes('18:00') && txt.includes('閉園清場'), txt);
  const spawned0 = (await G(page, () => window.__TPT__.guests.stats())).spawned;
  await G(page, () => window.__TPT__.ops.simulateUntil('settlement', 400));
  await sleep(500);
  st = await ops(page);
  check(`[${L}] 清場完成後進入結算、無新遊客、時間仍為 18:00`, st.phase === 'settlement' && st.guests === 0 && st.minute === 1080 && (await G(page, () => window.__TPT__.guests.stats())).spawned === spawned0);
  panel = await G(page, () => window.__TPT__.ops.panel());
  check(`[${L}] 結算報表自動開啟`, panel.open && panel.tab === 'report');
  let reps = await reports(page);
  check(`[${L}] Day 1 報表對帳（期初＋淨變化＝期末＝目前資金）`, reps.length === 1 && reconciled(reps[0]) && reps[0].endMoney === st.money, JSON.stringify(reps[0]));
  check(`[${L}] 維護費只扣一次`, (await fin(page)).counts.maintenance === 1);
  txt = await panelText(page);
  check(`[${L}] 報表顯示日期、入園、收支、盈虧、建造與退款、期初期末、設施表現、前一日比較`, ['Day 1 結算', '入園人數', '營業收入', '營業成本', '營業利潤', '建造支出', '拆除退款', '期初資金', '期末資金', '設施表現與排行', '載客率', '與前一日比較', '首日'].every((t) => txt.includes(t)) && /盈餘|虧損/.test(txt), txt.slice(0, 500));
  check(`[${L}] 結算顯示「下一日」與狀態列「查看結算」`, (await page.getByRole('button', { name: '進入下一日' }).isVisible()) && (await page.getByRole('button', { name: '查看今日結算報表' }).isVisible()));
  await layoutCheck(page, `${L}+結算報表`);
  await page.screenshot({ path: join(SHOTS, 'economy-desktop-report-day1.png') });
  // 結算後再推進：不重複結算、不重複收費
  const m1 = (await ops(page)).money;
  await G(page, () => window.__TPT__.ops.simulate(20));
  await sleep(1000);
  check(`[${L}] 結算只執行一次（之後資金與報表不變）`, (await ops(page)).money === m1 && (await reports(page)).length === 1);

  // —— 下一日：資金、建築、價格延續 ——
  const before = await G(page, () => ({ n: window.__TPT__.build.placements().length, money: window.__TPT__.game.state.money }));
  await page.getByRole('button', { name: '進入下一日' }).click();
  await sleep(300);
  st = await ops(page);
  txt = await hudText(page);
  const after = await G(page, () => ({ n: window.__TPT__.build.placements().length, money: window.__TPT__.game.state.money }));
  pir = (await rides(page)).find((r) => r.model === 'pirate-ship');
  check(`[${L}] 下一日：Day 2 09:00 準備中、報表關閉`, st.day === 2 && st.minute === 540 && st.phase === 'preparing' && txt.includes('Day 2') && txt.includes('09:00') && !(await G(page, () => window.__TPT__.ops.panel().open)), txt);
  check(`[${L}] 跨日保留資金、建築、門票與設施票價`, after.money === before.money && after.n === before.n && st.ticket === 10 && pir.price === 18);

  // —— Day 2、Day 3：完整營業日（模擬秒數） ——
  await G(page, () => window.__TPT__.ops.setTicket(14));
  const d2 = await playDay(page);
  check(`[${L}] Day 2 完整營業（09:00–18:00＝360 模擬秒）並結算`, d2.phase === 'settlement' && Math.abs(d2.open - 360) < 0.1, JSON.stringify(d2));
  await page.getByRole('button', { name: '進入下一日' }).click();
  await G(page, (id) => window.__TPT__.rides.setPrice(id, 35), built.ids['ferris-wheel']);
  const d3 = await playDay(page);
  check(`[${L}] Day 3 完整營業並結算`, d3.phase === 'settlement', JSON.stringify(d3));
  await sleep(600);
  reps = await reports(page);
  check(`[${L}] 連續 3 日報表皆對帳，期末＝下一日期初`, reps.length === 3 && reps.every(reconciled) && reps[1].startMoney === reps[0].endMoney && reps[2].startMoney === reps[1].endMoney);
  const fEnd = await fin(page);
  st = await ops(page);
  check(`[${L}] 3 日全部交易紀錄淨額 = 資金總變化 = 各日淨變化總和`, fEnd.net === st.money - 50000 && reps.reduce((s, r) => s + r.netChange, 0) === st.money - 50000, `${fEnd.net} / ${st.money - 50000}`);
  txt = await panelText(page);
  check(`[${L}] Day 3 報表：日期選擇 D1–D3、近 3 日趨勢、與前一日比較（▲▼）`, ['D1', 'D2', 'D3', 'Day 3 結算', '近 3 日趨勢', '營業收入', '營業利潤'].every((t) => txt.includes(t)) && /[▲▼＝]/.test(txt), txt.slice(0, 300));
  const chart = await G(page, () => ({ bars: document.querySelectorAll('.ops-card .trend .bar').length, dots: document.querySelectorAll('.ops-card .trend .pdot').length, rows: document.querySelectorAll('.ops-card .ride-table tbody tr').length }));
  check(`[${L}] 趨勢圖 3 根收入長條＋3 個利潤點，設施排行 3 列`, chart.bars === 3 && chart.dots === 3 && chart.rows === 3, JSON.stringify(chart));
  await layoutCheck(page, `${L}+3日報表`);
  await page.locator('.ops-body').evaluate((e) => (e.scrollTop = e.scrollHeight));
  await page.screenshot({ path: join(SHOTS, 'economy-desktop-report-day3.png') });
  await page.locator('.ops-body').evaluate((e) => (e.scrollTop = 0));
  await page.getByRole('button', { name: 'Day 1 報表' }).click();
  await sleep(200);
  check(`[${L}] 切換查看 Day 1 歷史報表（不顯示下一日）`, (await panelText(page)).includes('Day 1 結算') && !(await page.getByRole('button', { name: '進入下一日' }).isVisible()));
  await page.getByRole('button', { name: 'Day 3 報表' }).click();
  for (const r of reps) {
    results.push(
      `ℹ Day ${r.day}：入園 ${r.admissions}（未入園 ${r.rejected}）、完成搭乘 ${r.ridesCompleted}、門票 ${money$(r.ticketRevenue)}、設施 ${money$(r.rideRevenue)}、營運成本 ${money$(r.rideCosts)}、維護 ${money$(r.maintenance)}、營業利潤 ${signed$(r.operatingProfit)}、建造 ${money$(r.buildSpend)}、退款 ${money$(r.refunds)}、淨變化 ${signed$(r.netChange)}、期初 ${money$(r.startMoney)} → 期末 ${money$(r.endMoney)}；` +
        r.rides.map((x) => `${x.name} ${x.riders} 人／${x.runs} 輪／收 ${money$(x.revenue)}／本 ${money$(x.cost)}／淨 ${signed$(x.net)}／載客率 ${x.load === null ? '無資料' : Math.round(x.load * 100) + '%'}`).join('；'),
    );
  }
  await writeFile(join(SHOTS, 'economy-3day-reports.json'), JSON.stringify(reps, null, 2));
  await finish(ctx);
}

// ═══════════════ 手機 ═══════════════
for (const [label, device, shot] of [
  ['手機直向經濟', devices['iPhone 13'], 'economy-mobile-portrait'],
  ['手機橫向經濟', devices['iPhone 13 landscape'], 'economy-mobile-landscape'],
]) {
  if (!only('mobile')) break;
  const L = label;
  const ctx = await openPage({ ...device }, L);
  const { page } = ctx;
  const vp = page.viewportSize();
  const built = await buildPark(page);
  check(`[${L}] 建造測試園區`, built.ok);
  await layoutCheck(page, `${L}+準備中`);
  await page.getByRole('button', { name: '開始營業' }).tap();
  check(`[${L}] 觸控開始營業`, (await ops(page)).phase === 'open');
  await page.getByRole('button', { name: '2 倍速' }).tap();
  check(`[${L}] 觸控切換 2 倍速`, (await ops(page)).speed === 2 && (await page.getByRole('button', { name: '2 倍速' }).getAttribute('aria-pressed')) === 'true');
  await G(page, () => window.__TPT__.ops.simulate(90));
  await sleep(400);
  await layoutCheck(page, `${L}+營業中`);
  await page.screenshot({ path: join(SHOTS, `${shot}-open.png`) });
  // 設施面板票價
  await G(page, (id) => window.__TPT__.game.build.inspect(id), built.ids.carousel);
  await sleep(300);
  await page.getByRole('button', { name: '設施票價提高 $1' }).tap();
  const car = (await rides(page)).find((r) => r.model === 'carousel');
  check(`[${L}] 觸控 ＋ 調整設施票價（$15 → $16）`, car.price === 16, String(car.price));
  await sleep(300);
  await layoutCheck(page, `${L}+設施面板`);
  await page.screenshot({ path: join(SHOTS, `${shot}-ride.png`) });
  await page.getByRole('button', { name: '關閉設施資訊' }).tap();
  // 營運面板
  await page.getByRole('button', { name: '營運', exact: true }).tap();
  await sleep(300);
  check(`[${L}] 觸控開啟營運面板`, (await G(page, () => window.__TPT__.ops.panel())).open);
  await layoutCheck(page, `${L}+營運面板`);
  await page.screenshot({ path: join(SHOTS, `${shot}-ops.png`) });
  await page.getByRole('button', { name: '關閉營運面板' }).tap();
  // 結算
  await G(page, () => {
    window.__TPT__.ops.setClock(18 * 60);
    window.__TPT__.ops.simulateUntil('settlement', 400);
  });
  await sleep(500);
  const reps = await reports(page);
  check(`[${L}] 結算報表自動開啟並對帳`, (await G(page, () => window.__TPT__.ops.panel().tab)) === 'report' && reps.length === 1 && reconciled(reps[0]));
  await layoutCheck(page, `${L}+結算報表`);
  await page.screenshot({ path: join(SHOTS, `${shot}-report.png`) });
  const nextBtn = page.getByRole('button', { name: '進入下一日' });
  await nextBtn.scrollIntoViewIfNeeded();
  await nextBtn.tap();
  await sleep(300);
  const st = await ops(page);
  check(`[${L}] 觸控下一日 → Day 2 準備中`, st.day === 2 && st.phase === 'preparing' && !(await G(page, () => window.__TPT__.ops.panel().open)));
  await layoutCheck(page, `${L}+Day2`);
  results.push(`ℹ ${L} ${vp.width}×${vp.height}：Day 1 營業利潤 ${signed$(reps[0].operatingProfit)}`);
  await finish(ctx);
}

await done();
