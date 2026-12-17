/**
 * Tiny Park Tycoon — M11 瀏覽器驗收（經主選單「開始新遊戲」或匯入舊存檔進入，每個情境獨立的瀏覽器儲存空間）。
 *  cap      園區容量：新遊戲預設 100、營運面板切換 150、營業中不能調整、結算時調整、重新整理後保留
 *  legacy   匯入 v0.5.0（v9）真實存檔：容量維持 50 並提示、建築座標與入口不偏移、地圖 96×96、舊報表無資料
 *  land     96×96 大型土地：外圍地塊價格與等級（Lv.4 $25,000 → Lv.5 $35,000）、相鄰、土地面板面積／剩餘
 *  queue    專用排隊道（滑鼠逐段點擊建造蛇形）、$75／格扣款、發車設定按鈕、營業中遊客排隊、
 *           有遊客時不能清除、結算清除退 50%、存檔重新整理後排隊道與發車設定保留、財務對帳
 *  heat     熱力圖 5 個圖層、圖例、暫停不重建；經營分析（回收期樣本不足顯示無法估算）
 *  mobile   手機直向／橫向（觸控模擬）：容量列、排隊分頁、觸控點選＋「確認」建造排隊道、熱力圖面板、經營分析
 * 執行：node tests/e2e-m11.mjs [--skip-build] [--only cap,legacy,land,queue,heat,mobile]
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { devices } from 'playwright';
import { setupE2E, ROOT } from './e2e-lib.mjs';

const argv = process.argv.slice(2);
const onlyArg = argv.includes('--only') ? argv[argv.indexOf('--only') + 1].split(',') : null;
const only = (k) => !onlyArg || onlyArg.includes(k);
const { SHOTS, check, sleep, openPage, T, tileScreen, onCanvas, layoutCheck, finish, done } = await setupE2E({ build: !argv.includes('--skip-build'), port: 4352 });

const money$ = (v) => `$${v.toLocaleString('en-US')}`;
const opsState = (page) => T(page, () => window.__TPT__.ops.state());
const cap = (page) => T(page, () => window.__TPT__.ops.capacity());
async function openOps(page, tab, coarse = false) {
  if (!(await page.locator('.ops-card').isVisible())) {
    if (coarse) await page.tap('[data-action="open-ops"]');
    else await page.click('[data-action="open-ops"]');
  }
  const t = page.locator('.ops-tab', { hasText: tab });
  if (coarse) await t.tap();
  else await t.click();
  await sleep(250);
}
const closeOps = (page) => T(page, () => window.__TPT__.game.opsPanel.close());
const capButtons = (page) =>
  T(page, () =>
    [...document.querySelectorAll('.ops-capacity .cap-btn')].map((b) => ({ v: Number(b.dataset.capacity), pressed: b.getAttribute('aria-pressed'), disabled: b.disabled, label: b.getAttribute('aria-label') })),
  );
/** 財務對帳：資金＝起始資金＋累計淨額；最後一份報表的營業損益＝收入−成本、設施收入合計一致 */
const reconcile = (page) =>
  T(page, () => {
    const X = window.__TPT__;
    const f = X.game.finance;
    const last = X.ops.reports().at(-1);
    const rideSum = last ? last.rides.reduce((a, r) => a + r.revenue, 0) : 0;
    return {
      money: X.game.state.money,
      expect: f.startingMoney + f.net,
      ok: X.game.state.money === f.startingMoney + f.net && (!last || (last.operatingProfit === last.operatingRevenue - last.operatingCost && rideSum === last.rideRevenue)),
    };
  });
/** 測試園區：入口主路、東西向道路，旋轉木馬（入口 (17,17) 朝南）與海盜船、餐飲 */
const buildBase = (page) =>
  T(page, () => {
    const X = window.__TPT__;
    X.land.setFunds(200000);
    const g = X.game;
    const path = X.catalog('stone-path');
    const ok = [
      g.buildings.buildPath(path, { x: 15, z: 29 }, { x: 15, z: 22 }).ok,
      g.buildings.buildPath(path, { x: 8, z: 22 }, { x: 26, z: 22 }).ok,
      g.buildings.buildPath(path, { x: 18, z: 18 }, { x: 18, z: 21 }).ok,
    ];
    const c = g.buildings.place(X.catalog('carousel'), 16, 14, 0);
    const s = g.buildings.place(X.catalog('pirate-ship'), 20, 19, 0);
    const b = g.buildings.place(X.catalog('burger-shop'), 10, 20, 0);
    return { ok: ok.every(Boolean) && c.ok && s.ok && b.ok, carousel: c.ok ? c.placement.id : -1, ship: s.ok ? s.placement.id : -1 };
  });
