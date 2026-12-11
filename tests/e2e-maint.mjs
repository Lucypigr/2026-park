/**
 * Tiny Park Tycoon — M07-B 設施耐久度、故障、保養及維修技師瀏覽器驗收測試（Playwright）。
 *
 * 桌面：設施資訊的耐久度量條與狀態；安排／取消保養；沒有技師時運轉後故障（不接受遊客、排隊未付款遊客離開、
 *   切換開放不能解除故障、故障跨日）；員工面板聘僱維修技師；技師沿道路前往、暫停登乘、維修（不能移動／拆除）、
 *   完成扣費一次並恢復 100%、恢復營運；故障／維修圖示；營運面板設施維修；結算報表保養與維修、對帳；存檔 v3 與重新載入。
 * 手機（觸控模擬，直向＋橫向）：聘僱維修技師、設施維修中資訊面板、營運面板排版。
 * 效能：50 名遊客＋清潔人員＋維修技師的模擬耗時、Draw Calls、三角形與 FPS。
 *
 * 用法：node tests/e2e-maint.mjs [--skip-build]
 * 注意：此為瀏覽器模擬測試（SwiftShader 軟體渲染），不等同手機真機測試。
 */
import { devices } from 'playwright';
import { join } from 'node:path';
import { setupE2E } from './e2e-lib.mjs';

const { SHOTS, check, results, sleep, openPage, T, layoutCheck, finish, done } = await setupE2E({
  build: !process.env.E2E_SKIP_BUILD && !process.argv.includes('--skip-build'),
  port: 4329,
});
const only = (name) => !process.env.E2E_ONLY || process.env.E2E_ONLY.split(',').includes(name);

const G = (page, fn, arg) => T(page, fn, arg);
const fin = (page) => G(page, () => window.__TPT__.ops.finance());
const rides = (page) => G(page, () => window.__TPT__.rides.list());
const ride = async (page, id) => (await rides(page)).find((r) => r.id === id);
const staffList = (page) => G(page, () => window.__TPT__.staff.list());
const ctxText = (page) => page.locator('.context-bar').innerText().then((s) => s.replace(/\s+/g, ' '));
const staffText = (page) => page.locator('.staff-card').innerText().then((s) => s.replace(/\s+/g, ' '));
const opsText = (page) => page.locator('.ops-card').innerText().then((s) => s.replace(/\s+/g, ' '));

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
      ['ship', 'pirate-ship', 20, 15, 0],
      ['burger', 'burger-shop', 12, 19, 2],
      ['drink', 'drink-shop', 17, 19, 2],
      ['restroom', 'restroom', 20, 20, 0],
      ['bin1', 'trash-bin', 14, 19, 2],
      ['room', 'staff-room', 22, 20, 0],
    ]) {
      const res = g.buildings.place(def(id), x, z, r);
      ok.push(res.ok);
      ids[key] = res.placement?.id;
    }
    return { ok: ok.every(Boolean), ids, money: g.state.money };
  });
}

/** 推進直到條件成立（每次 1 秒模擬時間；cond 在頁面內以 ride 列表判斷） */
async function simUntil(page, id, condSrc, max = 400) {
  return G(page, ([id, condSrc, max]) => {
    const t = window.__TPT__;
    const cond = new Function('r', 'staff', `return (${condSrc});`);
    for (let s = 0; s < max; s++) {
      const r = t.rides.list().find((x) => x.id === id);
      if (cond(r, t.staff.list())) return { ok: true, s, r };
      t.ops.simulate(1);
    }
    return { ok: false, s: max, r: t.rides.list().find((x) => x.id === id) };
  }, [id, condSrc, max]);
}

/** 鏡頭對準地格座標並放大 */
async function closeAt(page, x, z, zoom) {
  await G(page, ([x, z, zoom]) => {
    const g = window.__TPT__.game;
    const m = g.park.map;
    g.rig.reset(false);
    g.rig.panBy((m.originX ?? m.minX) + x * m.tileSize - g.rig.state.targetX, (m.originZ ?? m.minZ) + z * m.tileSize - g.rig.state.targetZ);
    g.rig.transformAround({ x: 0, y: 0 }, zoom, 0);
  }, [x, z, zoom]);
  await sleep(500);
}

async function inspect(page, id) {
  await G(page, (id) => window.__TPT__.game.build.inspect(id), id);
  await sleep(250);
}

