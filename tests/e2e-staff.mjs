/**
 * Tiny Park Tycoon — M07-A 員工、垃圾及清潔管理瀏覽器驗收測試（Playwright）。
 *
 * 桌面：建造垃圾桶與員工休息室；員工管理面板（工具列按鈕、聘僱、人數／薪資、休息室、營業中不可聘僱／解僱）；
 *   有員工的休息室不可拆除；垃圾桶與廁所資訊（容量／使用量、清潔度）；營業中垃圾產生與清潔人員工作；
 *   點選清潔人員顯示目前工作；營運面板清潔度／垃圾／滿桶／待處理工作／薪資；結算報表的員工薪資與清潔統計、對帳；
 *   下一日不重複扣薪；存檔後重新載入保留員工、垃圾桶使用量、地面垃圾與廁所清潔度。
 * 手機（觸控模擬，直向＋橫向）：員工管理面板、聘僱、垃圾桶資訊、營運面板、排版。
 *
 * 用法：node tests/e2e-staff.mjs [--skip-build]
 * 注意：此為瀏覽器模擬測試（SwiftShader 軟體渲染），不等同手機真機測試。
 */
import { devices } from 'playwright';
import { join } from 'node:path';
import { setupE2E } from './e2e-lib.mjs';

const { SHOTS, check, results, sleep, openPage, T, layoutCheck, finish, done } = await setupE2E({
  build: !process.env.E2E_SKIP_BUILD && !process.argv.includes('--skip-build'),
  port: 4328,
});
const only = (name) => !process.env.E2E_ONLY || process.env.E2E_ONLY.split(',').includes(name);

const G = (page, fn, arg) => T(page, fn, arg);
const ops = (page) => G(page, () => window.__TPT__.ops.state());
const fin = (page) => G(page, () => window.__TPT__.ops.finance());
const staffList = (page) => G(page, () => window.__TPT__.staff.list());
const cleanState = (page) => G(page, () => window.__TPT__.cleaning.state());
const ctxText = (page) => page.locator('.context-bar').innerText().then((s) => s.replace(/\s+/g, ' '));
const staffText = (page) => page.locator('.staff-card').innerText().then((s) => s.replace(/\s+/g, ' '));
const opsText = (page) => page.locator('.ops-card:not(.staff-card)').innerText().then((s) => s.replace(/\s+/g, ' '));

/** 以 API 建造測試園區（建造互動已由 e2e-build 驗證）：遊樂設施、商店、廁所、3 個垃圾桶、員工休息室 */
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
      ['bin1', 'trash-bin', 14, 19, 2],
      ['bin2', 'trash-bin', 22, 19, 2],
      ['bin3', 'trash-bin', 16, 21, 0],
      ['room', 'staff-room', 22, 20, 0],
    ]) {
      const res = g.buildings.place(def(id), x, z, r);
      ok.push(res.ok);
      ids[key] = res.placement?.id;
    }
    return { ok: ok.every(Boolean), ids, money: g.state.money };
  });
}

/** 營業並推進：新入園遊客依編號指定偏低的飽食度／口渴／如廁需求（測試注入，讓商店與廁所在短時間內有顧客） */
async function playWithNeeds(page, seconds) {
  return G(page, (seconds) => {
    const t = window.__TPT__;
    const done = (window.__needsSet ??= new Set());
    const keys = ['hunger', 'hydration', 'bladder'];
    for (let s = 0; s < seconds; s += 2) {
      for (const g of t.guests.list()) {
        if (done.has(g.id)) continue;
        done.add(g.id);
        t.guests.setNeeds(g.id, { [keys[g.id % 3]]: 15 });
      }
      t.guests.simulate(2);
    }
    return t.guests.count();
  }, seconds);
}

/** 鏡頭移到園區中央並放大（截圖用） */
async function closeUp(page, zoom = 2.6) {
  await G(page, (zoom) => {
    const g = window.__TPT__.game;
    g.rig.reset(false);
    const c = g.park.map.tileCenter(18, 20);
    g.rig.panBy(c.x - g.rig.state.targetX, c.z - g.rig.state.targetZ);
    g.rig.transformAround({ x: 0, y: 0 }, zoom, 0);
  }, zoom);
  await sleep(500);
}