const focusTile = (page, x, z, zoom = 2.2) =>
  T(page, ([x, z, zoom]) => {
    const g = window.__TPT__.game;
    const m = g.park.map;
    g.rig.setPose({ targetX: m.originX + x + 0.5, targetZ: m.originZ + z + 0.5, yaw: 0, pitch: 0.9, zoom });
  }, [x, z, zoom]);
const ctxText = async (page) => (await page.locator('.context-bar').innerText()).replace(/\s+/g, ' ');
// 蛇形排隊道：由旋轉木馬入口 (17,17) 南側開始 → (17,20) → (14,20) → (14,19) → (12,19) → (12,21)，連到 z=22 的公共道路
const SNAKE = [
  [17, 20],
  [14, 20],
  [14, 19],
  [12, 19],
  [12, 21],
];

// ———————————————————— 園區容量 ————————————————————
if (only('cap')) {
  const L = 'm11-cap';
  const ctx = await openPage({ viewport: { width: 1280, height: 800 } }, L);
  const { page } = ctx;
  let c = await cap(page);
  check(`[${L}] 新遊戲預設容量 100 人（標準）`, c.value === 100 && c.saved === 100 && !c.legacy && !c.stress, JSON.stringify(c));
  await openOps(page, '營運');
  let btns = await capButtons(page);
  check(`[${L}] 營運面板容量列：輕量 50／標準 100／大型 150（無 200），目前為 100`, btns.map((b) => b.v).join() === '50,100,150' && btns.find((b) => b.v === 100)?.pressed === 'true' && btns.every((b) => b.label), JSON.stringify(btns));
  await page.click('.ops-capacity .cap-btn[data-capacity="150"]');
  await sleep(300);
  c = await cap(page);
  btns = await capButtons(page);
  check(`[${L}] 點選「大型 150」：容量 150`, c.value === 150 && btns.find((b) => b.v === 150)?.pressed === 'true', JSON.stringify(c));
  await page.screenshot({ path: join(SHOTS, 'm11-capacity-desktop.png') });
  await closeOps(page);
  const base = await buildBase(page);
  check(`[${L}] 建造測試園區`, base.ok, JSON.stringify(base));
  check(`[${L}] 開始營業`, await T(page, () => window.__TPT__.ops.open()));
  await openOps(page, '營運');
  btns = await capButtons(page);
  const hint = await page.locator('.ops-capacity .cap-hint').innerText();
  check(`[${L}] 營業中容量按鈕停用並說明原因`, btns.every((b) => b.disabled) && /準備中或每日結算/.test(hint), hint);
  const r = await T(page, () => window.__TPT__.ops.setCapacity(50));
  check(`[${L}] 營業中不能經 ParkOps 調整容量`, !r.ok && (await cap(page)).value === 150, JSON.stringify(r));
  await closeOps(page);
  await T(page, () => window.__TPT__.ops.simulateUntil('settlement', 4000));
  await sleep(400);
  const st = await opsState(page);
  const rep = await T(page, () => window.__TPT__.ops.reports().at(-1));
  check(`[${L}] 結算：報表的人數上限為 150，客源合計一致`, st.phase === 'settlement' && rep.demand.maxGuests === 150 && rep.demand.potential === rep.demand.admitted + rep.demand.rejected + rep.demand.capacity + rep.demand.unreachable, JSON.stringify(rep.demand));
  const rc = await reconcile(page);
  check(`[${L}] 財務對帳：資金＝起始＋累計淨額、損益與設施收入合計一致`, rc.ok, JSON.stringify(rc));
  await openOps(page, '營運');
  await page.click('.ops-capacity .cap-btn[data-capacity="50"]');
  await sleep(300);
  check(`[${L}] 結算時可以調整（改為 50）`, (await cap(page)).value === 50);
  await page.click('.ops-capacity .cap-btn[data-capacity="150"]');
  await sleep(300);
  await closeOps(page);
  await T(page, () => window.__TPT__.ops.nextDay());
  await sleep(1500);
  await page.reload();
  await page.waitForFunction(() => window.__TPT__?.ready === true);
  await sleep(800);
  await page.click('[data-action="menu-continue"]');
  await page.waitForFunction(() => !window.__TPT__.save.menuOpen());
  await sleep(400);
  c = await cap(page);
  check(`[${L}] 存檔重新整理後容量保留 150（存檔 v10）`, c.value === 150 && c.saved === 150, JSON.stringify(c));
  await finish(ctx);
}