// ———————————————————— 桌面 ————————————————————
if (only('desktop')) {
  const L = 'maint-desktop';
  const ctx = await openPage({ viewport: { width: 1440, height: 900 } }, L);
  const { page } = ctx;
  const built = await buildPark(page);
  const { ship, wheel, carousel, room } = built.ids;
  check(`[${L}] 建造測試園區（三種設施、休息室）`, built.ok, JSON.stringify(built.ids));

  // —— 新設施耐久度 100%、資訊面板 ——
  const r0 = await rides(page);
  check(`[${L}] 新設施耐久度 100%、未故障`, r0.length === 3 && r0.every((r) => r.durability === 100 && !r.broken && !r.service), JSON.stringify(r0.map((r) => [r.model, r.durability])));
  await inspect(page, carousel);
  let txt = await ctxText(page);
  check(`[${L}] 設施資訊：耐久度 100%・正常、保養費 $25`, txt.includes('耐久度') && txt.includes('100%・正常') && txt.includes('正常・保養費 $25'), txt);
  check(`[${L}] 耐久度 100% 時「安排保養」停用`, await page.locator('.ctx-btn[data-action="ride-maint"]').isDisabled());
  check(`[${L}] 耐久度量條`, (await page.locator('.context-bar .d-meter').count()) > 0);
  await page.screenshot({ path: join(SHOTS, 'maint-ride-normal-desktop.png') });

  // —— 安排／取消保養 ——
  await G(page, ([w]) => window.__TPT__.rides.setCondition(w, 55), [wheel]);
  await inspect(page, wheel);
  txt = await ctxText(page);
  check(`[${L}] 耐久度 55%：顯示建議保養、待保養與保養費 $40`, txt.includes('55%・建議保養') && txt.includes('待保養・保養費 $40'), txt);
  await page.click('.ctx-btn[data-action="ride-maint"]');
  await sleep(250);
  check(`[${L}] 安排保養`, (await ride(page, wheel)).maintRequested === true);
  txt = await ctxText(page);
  check(`[${L}] 安排後顯示「已安排」與「取消保養」按鈕`, txt.includes('（已安排）') && (await page.locator('.ctx-btn[data-action="ride-maint-cancel"]').count()) === 1, txt);
  await page.click('.ctx-btn[data-action="ride-maint-cancel"]');
  await sleep(250);
  check(`[${L}] 取消保養`, (await ride(page, wheel)).maintRequested === false);
  await page.click('.ctx-btn[data-action="ride-maint"]');
  await sleep(250);
  await G(page, () => window.__TPT__.game.build.cancel());

  // —— 沒有維修技師：運轉後故障 ——
  await G(page, ([s]) => window.__TPT__.rides.setCondition(s, 22), [ship]);
  await G(page, () => window.__TPT__.ops.open());
  const fare0 = await G(page, () => window.__TPT__.rides.ledger());
  const br = await simUntil(page, ship, 'r.broken', 400);
  check(`[${L}] 耐久度 22%（海盜船每輪 −3%）完成一輪後故障`, br.ok && br.r.durability === 19 && br.r.breakdowns === 1 && br.r.runs === 1, JSON.stringify(br.r));
  await G(page, () => window.__TPT__.ops.simulate(25));
  const sb = await ride(page, ship);
  check(`[${L}] 故障：乘客安全下乘、不接受排隊`, sb.riders === 0 && sb.queue === 0 && sb.status === 'broken', JSON.stringify({ riders: sb.riders, q: sb.queue, st: sb.status }));
  check(`[${L}] 故障圖示顯示（broken）`, (await G(page, () => window.__TPT__.rides.alerts()))[ship] === 'broken');
  await G(page, ([s]) => {
    window.__TPT__.rides.setOpen(s, false);
    window.__TPT__.rides.setOpen(s, true);
  }, [ship]);
  check(`[${L}] 切換停止／開放不能解除故障，玩家設定仍為開放`, (await ride(page, ship)).broken && (await ride(page, ship)).open === true);
  await inspect(page, ship);
  txt = await ctxText(page);
  check(`[${L}] 故障資訊：故障、不會自行恢復、提示聘僱維修技師`, txt.includes('故障') && txt.includes('不會自行恢復') && txt.includes('維修技師'), txt);
  check(`[${L}] 故障時沒有「安排保養」按鈕`, (await page.locator('.ctx-btn[data-action="ride-maint"]').count()) === 0);
  await closeAt(page, 20.5, 16.5, 3.2);
  await page.screenshot({ path: join(SHOTS, 'maint-ride-broken-desktop.png') });
  await G(page, () => window.__TPT__.game.build.cancel());

  // —— 結算：故障跨日保留，無技師不維修 ——
  await G(page, () => window.__TPT__.ops.simulateUntil('settlement', 4000));
  await sleep(300);
  const rep1 = (await G(page, () => window.__TPT__.ops.reports())).at(-1);
  const sr1 = rep1.rides.find((r) => r.id === ship);
  check(`[${L}] 第 1 日報表：故障 1 次、停機時間 > 0、無保養維修費`, rep1.upkeep.breakdowns === 1 && sr1.breakdowns === 1 && sr1.downtime > 0 && rep1.upkeep.maintCost === 0 && rep1.upkeep.repairCost === 0 && rep1.upkeep.brokenAtClose === 1, JSON.stringify(rep1.upkeep));
  await page.click('[data-action="next-day"]');
  await sleep(400);
  check(`[${L}] 進入下一日故障仍保留（耐久度 19%）`, (await ride(page, ship)).broken && (await ride(page, ship)).durability === 19);

  // —— 員工面板：聘僱維修技師與清潔人員 ——
  await page.click('[data-action="open-staff"]');
  await sleep(200);
  txt = await staffText(page);
  check(`[${L}] 員工面板顯示「聘僱維修技師 $150／日」`, txt.includes('聘僱維修技師') && txt.includes('$150／日'), txt.slice(0, 300));
  await page.click('[data-action="staff-hire-mechanic"]');
  await sleep(150);
  await page.click('[data-action="staff-hire"]');
  await sleep(250);
  const list0 = await staffList(page);
  txt = await staffText(page);
  check(`[${L}] 聘僱 1 名維修技師與 1 名清潔人員（同休息室、共用上限）`, list0.length === 2 && list0.filter((s) => s.kind === 'mechanic').length === 1 && list0.every((s) => s.roomId === room), JSON.stringify(list0));
  check(`[${L}] 面板：清潔 1・技師 1、2／20、每日薪資 $250、待處理維修`, txt.includes('清潔 1・技師 1') && txt.includes('2／20') && txt.includes('$250') && txt.includes('維修'), txt.slice(0, 400));
  await layoutCheck(page, `${L} 員工面板`);
  await page.screenshot({ path: join(SHOTS, 'maint-staff-panel-desktop.png') });
  await page.click('.staff-card .ops-close');

  // —— 營業：技師前往維修 ——
  const repair0 = await fin(page);
  await G(page, () => window.__TPT__.ops.open());
  const mech = list0.find((s) => s.kind === 'mechanic');
  const go = await G(page, ([mid]) => {
    const t = window.__TPT__;
    t.ops.simulate(0.5);
    return t.staff.list().find((s) => s.id === mid)?.task;
  }, [mech.id]);
  check(`[${L}] 技師優先前往故障設施（任務 ride:${ship}）`, go?.key === `ride:${ship}`, JSON.stringify(go));
  const working = await simUntil(page, ship, 'r.service && r.service.stage === "work" && r.progress > 0.25', 300);
  check(`[${L}] 技師抵達後開始維修（維修中）`, working.ok && working.r.status === 'repairing' && working.r.service.work === 'repair', JSON.stringify(working.r));
  check(`[${L}] 維修圖示顯示（service）`, (await G(page, () => window.__TPT__.rides.alerts()))[ship] === 'service');
  const lock = await G(page, (s) => window.__TPT__.rides.lockReason(s), ship);
  check(`[${L}] 維修中不能移動或拆除`, typeof lock === 'string' && lock.includes('維修'), String(lock));
  check(`[${L}] 維修完成前不扣費`, (await fin(page)).counts['ride-repair'] === (repair0.counts['ride-repair'] ?? 0));
  const ms = (await staffList(page)).find((s) => s.id === mech.id);
  check(`[${L}] 技師狀態「servicing」`, ms.state === 'servicing', ms.state);
  await G(page, () => window.__TPT__.ops.setSpeed(0));
  await inspect(page, ship);
  txt = await ctxText(page);
  check(`[${L}] 設施資訊：維修中、技師編號、進度`, txt.includes('維修中') && txt.includes(`#${mech.id}`) && /\d+%/.test(txt), txt);
  await page.click('.ctx-btn[data-action="demolish"]');
  await sleep(250);
  const dtoast = await page.locator('.build-toast').innerText().catch(() => '');
  check(`[${L}] 維修中按「拆除」：拒絕並說明原因（設施保留、不退款）`, (await G(page, (id) => !!window.__TPT__.game.buildings.get(id), ship)) && dtoast.includes('維修'), dtoast);
  await G(page, () => window.__TPT__.game.build.cancel());
  await inspect(page, ship);
  await closeAt(page, ms.x, ms.z, 4.5);
  await page.screenshot({ path: join(SHOTS, 'maint-repairing-desktop.png') });
  // 點選技師
  await G(page, (id) => window.__TPT__.staff.select(id), mech.id);
  await sleep(250);
  txt = await ctxText(page);
  check(`[${L}] 點選維修技師：顯示維修中的設施`, txt.includes('維修技師') && txt.includes('維修中'), txt);
  await page.screenshot({ path: join(SHOTS, 'maint-mechanic-selected-desktop.png') });
  await G(page, () => window.__TPT__.staff.select(null));
  await G(page, () => window.__TPT__.ops.setSpeed(1));

  const fixed = await simUntil(page, ship, 'r.repairs === 1 && !r.service', 60);
  check(`[${L}] 維修 15 秒完成：耐久度 100%、解除故障`, fixed.ok && fixed.r.durability === 100 && !fixed.r.broken && fixed.r.upkeep === 100, JSON.stringify(fixed.r));
  const f1 = await fin(page);
  check(`[${L}] 故障維修費 $100 只扣一次`, f1.totals['ride-repair'] === 100 && f1.counts['ride-repair'] === 1, JSON.stringify([f1.totals['ride-repair'], f1.counts['ride-repair']]));
  const resumed = await simUntil(page, ship, 'r.runs > 0 || r.queue > 0 || r.riders > 0', 120);
  check(`[${L}] 維修完成後恢復營運（有遊客排隊或搭乘）`, resumed.ok && resumed.r.status !== 'broken', JSON.stringify({ st: resumed.r.status, q: resumed.r.queue }));
  check(`[${L}] 維修圖示消失`, (await G(page, () => window.__TPT__.rides.alerts()))[ship] === undefined);
  // 之後保養已安排的摩天輪
  const mt = await simUntil(page, wheel, 'r.maints === 1 && !r.service', 200);
  check(`[${L}] 技師接著保養已安排的摩天輪：耐久度 100%、保養費 $40`, mt.ok && mt.r.durability === 100 && !mt.r.maintRequested, JSON.stringify(mt.r));

  // —— 營運面板 ——
  await page.click('.ops-btn');
  await sleep(300);
  txt = await opsText(page);
  check(`[${L}] 營運面板：設施維修區塊、設施保養費、故障維修費`, txt.includes('設施維修') && txt.includes('設施保養費') && txt.includes('故障維修費'), txt.slice(-600));
  await G(page, () => {
    const h = [...document.querySelectorAll('.ops-card h3')].find((e) => e.textContent.includes('設施維修'));
    h?.scrollIntoView({ block: 'start' });
  });
  await sleep(150);
  await page.screenshot({ path: join(SHOTS, 'maint-ops-desktop.png') });
  await page.click('.ops-card .ops-close');

  // —— 結算報表與對帳 ——
  await G(page, () => window.__TPT__.ops.simulateUntil('settlement', 4000));
  await sleep(400);
  const f2 = await fin(page);
  const rep = (await G(page, () => window.__TPT__.ops.reports())).at(-1);
  check(`[${L}] 結算：清潔人員薪資 $100、維修技師薪資 $150 各一筆`, f2.totals['staff-wage'] === 100 && f2.totals['mechanic-wage'] === 150 && f2.counts['mechanic-wage'] === 1, JSON.stringify([f2.totals['staff-wage'], f2.totals['mechanic-wage']]));
  check(
    `[${L}] 報表對帳：營業成本＝設施營運成本＋維護費＋餐飲成本＋員工薪資＋保養費＋維修費`,
    rep.wages === 250 && rep.mechanicWages === 150 && rep.mechanicCount === 1 && rep.upkeep.repairs === 1 && rep.upkeep.repairCost === 100 && rep.upkeep.maints >= 1 &&
      rep.operatingCost === rep.rideCosts + rep.maintenance + rep.foodCost + rep.wages + rep.upkeep.maintCost + rep.upkeep.repairCost &&
      rep.operatingProfit === rep.operatingRevenue - rep.operatingCost && rep.endMoney === rep.startMoney + rep.netChange,
    JSON.stringify({ oc: rep.operatingCost, rc: rep.rideCosts, m: rep.maintenance, fc: rep.foodCost, w: rep.wages, u: rep.upkeep }),
  );
  txt = await opsText(page);
  check(`[${L}] 結算報表：保養與維修區塊、維修技師薪資`, txt.includes('保養與維修') && txt.includes('維修技師薪資') && txt.includes('停機'), txt.slice(0, 500));
  await G(page, () => {
    const h = [...document.querySelectorAll('.ops-report h3')].find((e) => e.textContent.includes('保養與維修'));
    h?.scrollIntoView({ block: 'start' });
  });
  await sleep(150);
  await layoutCheck(page, `${L} 結算報表`);
  await page.screenshot({ path: join(SHOTS, 'maint-report-desktop.png') });

  // —— 下一日、存檔 v3 與重新載入 ——
  await G(page, ([w]) => window.__TPT__.rides.setCondition(w, 47.5), [wheel]);
  await page.click('[data-action="next-day"]');
  await sleep(500);
  const before = await rides(page);
  const savedOk = await page
    .waitForFunction(() => {
      const s = window.__TPT__.save.status();
      return !s.pending && !s.dirty;
    }, null, { timeout: 6000 })
    .then(() => true)
    .catch(() => false);
  check(`[${L}] 下一日自動存檔`, savedOk);
  const raw = JSON.parse(await G(page, () => window.__TPT__.save.raw('main')));
  const rs = raw.park.buildings?.rides ?? raw.park.rides;
  check(`[${L}] 存檔 v3 起：員工職業、設施耐久度`, raw.version >= 3 && raw.park.staff.members.some((m) => m.kind === 'mechanic') && JSON.stringify(raw).includes('"durability":47.5'), JSON.stringify({ v: raw.version, staff: raw.park.staff, rides: rs }).slice(0, 400));
  await page.reload();
  await page.waitForFunction(() => window.__TPT__?.ready === true, null, { timeout: 30000 });
  await sleep(800);
  await page.click('[data-action="menu-continue"]');
  await page.waitForFunction(() => !window.__TPT__.save.menuOpen());
  await sleep(300);
  const after = await rides(page);
  const key = (rs) => JSON.stringify(rs.map((r) => [r.id, r.durability, r.broken, r.breakdowns, r.maints, r.repairs, r.upkeep]));
  check(`[${L}] 重新載入：耐久度、故障／保養／維修次數與費用保留`, key(after) === key(before), `${key(before)} → ${key(after)}`);
  check(`[${L}] 重新載入：維修技師保留`, (await staffList(page)).filter((s) => s.kind === 'mechanic').length === 1);
  const f3 = await fin(page);
  check(`[${L}] 重新載入後不重複扣費`, f3.counts['ride-repair'] === 1 && f3.counts['mechanic-wage'] === 1, JSON.stringify(f3.counts));
  await finish(ctx);
}