/** 鏡頭對準地格座標（可為小數）並放大 */
async function closeAt(page, x, z, zoom) {
  await G(page, ([x, z, zoom]) => {
    const g = window.__TPT__.game;
    const m = g.park.map;
    g.rig.reset(false);
    g.rig.panBy(m.minX + x * m.tileSize - g.rig.state.targetX, m.minZ + z * m.tileSize - g.rig.state.targetZ);
    g.rig.transformAround({ x: 0, y: 0 }, zoom, 0);
  }, [x, z, zoom]);
  await sleep(500);
}

/** 員工面板內部：按鈕與選單不超出面板 */
async function panelInner(page, label) {
  const bad = await G(page, () => {
    const card = document.querySelector('.staff-card');
    const r = card.getBoundingClientRect();
    const out = [];
    for (const e of card.querySelectorAll('button, select, .staff-stat')) {
      if (!e.offsetParent) continue;
      const b = e.getBoundingClientRect();
      const scroller = e.closest('.table-scroll');
      const sr = scroller ? scroller.getBoundingClientRect() : r;
      // 表格可水平捲動：只檢查不超出面板垂直範圍與捲動容器
      if (!scroller && (b.left < r.left - 0.5 || b.right > r.right + 0.5)) out.push(`x:${e.className}:${e.textContent}`);
      if (scroller && sr.right > r.right + 0.5) out.push(`scroller:${e.textContent}`);
      if (e.scrollWidth > e.clientWidth + 1 && e.tagName === 'BUTTON') out.push(`clip:${e.textContent}`);
    }
    return out;
  });
  check(`[${label}] 員工面板內按鈕與選單未超出、未裁切`, bad.length === 0, bad.slice(0, 6).join(' | '));
}