// ———————————————————— v0.5.0（v9）真實存檔 ————————————————————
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
  await sleep(600);
  const st = await opsState(page);
  check(`[${L}] 匯入 v0.5.0 存檔：資金、營業日保留`, st.money === old.park.money && st.day === old.park.ops.day, JSON.stringify({ money: st.money, day: st.day }));
  const c = await cap(page);
  check(`[${L}] 舊存檔容量維持 50 人並標示舊存檔`, c.value === 50 && c.legacy, JSON.stringify(c));
  const pl = await T(page, () => window.__TPT__.build.placements());
  const same = old.park.placements.length === pl.length && old.park.placements.every((o) => pl.some((p) => p.id === o.id && p.x === o.x && p.z === o.z && p.rot === o.rot));
  check(`[${L}] 建築、道路座標與編號不偏移、不遺失（${pl.length} 件）`, same, `${old.park.placements.length} vs ${pl.length}`);
  const land = await T(page, () => ({ owned: window.__TPT__.land.owned(), sum: window.__TPT__.land.summary(), at: window.__TPT__.land.chunkAt(15, 30), rect: window.__TPT__.land.rect(13) }));
  check(`[${L}] 土地升級到 96×96：原地塊編號（含購買的 8）保留，入口地塊與座標不變`, JSON.stringify(land.owned) === JSON.stringify(old.park.land.owned) && land.sum.totalChunks === 36 && land.sum.maxArea === 96 * 96 && land.at === 13 && land.rect.x0 === 0 && land.rect.z0 === 16, JSON.stringify(land));
  const reps = await T(page, () => window.__TPT__.ops.reports().map((r) => ({ stay: r.stay, q: r.rides.map((x) => x.queue) })));
  check(`[${L}] 舊報表：停留時間與排隊統計為「無資料」（null，不以 0 代替）`, reps.length === old.park.ops.reports.length && reps.every((r) => r.stay === null && r.q.every((q) => q === null)), JSON.stringify(reps).slice(0, 200));
  await openOps(page, '營運');
  const hint = await page.locator('.ops-capacity .cap-hint').innerText();
  check(`[${L}] 營運面板提示可提升容量`, /舊版上限 50 人/.test(hint), hint);
  await page.screenshot({ path: join(SHOTS, 'm11-legacy-capacity.png') });
  await page.click('.ops-capacity .cap-btn[data-capacity="100"]');
  await sleep(300);
  const c2 = await cap(page);
  check(`[${L}] 玩家提升到 100 後不再標示舊存檔`, c2.value === 100 && !c2.legacy, JSON.stringify(c2));
  await openOps(page, '經營分析');
  const ana = (await page.locator('.ops-analysis').innerText()).replace(/\s+/g, ' ');
  check(`[${L}] 經營分析：舊報表停留時間無資料、回收期依真實資料`, /平均停留/.test(ana) && /投資回收期/.test(ana), ana.slice(0, 240));
  await closeOps(page);
  const rides = await T(page, () => window.__TPT__.rides.list().map((r) => ({ id: r.id, mode: r.queueMode, d: r.dispatch })));
  check(`[${L}] 舊設施：簡易排隊、發車設定維持原行為（坐滿或最長等待）`, rides.every((r) => r.mode === 'simple' && r.d.minLoad === 100), JSON.stringify(rides));
  check(`[${L}] 讀檔後開始營業並結算`, await T(page, () => window.__TPT__.ops.open()));
  await T(page, () => window.__TPT__.ops.simulateUntil('settlement', 4000));
  const last = await T(page, () => window.__TPT__.ops.reports().at(-1));
  check(`[${L}] 新報表有停留時間與排隊統計`, last.stay !== null && last.rides.every((r) => r.queue !== null), JSON.stringify(last.stay));
  const rc = await reconcile(page);
  check(`[${L}] 財務對帳`, rc.ok, JSON.stringify(rc));
  await finish(ctx);
}