// ———————————————————— 效能（50 名遊客＋員工） ————————————————————
if (only('perf')) {
  const L = 'maint-perf';
  const ctx = await openPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 }, L);
  const { page } = ctx;
  const built = await buildPark(page);
  const extra = await G(page, () => {
    const g = window.__TPT__.game;
    g.build.selectFacility('staff-room');
    const d = g.build.state.def;
    g.build.cancel();
    return g.buildings.place(d, 9, 19, 2).ok;
  });
  check(`[${L}] 建造測試園區（2 座員工休息室）`, built.ok && extra, String(extra));
  const fill = () =>
    G(page, () => {
      const t = window.__TPT__;
      for (let i = 0; i < 300 && t.game.guests.count < 50; i++) {
        t.game.guests.spawnNow();
        t.game.guests.simulate(0.35);
      }
      return t.game.guests.count;
    });
  /** 模擬耗時：在頁面內預熱 5 秒後以固定步長推進 90 秒模擬時間（不渲染），換算每模擬秒的毫秒數 */
  const simCost = () =>
    G(page, () => {
      const t = window.__TPT__;
      t.ops.setSpeed(0);
      t.ops.simulate(5); // 預熱（JIT）
      const t0 = performance.now();
      t.ops.simulate(90);
      const ms = performance.now() - t0;
      t.ops.setSpeed(1);
      return ms / 90;
    });
  const measure = async (label) => {
    const sim = await simCost();
    await sleep(2500);
    const perf = await G(page, () => window.__TPT__.perf());
    const guests = await G(page, () => window.__TPT__.guests.count());
    const drawn = await G(page, () => window.__TPT__.staff.drawn());
    results.push(`ℹ ${label}：遊客 ${guests}、員工 ${drawn}：模擬 ${sim.toFixed(2)} ms／模擬秒（${(sim / 30).toFixed(3)} ms／步），FPS ${perf.fps.toFixed(1)}，Frame ${perf.frameMs.toFixed(0)} ms，Draw Calls ${perf.drawCalls}，Triangles ${perf.triangles.toLocaleString('en-US')}`);
    return { sim, perf, guests, drawn };
  };
  await G(page, () => window.__TPT__.ops.open());
  await fill();
  const p0 = await measure('基準（50 名遊客、無員工）');
  await G(page, (ids) => {
    const t = window.__TPT__;
    t.ops.simulateUntil('settlement', 4000);
    for (let i = 0; i < 4; i++) t.staff.hire(undefined, 'janitor');
    for (let i = 0; i < 4; i++) t.staff.hire(undefined, 'mechanic');
    t.ops.nextDay();
    // 讓技師有工作：故障、需要保養、建議保養各一
    t.rides.setCondition(ids.ship, 12);
    t.rides.setCondition(ids.wheel, 35);
    t.rides.setCondition(ids.carousel, 60);
    t.ops.open();
  }, built.ids);
  await fill();
  const p1 = await measure('50 名遊客＋4 清潔人員＋4 維修技師（含故障與保養工作）');
  check(`[${L}] 8 名員工全部出勤並繪製`, p1.drawn === 8, String(p1.drawn));
  check(`[${L}] 每模擬秒耗時 < 8 ms（30 步；4× 時每現實秒 < 32 ms）`, p1.sim < 8, p1.sim.toFixed(2));
  check(`[${L}] 增加的 Draw Calls ≤ 16（員工 InstancedMesh、工具箱、圖示，含陰影）`, p1.perf.drawCalls - p0.perf.drawCalls <= 16, `${p0.perf.drawCalls} → ${p1.perf.drawCalls}`);
  await page.screenshot({ path: join(SHOTS, 'maint-perf-desktop.png') });
  await finish(ctx);
}