// ———————————————————— 桌面 ————————————————————
if (only('desktop')) {
  const L = 'staff-desktop';
  const ctx = await openPage({ viewport: { width: 1440, height: 900 } }, L);
  const { page } = ctx;
  const built = await buildPark(page);
  check(`[${L}] 建造垃圾桶 ×3 與員工休息室（需連接道路）`, built.ok, JSON.stringify(built.ids));
  const st0 = await cleanState(page);
  check(`[${L}] 垃圾桶容量 0／20、已連接道路`, st0.bins.length === 3 && st0.bins.every((b) => b.fill === 0 && b.connected), JSON.stringify(st0.bins));

  // —— 員工管理面板 ——
  await page.click('[data-action="open-staff"]');
  await sleep(200);
  check(`[${L}] 工具列「員工」開啟員工管理`, await G(page, () => window.__TPT__.staff.panelOpen()));
  let txt = await staffText(page);
  check(`[${L}] 尚未聘僱時顯示提示與每日薪資 $100`, txt.includes('尚未聘僱員工') && txt.includes('$100／日') && txt.includes('0／20'), txt.slice(0, 200));
  const money0 = (await ops(page)).money;
  await page.click('[data-action="staff-hire"]');
  await sleep(100);
  await page.click('[data-action="staff-hire"]');
  await sleep(250);
  txt = await staffText(page);
  const list0 = await staffList(page);
  check(`[${L}] 聘僱 2 名清潔人員（隸屬休息室）`, list0.length === 2 && list0.every((s) => s.roomId === built.ids.room), JSON.stringify(list0));
  check(`[${L}] 聘僱不立即扣款（薪資在結算時扣除）`, (await ops(page)).money === money0);
  check(`[${L}] 面板顯示人數 2／20、每日薪資 $200、休息室 2／4`, txt.includes('2／20') && txt.includes('$200') && txt.includes('2／4'), txt.slice(0, 300));
  await panelInner(page, L);
  await layoutCheck(page, `${L} 員工面板`);
  await page.screenshot({ path: join(SHOTS, 'staff-panel-desktop.png') });
  await page.click('.staff-card .ops-close');

  // —— 有員工隸屬的休息室不可拆除 ——
  await G(page, (id) => window.__TPT__.game.build.inspect(id), built.ids.room);
  await sleep(150);
  txt = await ctxText(page);
  check(`[${L}] 休息室資訊：員工 2／4、已連接道路`, txt.includes('員工 2／4') && txt.includes('已連接'), txt);
  await page.click('.ctx-btn[data-action="demolish"]');
  await sleep(200);
  const toast = await page.locator('.build-toast').innerText().catch(() => '');
  check(`[${L}] 休息室仍有員工：拒絕拆除並說明原因`, (await G(page, (id) => !!window.__TPT__.game.buildings.get(id), built.ids.room)) && toast.includes('仍有 2 名員工'), toast);
  await G(page, () => window.__TPT__.game.build.cancel());

  // —— 營業：垃圾產生、清潔人員工作 ——
  await G(page, () => window.__TPT__.ops.open());
  check(`[${L}] 營業中：員工出勤、不可聘僱`, (await G(page, () => window.__TPT__.staff.hireBlocked())) === '只能在準備中或結算時聘僱員工' && (await staffList(page)).every((s) => s.onDuty));
  await playWithNeeds(page, 150);
  const st1 = await cleanState(page);
  const list1 = await staffList(page);
  check(`[${L}] 購買餐飲後產生垃圾（投入垃圾桶或掉在道路）`, st1.today.litterGenerated > 0 && st1.today.litterBinned + st1.today.litterDropped <= st1.today.litterGenerated, JSON.stringify(st1.today));
  check(`[${L}] 清潔人員完成工作`, list1.reduce((a, s) => a + s.jobsToday, 0) > 0, JSON.stringify(list1.map((s) => [s.state, s.jobsToday])));
  check(`[${L}] 場景繪製 2 名清潔人員`, (await G(page, () => window.__TPT__.staff.drawn())) === 2);
  // 注入地面垃圾與滿桶，確認視圖與面板反映
  await G(page, ([b]) => {
    window.__TPT__.cleaning.drop(10, 18, 3);
    window.__TPT__.cleaning.setBinFill(b, 20);
  }, [built.ids.bin2]);
  await sleep(200);
  const st2 = await cleanState(page);
  check(`[${L}] 地面垃圾與滿桶有顯示（合併繪製）`, st2.drawnLitter >= Math.min(st2.litter, 3) && st2.fullBins >= 1, JSON.stringify({ litter: st2.litter, drawn: st2.drawnLitter, full: st2.fullBins }));
  await closeUp(page);
  await page.screenshot({ path: join(SHOTS, 'staff-park-desktop.png') });

  // —— 點選清潔人員：顯示目前工作 ——
  let picked = false;
  for (let tries = 0; tries < 12 && !picked; tries++) {
    const s = (await staffList(page)).find((m) => m.onDuty);
    const p = s && (await G(page, (id) => window.__TPT__.staff.screen(id), s.id));
    if (p && p.x > 0 && p.y > 0 && p.x < 1440 && p.y < 760) {
      const onCanvas = await G(page, (p) => document.elementFromPoint(p.x, p.y)?.classList.contains('game-canvas') ?? false, p);
      if (onCanvas) {
        await page.mouse.click(p.x, p.y);
        await sleep(250);
        picked = (await G(page, () => window.__TPT__.staff.selected())) !== null;
      }
    }
    if (!picked) await G(page, () => window.__TPT__.guests.simulate(1));
  }
  txt = await ctxText(page);
  check(`[${L}] 點選清潔人員：情境列顯示狀態、目前工作、休息室與今日完成`, picked && txt.includes('清潔人員 #') && txt.includes('目前工作') && txt.includes('今日完成') && txt.includes('員工休息室'), txt);
  await page.screenshot({ path: join(SHOTS, 'staff-selected-desktop.png') });
  // 近景：暫停後對準工作中的清潔人員（制服、掃帚、選取光圈、地面垃圾）
  await G(page, () => window.__TPT__.ops.setSpeed(0));
  const sel = (await staffList(page)).find((m) => m.onDuty);
  const selId = await G(page, () => window.__TPT__.staff.selected());
  const me = (await staffList(page)).find((m) => m.id === selId) ?? sel;
  await closeAt(page, me.x, me.z, 5);
  await page.screenshot({ path: join(SHOTS, 'staff-closeup-desktop.png') });
  await G(page, () => window.__TPT__.ops.setSpeed(1));
  await G(page, () => window.__TPT__.staff.select(null));

  // —— 垃圾桶與廁所資訊 ——
  await G(page, (id) => window.__TPT__.game.build.inspect(id), built.ids.bin2);
  await sleep(250);
  txt = await ctxText(page);
  check(`[${L}] 垃圾桶資訊：使用量／容量與已滿提示`, txt.includes('使用量') && /\d+／20/.test(txt) && (txt.includes('已滿') || txt.includes('員工')), txt);
  await page.screenshot({ path: join(SHOTS, 'staff-bin-desktop.png') });
  await G(page, (id) => window.__TPT__.cleaning.setRestroomClean(id, 15), built.ids.restroom);
  await G(page, (id) => window.__TPT__.game.build.inspect(id), built.ids.restroom);
  await sleep(250);
  txt = await ctxText(page);
  check(`[${L}] 廁所資訊：清潔度與嚴重髒污提示`, txt.includes('清潔度') && (txt.includes('嚴重髒污') || txt.includes('清潔中') || txt.includes('前往清潔')), txt);
  await page.screenshot({ path: join(SHOTS, 'staff-restroom-desktop.png') });
  await G(page, () => window.__TPT__.game.build.cancel());

  // —— 營運面板：清潔摘要 ——
  await page.click('.ops-btn');
  await sleep(250);
  txt = await opsText(page);
  check(`[${L}] 營運面板：園區清潔度、地面垃圾、已滿垃圾桶、待處理工作、員工薪資`, ['園區清潔度', '地面垃圾', '已滿垃圾桶', '待處理清潔工作', '員工薪資', '結算時扣除 $200'].every((k) => txt.includes(k)), txt.slice(-500));
  await G(page, () => document.querySelector('.ops-card:not(.staff-card) .ops-body').scrollTo(0, 1e6));
  await sleep(150);
  await page.screenshot({ path: join(SHOTS, 'staff-ops-desktop.png') });
  await page.click('.ops-card .ops-close');

  // —— 員工面板（營業中只能查看） ——
  await page.click('[data-action="open-staff"]');
  await sleep(200);
  check(`[${L}] 營業中：聘僱與解僱停用`, (await page.locator('[data-action="staff-hire"]').isDisabled()) && (await page.locator('[data-action="staff-fire"]').first().isDisabled()));
  await page.screenshot({ path: join(SHOTS, 'staff-panel-open-desktop.png') });
  await page.click('.staff-card .ops-close');

  // —— 結算：薪資一次、報表與對帳 ——
  await G(page, () => window.__TPT__.ops.simulateUntil('settlement', 4000));
  await sleep(400);
  const f1 = await fin(page);
  const rep = (await G(page, () => window.__TPT__.ops.reports())).at(-1);
  check(`[${L}] 結算扣除員工薪資 $200（1 筆）`, f1.totals['staff-wage'] === 200 && f1.counts['staff-wage'] === 1, JSON.stringify([f1.totals['staff-wage'], f1.counts['staff-wage']]));
  check(
    `[${L}] 報表對帳：營業成本＝設施營運成本＋維護費＋餐飲商品成本＋員工薪資`,
    rep.wages === 200 && rep.staffCount === 2 && rep.operatingCost === rep.rideCosts + rep.maintenance + rep.foodCost + rep.wages && rep.operatingProfit === rep.operatingRevenue - rep.operatingCost && rep.endMoney === rep.startMoney + rep.netChange,
    JSON.stringify({ w: rep.wages, oc: rep.operatingCost, rc: rep.rideCosts, m: rep.maintenance, fc: rep.foodCost }),
  );
  check(`[${L}] 閉園：員工離開場景、名單保留`, (await staffList(page)).every((s) => !s.onDuty) && (await staffList(page)).length === 2 && (await G(page, () => window.__TPT__.staff.drawn())) === 0);
  txt = await opsText(page);
  check(`[${L}] 結算報表：員工薪資列與「清潔與員工」區塊`, txt.includes('員工薪資') && txt.includes('清潔與員工') && txt.includes('產生垃圾') && txt.includes('清潔廁所') && txt.includes('平均清潔度'), txt.slice(0, 400));
  await G(page, () => {
    const h = [...document.querySelectorAll('.ops-report h3')].find((e) => e.textContent.includes('清潔與員工'));
    h?.scrollIntoView({ block: 'start' });
  });
  await sleep(150);
  await page.screenshot({ path: join(SHOTS, 'staff-report-desktop.png') });
  // 結算時可管理
  check(`[${L}] 結算時可聘僱`, (await G(page, () => window.__TPT__.staff.hireBlocked())) === null);

  // —— 下一日：不重複扣薪；存檔與重新載入 ——
  await page.click('[data-action="next-day"]');
  await sleep(500);
  const f2 = await fin(page);
  check(`[${L}] 進入下一日不重複扣薪`, f2.counts['staff-wage'] === 1 && (await ops(page)).day === 2);
  const before = await cleanState(page);
  const savedOk = await page
    .waitForFunction(() => {
      const s = window.__TPT__.save.status();
      return !s.pending && !s.dirty;
    }, null, { timeout: 6000 })
    .then(() => true)
    .catch(() => false);
  check(`[${L}] 下一日自動存檔`, savedOk);
  const raw = JSON.parse(await G(page, () => window.__TPT__.save.raw('main')));
  check(`[${L}] 存檔 v2：員工、垃圾桶、地面垃圾、廁所清潔度、已扣薪日`, raw.version === 2 && raw.park.staff.members.length === 2 && raw.park.bins.length === 3 && Array.isArray(raw.park.litter.items) && raw.park.ops.wagesPaidDay === 1, JSON.stringify({ v: raw.version, staff: raw.park.staff, bins: raw.park.bins, w: raw.park.ops.wagesPaidDay }));
  await page.reload();
  await page.waitForFunction(() => window.__TPT__?.ready === true, null, { timeout: 30000 });
  await sleep(800);
  await page.click('[data-action="menu-continue"]');
  await page.waitForFunction(() => !window.__TPT__.save.menuOpen());
  await sleep(300);
  const after = await cleanState(page);
  const list2 = await staffList(page);
  check(`[${L}] 重新載入：員工名單、垃圾桶使用量、地面垃圾、廁所清潔度保留`, list2.length === 2 && JSON.stringify(after.bins.map((b) => b.fill)) === JSON.stringify(before.bins.map((b) => b.fill)) && after.litter === before.litter && JSON.stringify(after.restrooms.map((r) => r.clean)) === JSON.stringify(before.restrooms.map((r) => r.clean)), JSON.stringify({ before: [before.bins.map((b) => b.fill), before.litter, before.restrooms], after: [after.bins.map((b) => b.fill), after.litter, after.restrooms] }));
  const f3 = await fin(page);
  check(`[${L}] 重新載入後不重複扣薪`, f3.totals['staff-wage'] === 200 && f3.counts['staff-wage'] === 1, JSON.stringify(f3.totals));
  // 解僱與休息室拆除
  await page.click('[data-action="open-staff"]');
  await sleep(200);
  await page.locator('[data-action="staff-fire"]').first().click();
  await sleep(200);
  await page.locator('[data-action="staff-fire"]').first().click();
  await sleep(200);
  check(`[${L}] 解僱員工後名單為空`, (await staffList(page)).length === 0 && (await staffText(page)).includes('尚未聘僱員工'));
  await page.click('.staff-card .ops-close');
  const removed = await G(page, (id) => window.__TPT__.game.buildings.remove(id).ok, built.ids.room);
  check(`[${L}] 沒有員工隸屬後可拆除休息室`, removed === true);
  await finish(ctx);
}