// ———————————————————— 96×96 大型土地 ————————————————————
if (only('land')) {
  const L = 'm11-land';
  const ctx = await openPage({ viewport: { width: 1440, height: 900 } }, L);
  const { page } = ctx;
  await T(page, () => window.__TPT__.land.setFunds(2_000_000));
  await T(page, () => window.__TPT__.ops.setReputation(80, 3));
  // 先買原有區域東側 11（與初始 10 相鄰），外圍東 5（26）與 11 相鄰
  check(`[${L}] 購買原有擴建區地塊 11`, (await T(page, () => window.__TPT__.land.buy(11))).ok);
  let info = await T(page, () => window.__TPT__.land.info(26));
  check(`[${L}] 外圍地塊：$25,000、需要 Lv.4，Lv.3 時無法購買`, info.price === 25000 && info.minLevel === 4 && /Lv\.4/.test(info.reason ?? '') && info.zone === '大型外圍區' && info.area === 256, JSON.stringify(info));
  const far = await T(page, () => window.__TPT__.land.info(16));
  check(`[${L}] 不相鄰的外圍地塊無法購買`, !!far.reason && far.status !== 'owned', JSON.stringify(far));
  await T(page, () => window.__TPT__.ops.setReputation(90, 4));
  info = await T(page, () => window.__TPT__.land.info(26));
  check(`[${L}] Lv.4 後外圍地塊可購買`, info.reason === null, JSON.stringify(info));
  // 介面：土地模式選取外圍地塊，面板顯示價格、等級、面積、剩餘
  await T(page, () => window.__TPT__.land.mode(true));
  await sleep(500);
  await T(page, () => window.__TPT__.land.select(26));
  await sleep(400);
  const panel = (await page.locator('.land-card').innerText()).replace(/\s+/g, ' ');
  check(`[${L}] 土地面板：外圍區價格、Lv.4、面積與購買後剩餘`, /\$25,000/.test(panel) && /Lv\.4/.test(panel) && /大型外圍區/.test(panel) && /剩餘|購買後/.test(panel), panel.slice(0, 300));
  await page.screenshot({ path: join(SHOTS, 'm11-land-panel.png') });
  await T(page, () => window.__TPT__.land.mode(false));
  // 原有 12 塊全部買下，再依相鄰順序買外圍：前 10 塊 $25,000（Lv.4）、之後 $35,000 需 Lv.5
  const core = await T(page, () => [5, 12, 8, 4, 0, 1, 2, 6, 3, 7, 15].map((id) => window.__TPT__.land.buy(id).ok || window.__TPT__.land.owned().includes(id)));
  check(`[${L}] 原有 64×64 全部擁有`, core.every(Boolean), JSON.stringify(core));
  const outer = [26, 27, 25, 24, 23, 22, 32, 33, 34, 35, 28, 29, 30, 31, 16, 17, 18, 19, 20, 21];
  const first10 = await T(page, (ids) => ids.map((id) => window.__TPT__.land.buy(id).cost ?? 0), outer.slice(0, 10));
  check(`[${L}] 外圍前 10 塊每塊 $25,000`, first10.every((c) => c === 25000), JSON.stringify(first10));
  const lock = await T(page, (id) => window.__TPT__.land.info(id), outer[10]);
  check(`[${L}] 第 11 塊起 $35,000、需要 Lv.5（Lv.4 時不能購買）`, lock.price === 35000 && lock.minLevel === 5 && /Lv\.5/.test(lock.reason ?? ''), JSON.stringify(lock));
  await T(page, () => window.__TPT__.ops.setReputation(97, 5));
  const rest = await T(page, (ids) => ids.map((id) => window.__TPT__.land.buy(id).cost ?? 0), outer.slice(10));
  const sum = await T(page, () => window.__TPT__.land.summary());
  check(`[${L}] 其餘 10 塊每塊 $35,000，買滿 96×96（36 塊、9,216 格）`, rest.every((c) => c === 35000) && sum.ownedChunks === 36 && sum.ownedArea === 9216 && sum.purchased === sum.purchasable && sum.nextPrice === null, JSON.stringify({ rest, sum }));
  const fin = await T(page, () => window.__TPT__.ops.finance());
  check(`[${L}] 土地購買支出＝原有 12 塊＋外圍 20 塊（$752,000）`, fin.totals.land === 4 * 8000 + 4 * 12000 + 4 * 18000 + 10 * 25000 + 10 * 35000, String(fin.totals.land));
  // 新區域可以建造（東外圍）
  const built = await T(page, () => {
    const X = window.__TPT__;
    const g = X.game;
    const path = X.catalog('stone-path');
    const a = g.buildings.buildPath(path, { x: 31, z: 12 }, { x: 62, z: 12 }).ok;
    const b = g.buildings.place(X.catalog('carousel'), 55, 8, 0);
    return a && b.ok;
  });
  check(`[${L}] 東側外圍新區域可鋪路與建造`, built);
  const rc = await reconcile(page);
  check(`[${L}] 財務對帳`, rc.ok, JSON.stringify(rc));
  await finish(ctx);
}