// ———————————————————— 手機（觸控模擬） ————————————————————
for (const [name, dev] of [
  ['portrait', devices['iPhone 13']],
  ['landscape', devices['iPhone 13 landscape']],
]) {
  if (!only(name)) continue;
  const L = `maint-mobile-${name}`;
  const ctx = await openPage({ ...dev }, L);
  const { page } = ctx;
  const built = await buildPark(page);
  check(`[${L}] 建造測試園區`, built.ok);
  await page.tap('[data-action="open-staff"]');
  await sleep(250);
  await page.tap('[data-action="staff-hire-mechanic"]');
  await sleep(250);
  const txt = await staffText(page);
  check(`[${L}] 觸控聘僱維修技師`, (await staffList(page)).filter((s) => s.kind === 'mechanic').length === 1 && txt.includes('技師 1'), txt.slice(0, 200));
  await layoutCheck(page, `${L} 員工面板`);
  await page.screenshot({ path: join(SHOTS, `maint-staff-panel-mobile-${name}.png`) });
  await page.tap('.staff-card .ops-close');
  await G(page, (s) => window.__TPT__.rides.setCondition(s, 15), built.ids.ship);
  await G(page, () => window.__TPT__.ops.open());
  const w = await simUntil(page, built.ids.ship, 'r.service && r.service.stage === "work" && r.progress > 0.3', 300);
  check(`[${L}] 技師抵達並開始維修`, w.ok, JSON.stringify(w.r));
  await G(page, () => window.__TPT__.ops.setSpeed(0));
  await inspect(page, built.ids.ship);
  await sleep(200);
  const c = await ctxText(page);
  check(`[${L}] 設施維修中資訊（耐久度、維修中）`, c.includes('耐久度') && c.includes('維修中'), c);
  await layoutCheck(page, `${L} 維修中設施資訊`);
  await page.screenshot({ path: join(SHOTS, `maint-repair-panel-mobile-${name}.png`) });
  await G(page, () => window.__TPT__.game.build.cancel());
  await page.tap('.ops-btn');
  await sleep(300);
  await G(page, () => {
    const h = [...document.querySelectorAll('.ops-card h3')].find((e) => e.textContent.includes('設施維修'));
    h?.scrollIntoView({ block: 'start' });
  });
  await sleep(150);
  await layoutCheck(page, `${L} 營運面板`);
  await page.screenshot({ path: join(SHOTS, `maint-ops-mobile-${name}.png`) });
  await finish(ctx);
}

console.log(results.length ? '' : 'no tests');
await done();