// ———————————————————— 效能（20 名清潔人員＋300 件垃圾） ————————————————————
if (only('perf')) {
  const L = 'staff-perf';
  const ctx = await openPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 }, L);
  const { page } = ctx;
  const built = await buildPark(page);
  const extra = await G(page, () => {
    const g = window.__TPT__.game;
    g.build.selectFacility('staff-room');
    const d = g.build.state.def;
    g.build.cancel();
    return [[7, 19, 2], [13, 24, 3], [19, 23, 2], [25, 18, 1]].map(([x, z, r]) => g.buildings.place(d, x, z, r).ok);
  });
  check(`[${L}] 建造 5 座員工休息室`, built.ok && extra.every(Boolean));
  const measure = async (label) => {
    await sleep(2500);
    const perf = await G(page, () => window.__TPT__.perf());
    const st = await cleanState(page);
    const drawn = await G(page, () => window.__TPT__.staff.drawn());
    const guests = await G(page, () => window.__TPT__.guests.count());
    results.push(`ℹ ${label}：遊客 ${guests}、清潔人員 ${drawn}、地面垃圾 ${st.litter}（繪製 ${st.drawnLitter} 件）：FPS ${perf.fps.toFixed(1)}，Frame ${perf.frameMs.toFixed(0)} ms，Draw Calls ${perf.drawCalls}，Triangles ${perf.triangles.toLocaleString('en-US')}`);
    return perf;
  };
  // 基準：營業中約 50 名遊客、沒有員工與垃圾
  await G(page, () => {
    const t = window.__TPT__;
    t.ops.open();
    t.cleaning.state();
    for (let i = 0; i < 200 && t.game.guests.count < 50; i++) {
      t.game.guests.spawnNow();
      t.game.guests.simulate(0.35);
    }
    for (const l of [...t.game.guests.cleaning.litter]) t.game.guests.cleaning.remove(l.id);
    t.ops.setSpeed(0);
  });
  const p0 = await measure('基準（無員工、無垃圾）');
  // 20 名清潔人員（結算後聘僱，下一日出勤）＋300 件垃圾
  await G(page, () => {
    const t = window.__TPT__;
    t.ops.simulateUntil('settlement', 4000);
    for (let i = 0; i < 20; i++) t.staff.hire();
    t.ops.nextDay();
    t.ops.open();
    for (let i = 0; i < 200 && t.game.guests.count < 50; i++) {
      t.game.guests.spawnNow();
      t.game.guests.simulate(0.35);
    }
    const m = t.game.park.map;
    const walk = [];
    for (let i = 0; i < m.width * m.depth; i++) if (t.game.guests.pathfinder.isWalkableIndex(i)) walk.push(i);
    for (let i = 0; i < 300; i++) t.game.guests.cleaning.drop(walk[(i * 7) % walk.length]);
    t.ops.setSpeed(1);
  });
  const p1 = await measure('20 名清潔人員＋300 件垃圾（1×）');
  check(`[${L}] 20 名清潔人員全部出勤並繪製`, (await G(page, () => window.__TPT__.staff.drawn())) === 20);
  check(`[${L}] 增加的 Draw Calls ≤ 12（員工 6 個 InstancedMesh＋垃圾 1 個，含陰影）`, p1.drawCalls - p0.drawCalls <= 12, `${p0.drawCalls} → ${p1.drawCalls}`);
  await page.screenshot({ path: join(SHOTS, 'staff-perf-desktop.png') });
  await finish(ctx);
}