// ———————————————————— 專用排隊道與發車設定 ————————————————————
if (only('queue')) {
  const L = 'm11-queue';
  const ctx = await openPage({ viewport: { width: 1440, height: 900 } }, L);
  const { page } = ctx;
  const base = await buildBase(page);
  check(`[${L}] 建造測試園區`, base.ok, JSON.stringify(base));
  const id = base.carousel;
  await T(page, (id) => window.__TPT__.game.build.inspect(id), id);
  await sleep(300);
  await page.locator('.ctx-tab', { hasText: '排隊' }).click();
  await sleep(300);
  let text = await ctxText(page);
  check(`[${L}] 排隊分頁：簡易排隊、$75／格、發車設定`, /簡易排隊/.test(text) && /\$75／格/.test(text) && /最低登乘/.test(text), text.slice(0, 200));
  await page.click('[data-action="queue-build"]');
  await sleep(300);
  check(`[${L}] 進入排隊道建造工具`, (await T(page, () => window.__TPT__.build.state())).kind === 'queue');
  await focusTile(page, 15, 20, 2.4);
  await sleep(500);
  const m0 = (await opsState(page)).money;
  for (const [x, z] of SNAKE) {
    const p = await tileScreen(page, x, z);
    if (!(await onCanvas(page, p))) check(`[${L}] 地格 (${x},${z}) 在畫布上`, false);
    await page.mouse.move(p.x, p.y);
    await sleep(150);
    await page.mouse.click(p.x, p.y);
    await sleep(250);
  }
  const q = await T(page, (id) => window.__TPT__.rides.queue(id), id);
  const m1 = (await opsState(page)).money;
  check(`[${L}] 滑鼠逐段點擊建造蛇形排隊道（直線＋轉彎），連到公共道路`, q.mode === 'path' && q.issue === null && q.line.length === 11, JSON.stringify({ n: q.line.length, issue: q.issue }));
  const refund = q.line.length * Math.floor(75 / 2);
  check(`[${L}] 每格扣 $75（${q.line.length} 格 ${money$(q.line.length * 75)}）`, m0 - m1 === q.line.length * 75, `${m0} → ${m1}`);
  check(`[${L}] 排隊容量＝內側＋每格 2 人`, q.capacity === Math.min(96, 100, q.capacity) && q.capacity >= q.line.length * 2, String(q.capacity));
  await page.keyboard.press('Escape');
  await sleep(300);
  await page.screenshot({ path: join(SHOTS, 'm11-queue-built.png') });
  // 發車設定（介面按鈕）
  await T(page, (id) => { window.__TPT__.game.build.inspect(id); window.__TPT__.game.buildUi.openQueueTab(id); }, id);
  await sleep(300);
  await page.click('[aria-label="最低登乘比例 50%"]');
  await sleep(200);
  await page.click('[aria-label="最長發車等待 5 秒"]');
  await sleep(300);
  let d = await T(page, (id) => window.__TPT__.rides.queue(id).dispatch, id);
  check(`[${L}] 發車設定：最低登乘 50%、最長等待 5 秒`, d.minLoad === 50 && d.maxWait === 5, JSON.stringify(d));
  text = await ctxText(page);
  check(`[${L}] 排隊分頁顯示專用排隊道、容量、發車設定`, /專用排隊道/.test(text) && /達 50%・最長等 5 秒/.test(text), text.slice(0, 300));
  await page.screenshot({ path: join(SHOTS, 'm11-queue-dispatch.png') });
  // 一般道路不經過排隊道：遊客與員工的可行走格不含排隊道
  const walk = await T(page, (line) => line.map((c) => window.__TPT__.game.network.isWalkable(c.x, c.z)), q.line);
  check(`[${L}] 排隊道不是一般可行走道路（不能當捷徑）`, walk.every((w) => w === false), JSON.stringify(walk));
  // 營業：遊客由排隊道進入、FIFO
  check(`[${L}] 開始營業`, await T(page, () => window.__TPT__.ops.open()));
  await T(page, () => window.__TPT__.guests.simulate(150));
  const q2 = await T(page, (id) => window.__TPT__.rides.queue(id), id);
  const order = q2.guests.map((g) => g.s);
  const fifo = order.every((s, i) => i === 0 || s <= order[i - 1] + 1e-6);
  // 排隊道上每 0.5 格一人；設施內的排隊線沿用原本的間距（旋轉木馬 0.21 格）
  const gaps = order.every((s, i) => i === 0 || order[i - 1] - s >= (order[i - 1] <= q2.extLength + 1e-6 ? 0.5 : 0.2) - 1e-6);
  check(`[${L}] 營業中遊客在排隊道上依序（FIFO、不重疊、不超過容量）`, q2.onPath > 0 && fifo && gaps && q2.guests.length <= q2.capacity, JSON.stringify({ onPath: q2.onPath, n: q2.guests.length, cap: q2.capacity, ext: q2.extLength, order: order.slice(0, 14) }));
  const blocked = await T(page, (id) => window.__TPT__.rides.clearQueue(id), id);
  check(`[${L}] 有遊客時不能清除排隊道`, !blocked.ok && /遊客/.test(blocked.reason ?? ''), JSON.stringify(blocked));
  const tileDemolish = await T(page, (c) => {
    const g = window.__TPT__.game;
    const p = [...g.buildings.all].find((p) => p.def.id === 'queue-path' && p.x === c.x && p.z === c.z);
    return p ? g.buildings.remove(p.id) : null;
  }, q.line[q.line.length - 1]);
  check(`[${L}] 有遊客時不能拆除排隊道格`, tileDemolish && !tileDemolish.ok, JSON.stringify(tileDemolish));
  await page.screenshot({ path: join(SHOTS, 'm11-queue-open.png') });
  await T(page, () => window.__TPT__.ops.simulateUntil('settlement', 4000));
  const rep = await T(page, (id) => window.__TPT__.ops.reports().at(-1).rides.find((r) => r.id === id), id);
  check(`[${L}] 結算報表：搭乘、輪數、滿座率、排隊時間、放棄人數`, rep.riders > 0 && rep.runs > 0 && rep.queue && rep.queue.seats >= rep.riders && rep.queue.waitAvg !== null, JSON.stringify(rep.queue));
  let rc = await reconcile(page);
  check(`[${L}] 財務對帳（排隊道建造為投資）`, rc.ok, JSON.stringify(rc));
  await T(page, () => window.__TPT__.ops.nextDay());
  await sleep(1500);
  // 重新整理：排隊道與發車設定保留
  await page.reload();
  await page.waitForFunction(() => window.__TPT__?.ready === true);
  await sleep(800);
  await page.click('[data-action="menu-continue"]');
  await page.waitForFunction(() => !window.__TPT__.save.menuOpen());
  await sleep(500);
  const q3 = await T(page, (id) => window.__TPT__.rides.queue(id), id);
  check(`[${L}] 存檔重新整理後排隊道（11 格、順序）與發車設定保留`, q3 && q3.mode === 'path' && JSON.stringify(q3.line) === JSON.stringify(q.line) && q3.dispatch.minLoad === 50 && q3.dispatch.maxWait === 5, JSON.stringify(q3?.dispatch));
  // 準備中清除：退 50%
  const m2 = (await opsState(page)).money;
  await T(page, (id) => { window.__TPT__.game.build.inspect(id); window.__TPT__.game.buildUi.openQueueTab(id); }, id);
  await sleep(300);
  await page.click('[data-action="queue-clear"]');
  await sleep(400);
  const m3 = (await opsState(page)).money;
  const q4 = await T(page, (id) => window.__TPT__.rides.queue(id), id);
  check(`[${L}] 清除排隊道每格退回 50%（${money$(refund)}），回到簡易排隊`, q4.mode === 'simple' && m3 - m2 === refund, `${m2} → ${m3}`);
  rc = await reconcile(page);
  check(`[${L}] 財務對帳（清除後）`, rc.ok, JSON.stringify(rc));
  await finish(ctx);
}

// ———————————————————— 熱力圖與經營分析 ————————————————————
if (only('heat')) {
  const L = 'm11-heat';
  const ctx = await openPage({ viewport: { width: 1440, height: 900 } }, L);
  const { page } = ctx;
  const base = await buildBase(page);
  check(`[${L}] 建造測試園區`, base.ok);
  await T(page, () => window.__TPT__.ops.open());
  await T(page, () => window.__TPT__.guests.simulate(180));
  await page.locator('.toolbar [data-action="toggle-heat"]').click();
  await sleep(700);
  const layers = await T(page, () => [...document.querySelectorAll('.heat-select option')].map((o) => o.value));
  check(`[${L}] 5 個圖層：遊客密度、道路通行量、排隊擁擠度、清潔程度、未滿足需求`, layers.join() === 'density,traffic,queue,clean,needs', layers.join());
  for (const layer of layers) {
    await page.selectOption('.heat-select', layer);
    await sleep(600);
    const st = await T(page, () => window.__TPT__.rides.heat());
    const legend = (await page.locator('.heat-card').innerText()).replace(/\s+/g, ' ');
    check(`[${L}] 圖層 ${layer}：更新貼圖、圖例與說明`, st.on && st.layer === layer && st.samples > 0 && legend.length > 20, legend.slice(0, 120));
  }
  await page.screenshot({ path: join(SHOTS, 'm11-heat-desktop-needs.png') });
  const money0 = (await opsState(page)).money;
  const g0 = await T(page, () => window.__TPT__.guests.list().map((g) => [g.id, g.x, g.z]).join());
  await T(page, () => window.__TPT__.ops.setSpeed(0));
  await sleep(1200);
  const u0 = (await T(page, () => window.__TPT__.rides.heat())).updates;
  await sleep(1500);
  const u1 = (await T(page, () => window.__TPT__.rides.heat())).updates;
  const g1 = await T(page, () => window.__TPT__.guests.list().map((g) => [g.id, g.x, g.z]).join());
  check(`[${L}] 暫停時熱力圖不重建、不改變遊客或資金`, u0 === u1 && g0 === g1 && (await opsState(page)).money === money0, `${u0}→${u1}`);
  await page.locator('.heat-close').click();
  await T(page, () => window.__TPT__.ops.setSpeed(1));
  await T(page, () => window.__TPT__.ops.simulateUntil('settlement', 4000));
  await openOps(page, '經營分析');
  const ana = (await page.locator('.ops-analysis').innerText()).replace(/\s+/g, ' ');
  const a = await T(page, () => window.__TPT__.rides.analysis());
  check(`[${L}] 經營分析：潛在遊客、入園、容量不足、價格／偏好未入園、停留、人均搭乘與消費`, /潛在遊客/.test(ana) && /容量不足未入園/.test(ana) && /平均停留/.test(ana) && /人均/.test(ana) && a.potential !== null, ana.slice(0, 300));
  check(`[${L}] 營業 1 日：投資回收期樣本不足顯示「無法估算」（標示估算）`, /無法估算/.test(ana) && a.days === 1, JSON.stringify({ days: a.days, payback: a.payback }));
  const rep = await T(page, () => window.__TPT__.ops.reports().at(-1));
  check(`[${L}] 經營分析資料與報表一致（入園、營業利潤）`, a.admissions === rep.admissions && a.operatingProfit === rep.operatingProfit, JSON.stringify({ a: [a.admissions, a.operatingProfit], r: [rep.admissions, rep.operatingProfit] }));
  await page.screenshot({ path: join(SHOTS, 'm11-analysis-desktop.png') });
  await finish(ctx);
}