// ———————————————————— 手機（觸控模擬） ————————————————————
for (const [name, dev] of [
  ['portrait', devices['iPhone 13']],
  ['landscape', devices['iPhone 13 landscape']],
]) {
  if (!only(name)) continue;
  const L = `staff-mobile-${name}`;
  const ctx = await openPage({ ...dev }, L);
  const { page } = ctx;
  const built = await buildPark(page);
  check(`[${L}] 建造測試園區`, built.ok);
  await page.tap('[data-action="open-staff"]');
  await sleep(250);
  await page.tap('[data-action="staff-hire"]');
  await sleep(250);
  const txt = await staffText(page);
  check(`[${L}] 觸控聘僱清潔人員`, (await staffList(page)).length === 1 && txt.includes('1／20'), txt.slice(0, 200));
  await panelInner(page, L);
  await layoutCheck(page, `${L} 員工面板`);
  await page.screenshot({ path: join(SHOTS, `staff-panel-mobile-${name}.png`) });
  await page.tap('.staff-card .ops-close');
  await G(page, () => window.__TPT__.ops.open());
  await playWithNeeds(page, 90);
  await G(page, (b) => window.__TPT__.cleaning.setBinFill(b, 20), built.ids.bin1);
  await G(page, (id) => window.__TPT__.game.build.inspect(id), built.ids.bin1);
  await sleep(300);
  const c = await ctxText(page);
  check(`[${L}] 垃圾桶資訊（使用量）`, c.includes('使用量') && /\d+／20/.test(c), c);
  await layoutCheck(page, `${L} 垃圾桶資訊`);
  await page.screenshot({ path: join(SHOTS, `staff-bin-mobile-${name}.png`) });
  await G(page, () => window.__TPT__.game.build.cancel());
  await page.tap('.ops-btn');
  await sleep(300);
  await G(page, () => document.querySelector('.ops-card:not(.staff-card) .ops-body').scrollTo(0, 1e6));
  await sleep(150);
  await layoutCheck(page, `${L} 營運面板`);
  await page.screenshot({ path: join(SHOTS, `staff-ops-mobile-${name}.png`) });
  await finish(ctx);
}

console.log(results.length ? '' : 'no tests');
await done();