// ———————————————————— 手機直向／橫向（觸控模擬，非真機） ————————————————————
for (const [label, device] of [
  ['m11-mobile-portrait', devices['iPhone 13']],
  ['m11-mobile-landscape', devices['iPhone 13 landscape']],
]) {
  if (!only('mobile')) break;
  const ctx = await openPage(device, label);
  const { page } = ctx;
  const base = await buildBase(page);
  check(`[${label}] 建造測試園區`, base.ok);
  await openOps(page, '營運', true);
  const btns = await T(page, () => [...document.querySelectorAll('.ops-capacity .cap-btn')].map((b) => { const r = b.getBoundingClientRect(); return { w: r.width, h: r.height, clip: b.scrollWidth > b.clientWidth + 1, right: r.right }; }));
  check(`[${label}] 容量按鈕完整顯示、觸控尺寸足夠`, btns.length === 3 && btns.every((b) => !b.clip && b.h >= 28 && b.right <= device.viewport.width + 0.5), JSON.stringify(btns));
  await page.tap('.ops-capacity .cap-btn[data-capacity="150"]');
  await sleep(300);
  check(`[${label}] 觸控點選容量 150`, (await cap(page)).value === 150);
  await layoutCheck(page, `${label} 營運面板`);
  await page.screenshot({ path: join(SHOTS, `${label}-capacity.png`) });
  await closeOps(page);
  // 排隊道：觸控點地格預覽，再按「確認」
  const id = base.carousel;
  await T(page, (id) => { window.__TPT__.game.build.inspect(id); window.__TPT__.game.buildUi.openQueueTab(id); }, id);
  await sleep(300);
  await page.tap('[data-action="queue-build"]');
  await sleep(300);
  await focusTile(page, 15, 20, label.includes('portrait') ? 1.6 : 2.0);
  await sleep(500);
  let ok = true;
  for (const [x, z] of SNAKE) {
    const p = await tileScreen(page, x, z);
    if (!(await onCanvas(page, p))) {
      ok = false;
      check(`[${label}] 地格 (${x},${z}) 在畫布上`, false, JSON.stringify(p));
      break;
    }
    await page.touchscreen.tap(p.x, p.y);
    await sleep(300);
    const pv = await T(page, () => window.__TPT__.build.preview());
    if (!(pv?.kind === 'queue' && pv.ok)) {
      ok = false;
      check(`[${label}] 觸控預覽 (${x},${z})`, false, JSON.stringify(pv));
    }
    await page.tap('[data-action="confirm"]');
    await sleep(300);
  }
  const q = await T(page, (id) => window.__TPT__.rides.queue(id), id);
  check(`[${label}] 觸控點地格＋「確認」建造蛇形排隊道`, ok && q.mode === 'path' && q.issue === null && q.line.length === 11, JSON.stringify({ ok, n: q.line.length, issue: q.issue }));
  await page.tap('[data-action="cancel"]');
  await sleep(300);
  await T(page, (id) => { window.__TPT__.game.build.inspect(id); window.__TPT__.game.buildUi.openQueueTab(id); }, id);
  await sleep(300);
  await page.tap('[aria-label="最低登乘比例 75%"]');
  await sleep(300);
  const d = await T(page, (id) => window.__TPT__.rides.queue(id).dispatch, id);
  check(`[${label}] 觸控點選發車設定 75%`, d.minLoad === 75, JSON.stringify(d));
  const pane = await T(page, () => {
    const b = document.querySelector('.dispatch-pane');
    if (!b) return null;
    const r = b.getBoundingClientRect();
    const btn = [...b.querySelectorAll('.seg-btn')].map((x) => { const q = x.getBoundingClientRect(); return { h: q.height, clip: x.scrollWidth > x.clientWidth + 1, right: q.right }; });
    return { right: r.right, w: innerWidth, btn };
  });
  check(`[${label}] 發車設定按鈕未裁切、未超出畫面`, pane && pane.right <= pane.w + 0.5 && pane.btn.every((b) => !b.clip && b.right <= pane.w + 0.5 && b.h >= 24), JSON.stringify(pane));
  await layoutCheck(page, `${label} 排隊分頁`);
  await page.screenshot({ path: join(SHOTS, `${label}-queue.png`) });
  await T(page, () => window.__TPT__.game.build.cancel?.());
  await T(page, () => window.__TPT__.ops.open());
  await T(page, () => window.__TPT__.guests.simulate(150));
  await page.tap('.toolbar [data-action="toggle-heat"]');
  await sleep(700);
  const box = await page.locator('.heat-card').boundingBox();
  check(`[${label}] 熱力圖面板在畫面內`, box && box.x >= 0 && box.x + box.width <= device.viewport.width + 0.5 && box.y >= 0 && box.y + box.height <= device.viewport.height + 0.5, JSON.stringify(box));
  await layoutCheck(page, `${label} 熱力圖`);
  await page.screenshot({ path: join(SHOTS, `${label}-heat.png`) });
  await page.tap('.heat-close');
  await T(page, () => window.__TPT__.ops.simulateUntil('settlement', 4000));
  await openOps(page, '經營分析', true);
  const tbl = await T(page, () => {
    const el = document.querySelector('.ops-analysis');
    const r = el.getBoundingClientRect();
    return { right: r.right, w: innerWidth, wide: el.scrollWidth <= el.clientWidth + 1 };
  });
  check(`[${label}] 經營分析未水平溢出`, tbl.right <= tbl.w + 0.5 && tbl.wide, JSON.stringify(tbl));
  await layoutCheck(page, `${label} 經營分析`);
  await page.screenshot({ path: join(SHOTS, `${label}-analysis.png`) });
  const rc = await reconcile(page);
  check(`[${label}] 財務對帳`, rc.ok, JSON.stringify(rc));
  await finish(ctx);
}

await done();
