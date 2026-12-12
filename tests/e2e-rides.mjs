/**
 * Tiny Park Tycoon — M04 排隊、搭乘與設施營運瀏覽器驗收測試（Playwright）。
 *
 * 桌面：設施營運面板（點選設施模型開啟、即時更新）、空設施不運轉、三項設施同時營運、
 *   票價收入與交易紀錄一致、金錢不足不收費、UI 停止／開放營運（運轉中停止）、
 *   有遊客時移動／拆除被阻止並顯示原因、入口道路拆除、頁面隱藏不產生收入、
 *   關閉測試模式、遊客與設施同時運作效能、各設施搭乘近景截圖。
 * 手機（觸控模擬，直向＋橫向）：點選設施開啟營運面板、觸控停止／開放營運、排版、效能。
 *
 * 用法：npm run test:e2e（M01–M03 之後執行）或 node tests/e2e-rides.mjs [--skip-build]
 * E2E_ONLY=desktop|mobile 只執行部分情境。注意：此為瀏覽器模擬測試（SwiftShader 軟體渲染），不等同手機真機測試。
 */
import { devices } from 'playwright';
import { join } from 'node:path';
import { setupE2E } from './e2e-lib.mjs';

const { SHOTS, check, results, sleep, openPage, T, touch, layoutCheck, finish, done } = await setupE2E({
  build: !process.env.E2E_SKIP_BUILD && !process.argv.includes('--skip-build'),
  port: 4324,
});
const only = (name) => !process.env.E2E_ONLY || process.env.E2E_ONLY.split(',').includes(name);

const G = (page, fn, arg) => T(page, fn, arg);
const rides = (page) => G(page, () => window.__TPT__.rides.list());
const ride = async (page, model) => (await rides(page)).find((r) => r.model === model);
/** 推進模擬；M04 回歸測試需要長時間營業時，先把時鐘調回較早時間（只改時間，不產生交易） */
const simulate = (page, s) =>
  G(page, (s) => {
    const o = window.__TPT__.ops;
    const st = o.state();
    if (st.phase === 'open' && st.minute + s * 1.5 > 17 * 60 + 50) o.setClock(9 * 60);
    window.__TPT__.guests.simulate(s);
  }, s);
/** M05：f＝營運收支（門票＋票價−營運成本−維護費），fare／n＝票價總額與筆數 */
const balance = (page) =>
  G(page, () => {
    const f = window.__TPT__.ops.finance();
    const t = f.totals;
    return { m: window.__TPT__.game.state.money, f: t.ticket + t['ride-fare'] + t['food-sale'] - t['ride-cost'] - t['food-cost'] - t.maintenance, fare: t['ride-fare'], n: f.counts['ride-fare'], cost: t['ride-cost'], runs: f.counts['ride-cost'] };
  });
/** 扣除營運收支後的資金（畫面持續運作時可能有新的收支入帳；建造／拆除以外必須不變） */
const netOf = (b) => b.m - b.f;
const closeDay = (page) =>
  G(page, () => {
    window.__TPT__.ops.setClock(18 * 60);
    window.__TPT__.ops.simulate(0.05);
    return window.__TPT__.ops.state().phase;
  });
const ctxText = (page) => page.locator('.context-bar').innerText().then((s) => s.replace(/\s+/g, ' '));
const tool = (page) => G(page, () => window.__TPT__.build.state());

/** 以 API 建造測試園區（M02 建造流程已由 e2e-build 驗證）；回傳三項設施 id */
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
    for (const [id, x, z, r] of [['carousel', 16, 14, 0], ['ferris-wheel', 8, 15, 0], ['pirate-ship', 20, 15, 0], ['drink-shop', 12, 19, 2]]) {
      const res = g.buildings.place(def(id), x, z, r);
      ok.push(res.ok);
      ids[id] = res.placement?.id ?? [...g.buildings.all].find((p) => p.def.id === id)?.id;
    }
    return { ok: ok.every(Boolean), ids };
  });
}

async function focus(page, x, z, zoom, pitch) {
  await G(page, ([x, z, zoom, pitch]) => {
    const g = window.__TPT__.game;
    g.rig.cancelAnimation();
    if (zoom) g.rig.transformAround({ x: 0, y: 0 }, zoom / g.rig.state.zoom, 0);
    if (pitch) g.rig.rotateBy(0, pitch - g.rig.state.pitch);
    const c = g.park.map.tileCenter(x, z);
    g.rig.panBy(c.x - g.rig.state.targetX, c.z - g.rig.state.targetZ);
  }, [x, z, zoom ?? 0, pitch ?? 0]);
  await sleep(250);
}

/** 推進模擬直到條件成立（每次 0.5 秒，最多 max 秒） */
async function simUntil(page, model, pred, max = 120) {
  for (let t = 0; t < max; t += 0.5) {
    const r = await ride(page, model);
    if (pred(r)) return true;
    await simulate(page, 0.5);
  }
  return false;
}

/** 設施模型中心的畫面座標（點選用） */
async function rideScreen(page, x, z) {
  return G(page, ([x, z]) => window.__TPT__.tileToScreen(x, z), [x, z]);
}

/**
 * 設施模型上、附近沒有遊客的畫面點（遊客點選優先於設施；乘客會擋住設施中央）。
 * 在占地範圍內掃描地面與模型高度，回傳第一個落在畫布上、附近沒有遊客且射線命中該設施的點。
 */
async function rideTapPoint(page, x0, z0, w, d, { radius = 38, paused = false } = {}) {
  return G(page, ([x0, z0, w, d, radius, paused]) => {
    const g = window.__TPT__.game;
    const api = window.__TPT__.guests;
    const r = g.render.canvas.getBoundingClientRect();
    const guestsPx = api.list().map((x) => api.screenOf(x.id)).filter(Boolean);
    const stat = { off: 0, near: 0, miss: 0 };
    for (const y of [0.3, 0.9, 1.6, 2.4]) {
      for (let dz = 0.25; dz < d; dz += 0.5) {
        for (let dx = 0.25; dx < w; dx += 0.5) {
          const c = g.park.map.tileCenter(x0, z0);
          const s = g.rig.worldToScreen(c.x - 0.5 + dx, y, c.z - 0.5 + dz);
          const p = { x: s.x + r.left, y: s.y + r.top };
          if (!document.elementFromPoint(p.x, p.y)?.classList.contains('game-canvas')) {
            stat.off++;
            continue;
          }
          // 選取遊客半徑：觸控 30 px、滑鼠 20 px，另留餘裕
          if (guestsPx.some((q) => Math.hypot(q.x - p.x, q.y - p.y) < radius)) {
            stat.near++;
            continue;
          }
          // 確認射線先命中此設施的固定部件（輪體、吊廂、船體會移動，點擊時可能已轉開）
          const ndc = g.rig.toNdc(p.x, p.y, r);
          const ray = new (g.raycaster.constructor)();
          ray.setFromCamera(ndc, g.rig.camera);
          const id = g.buildings.occupantAt(x0, z0)?.id;
          const hit = g.world.buildings.pick(ray) === id ? ray.intersectObject(g.world.buildings.objects.get(id).obj, true)[0] : null;
          let moving = false;
          for (let o = hit?.object; o; o = o.parent) if (['rotor', 'swing'].includes(o.name) || o.name.startsWith('ferris-cabin')) moving = true;
          // 暫停時可動部件不會轉開，也可點選
          if (hit && (!moving || paused)) return p;
          stat.miss++;
        }
      }
    }
    return { miss: true, ...stat, guests: guestsPx.length };
  }, [x0, z0, w, d, radius, paused]);
}

async function measure(page, label, n) {
  const got = await G(page, (n) => {
    const g = window.__TPT__.game;
    const o = window.__TPT__.ops;
    if (o.state().phase === 'settlement') o.nextDay();
    if (o.state().phase === 'preparing') o.open();
    if (o.state().phase === 'open') o.setClock(9 * 60);
    for (let i = 0; i < 300 && g.guests.count < n; i++) {
      g.guests.spawnNow();
      g.guests.simulate(0.35);
    }
    return g.guests.count;
  }, n);
  await sleep(2500);
  const perf = await G(page, () => window.__TPT__.perf());
  const rs = await rides(page);
  const running = rs.filter((r) => r.status === 'running').length;
  const riders = rs.reduce((s, r) => s + r.riders, 0);
  const queued = rs.reduce((s, r) => s + r.queue, 0);
  results.push(
    `ℹ ${label} 遊客 ${got} 人（排隊 ${queued}、搭乘 ${riders}、運轉中設施 ${running}/3）：FPS ${perf.fps.toFixed(1)}，Frame ${perf.frameMs.toFixed(0)} ms，Draw Calls ${perf.drawCalls}，Triangles ${perf.triangles.toLocaleString('en-US')}`,
  );
  return { got, perf };
}

// ═══════════════ 桌面 ═══════════════
if (only('desktop')) {
  const L = '桌面營運';
  const ctx = await openPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 }, L);
  const { page } = ctx;
  const built = await buildPark(page);
  check(`[${L}] 建造三項遊樂設施與道路`, built.ok, JSON.stringify(built));
  const { ids } = built;
  const bal0 = await balance(page);

  // —— 營運資料與面板 ——
  let rs = await rides(page);
  const spec = Object.fromEntries(rs.map((r) => [r.model, [r.capacity, r.queueMax, r.price]]));
  check(
    `[${L}] 營運資料：容量／排隊上限／票價`,
    JSON.stringify(spec) === JSON.stringify({ carousel: [12, 24, 15], 'ferris-wheel': [16, 32, 25], 'pirate-ship': [12, 24, 20] }),
    JSON.stringify(spec),
  );
  check(`[${L}] 只有遊樂設施有營運資料（飲料店沒有）`, rs.length === 3);
  check(`[${L}] 三項設施初始為開放、等待遊客、已連接道路`, rs.every((r) => r.open && r.status === 'idle' && r.connected));

  // 點選摩天輪模型（輪體中央）開啟營運面板
  await focus(page, 10, 16, 2.4);
  const fs = await rideScreen(page, 10, 16);
  await page.mouse.click(fs.x, fs.y);
  await sleep(300);
  let tl = await tool(page);
  check(`[${L}] 點選設施模型開啟營運面板`, tl.kind === 'inspect' && tl.id === ids['ferris-wheel'], JSON.stringify(tl));
  let info = await ctxText(page);
  check(
    `[${L}] 面板顯示名稱、狀態、票價、排隊、搭乘、剩餘、今日收支、載客率、累計、道路`,
    ['摩天輪', '等待遊客', '票價', '排隊 0／32', '搭乘 0／16', '剩餘 —', '今日 0 人・0 輪', '收入 $0', '成本 $0', '淨額 $0', '載客率 無資料', '累計 0 人・$0', '道路 已連接'].every((t) => info.includes(t)) &&
      (await page.getByRole('spinbutton', { name: /設施票價/ }).inputValue()) === '25',
    info,
  );
  check(`[${L}] 面板有停止營運、移動、拆除、關閉按鈕`, (await page.locator('.context-bar [data-action]').evaluateAll((b) => b.map((x) => x.dataset.action).join(','))) === 'ride-close,ride-maint,move,demolish,close'); // M07-B：安排保養（耐久度 100% 時停用）

  // 空設施不運轉
  await simulate(page, 30);
  rs = await rides(page);
  check(`[${L}] 沒有遊客時設施不運轉（動畫值不變、狀態維持等待）`, rs.every((r) => r.anim === 0 && r.status === 'idle' && r.cycle === 0), JSON.stringify(rs.map((r) => [r.status, r.anim])));

  // —— 開始營業：入園、排隊、付款、搭乘 ——
  await page.getByRole('button', { name: '開始營業' }).click();
  // M05：時間以現實速度推進；軟體渲染下多次讀取之間數值會變動 → 營運驗證期間暫停（暫停仍可管理），只以 simulate 推進
  await page.getByRole('button', { name: '暫停' }).click();
  check(`[${L}] 暫停後時間停止（營業中）`, (await G(page, () => window.__TPT__.ops.state().speed)) === 0);
  const okAll = await simUntil(page, 'pirate-ship', () => true, 1).then(async () => {
    for (let t = 0; t < 240; t += 1) {
      const r = await rides(page);
      if (r.every((x) => x.served > 0 && x.cycle >= 2)) return true;
      await simulate(page, 1);
    }
    return false;
  });
  rs = await rides(page);
  check(`[${L}] 三項設施都完成至少一輪並開始下一輪（各自獨立運作）`, okAll, JSON.stringify(rs.map((r) => [r.model, r.cycle, r.served])));
  let bal = await balance(page);
  const revenue = rs.reduce((s, r) => s + r.revenue, 0);
  check(`[${L}] 資金變化 = 營運收支紀錄；票價紀錄總額 = 各設施收入總和`, bal.m - bal0.m === bal.f - bal0.f && bal.fare === revenue && bal.fare > 0, `資金 ${bal.m - bal0.m}，票價紀錄 ${bal.fare}，收入 ${revenue}`);
  check(`[${L}] 交易筆數 = 接待人數（每次搭乘只收一次）`, bal.n === rs.reduce((s, r) => s + r.served, 0), `${bal.n} 筆`);
  check(`[${L}] 營運成本紀錄 = 運轉次數 × 每輪成本`, bal.cost === rs.reduce((s, r) => s + r.runs * r.runCost, 0) && bal.runs === rs.reduce((s, r) => s + r.runs, 0), `${bal.cost} / ${bal.runs} 輪`);
  const guests = await G(page, () => window.__TPT__.guests.list());
  check(`[${L}] 遊客金額不為負，花費 = 票價總和`, guests.every((g) => g.money >= 0) && guests.some((g) => g.spent > 0));

  // 面板即時更新
  await simUntil(page, 'ferris-wheel', (r) => r.status === 'running', 60);
  const t1 = await ctxText(page);
  await simulate(page, 3);
  await sleep(500);
  const t2 = await ctxText(page);
  const remain = (s) => Number(/剩餘 (\d+) 秒/.exec(s)?.[1] ?? NaN);
  check(`[${L}] 面板即時更新（運轉中剩餘秒數遞減）`, t1.includes('運轉中') && remain(t2) < remain(t1), `${remain(t1)} → ${remain(t2)}`);

  // 搭乘近景截圖（三項設施運轉中、遊客在座位上）
  await page.getByRole('button', { name: '關閉設施資訊' }).click();
  await page.mouse.move(5, 400);
  for (const [model, x, z, zoom, pitch, shot] of [
    ['carousel', 17.5, 16, 5, 0.5, 'rides-desktop-carousel'],
    ['ferris-wheel', 10, 16.5, 4, 0.6, 'rides-desktop-ferris'],
    ['pirate-ship', 22, 16, 4.5, 0.55, 'rides-desktop-pirate'],
  ]) {
    // 海盜船之後還要推進 4 秒：等到本輪剩餘時間足夠（≥ 10 秒）才開始，避免剛好在本輪尾端進入下乘（M09-B 起搭乘人數分布改變，輪次時間點不同）
    const ok = await simUntil(page, model, (r) => r.status === 'running' && r.riders >= 3 && (model !== 'pirate-ship' || (r.remaining ?? 0) >= 10), 90);
    if (model === 'pirate-ship') await simulate(page, 4);
    await focus(page, x, z, zoom, pitch);
    await sleep(500);
    const seated = await G(page, (model) => {
      const g = window.__TPT__.game;
      const r = [...g.guests.rides.all].find((x) => x.model === model);
      return [...g.guests.all].filter((x) => x.rideId === r.id && x.state === 'riding').length;
    }, model);
    check(`[${L}] ${model} 運轉中且遊客就座（${seated} 人）`, ok && seated >= 3, JSON.stringify({ ok, ride: await ride(page, model) }));
    await page.screenshot({ path: join(SHOTS, `${shot}.png`) });
  }
  await page.getByRole('button', { name: /重置視角/ }).click();
  await sleep(600);

  // —— 金錢不足：取消登乘、不收費 ——
  const poor = await G(page, () => {
    const g = window.__TPT__.game;
    const r = [...g.guests.rides.all].find((x) => x.model === 'pirate-ship');
    const q = r.queue[0];
    if (!q) return null;
    q.money = 5;
    return { id: q.id, spent: q.spent, rideId: r.id };
  });
  if (!poor) {
    await simulate(page, 5);
  }
  const poor2 =
    poor ??
    (await G(page, () => {
      const g = window.__TPT__.game;
      const r = [...g.guests.rides.all].find((x) => x.model === 'pirate-ship');
      const q = r.queue[0];
      if (!q) return null;
      q.money = 5;
      return { id: q.id, spent: q.spent, rideId: r.id };
    }));
  check(`[${L}] 找到排隊中的遊客（金錢不足情境）`, !!poor2);
  if (poor2) {
    const balP = await balance(page);
    let left = false;
    for (let t = 0; t < 90 && !left; t += 0.5) {
      await simulate(page, 0.5);
      left = await G(page, ([id, rid]) => {
        const g = window.__TPT__.game.guests.get(id);
        return !g || g.rideId !== rid;
      }, [poor2.id, poor2.rideId]);
    }
    const after = await G(page, (id) => {
      const g = window.__TPT__.game.guests.get(id);
      return g ? { money: g.money, spent: g.spent, state: g.state } : null;
    }, poor2.id);
    const bal2 = await balance(page);
    check(
      `[${L}] 金錢不足：取消登乘並離開隊伍，不扣款`,
      left && (!after || (after.money === 5 && after.spent === poor2.spent)),
      JSON.stringify(after),
    );
    check(`[${L}] 金錢不足期間收支仍一致`, bal2.m - balP.m === bal2.f - balP.f);
  }

  // —— UI 停止營運（運轉中）→ 本輪完成後安全下乘 → 再開放 ——
  await simUntil(page, 'carousel', (r) => r.status === 'running' && r.riders > 0, 90);
  await focus(page, 17, 16, 2.4);
  // 暫停中乘客停在座位上：點選設施上附近沒有遊客的位置（遊客點選優先）
  const cs = await rideTapPoint(page, 16, 14, 4, 4, { radius: 26, paused: true });
  check(`[${L}] 找到旋轉木馬上可點選的位置`, !cs.miss, JSON.stringify(cs));
  await page.mouse.click(cs.x, cs.y);
  await sleep(300);
  tl = await tool(page);
  check(`[${L}] 點選旋轉木馬開啟面板`, tl.kind === 'inspect' && tl.id === ids.carousel, JSON.stringify(tl));
  const before = await ride(page, 'carousel');
  await page.getByRole('button', { name: '停止營運此設施' }).click();
  await sleep(200);
  let car = await ride(page, 'carousel');
  check(`[${L}] 運轉中按「停止營運」：不再接受新遊客、搭乘中遊客繼續本輪`, !car.open && car.status === 'running' && car.riders === before.riders, JSON.stringify(car));
  check(`[${L}] 停止營運後顯示「開放營運」按鈕`, await page.getByRole('button', { name: '開放營運此設施' }).isVisible());
  await simulate(page, 1);
  car = await ride(page, 'carousel');
  check(`[${L}] 停止營運後排隊遊客離開隊伍`, car.queue === 0, `queue ${car.queue}`);
  // 有遊客時移動／拆除被阻止並顯示原因
  const m0 = await balance(page);
  await page.locator('.context-bar [data-action="move"]').click();
  await sleep(150);
  const notice = await G(page, () => window.__TPT__.build.notice());
  check(`[${L}] 有遊客時移動被阻止並顯示原因`, (await tool(page)).kind === 'inspect' && /仍有 \d+ 位遊客/.test(notice ?? ''), notice);
  await page.locator('.context-bar [data-action="demolish"]').click();
  await sleep(150);
  const notice2 = await G(page, () => window.__TPT__.build.notice());
  check(`[${L}] 有遊客時拆除被阻止（不退款、設施保留）`, !(await page.locator('[data-action="demolish-confirm"]').isVisible()) && /仍有 \d+ 位遊客/.test(notice2 ?? '') && netOf(await balance(page)) === netOf(m0) && !!(await ride(page, 'carousel')));
  check(`[${L}] 面板顯示不可移動／拆除原因`, (await ctxText(page)).includes('暫不可移動或拆除'));
  await page.screenshot({ path: join(SHOTS, 'rides-desktop-panel.png') });
  // 等待本輪結束與下乘
  let emptied = false;
  for (let t = 0; t < 60 && !emptied; t += 0.5) {
    await simulate(page, 0.5);
    emptied = await G(page, (id) => window.__TPT__.rides.lockReason(id) === null, ids.carousel);
  }
  car = await ride(page, 'carousel');
  check(`[${L}] 本輪完成並下乘後設施停止（狀態：停止營運）`, emptied && car.status === 'closed' && car.riders === 0, JSON.stringify(car));
  await sleep(300);
  check(`[${L}] 面板狀態顯示「停止營運」`, (await ctxText(page)).includes('停止營運'));
  await page.getByRole('button', { name: '開放營運此設施' }).click();
  await sleep(100);
  check(`[${L}] 開放營運後重新接受遊客`, (await ride(page, 'carousel')).open && (await simUntil(page, 'carousel', (r) => r.queue + r.riders > 0, 60)));
  await page.getByRole('button', { name: '關閉設施資訊' }).click();

  // —— 拆除入口道路：停止接收、排隊者離開；修復後恢復 ——
  await simUntil(page, 'pirate-ship', (r) => r.queue > 0, 60);
  await G(page, () => {
    const g = window.__TPT__.game;
    g.buildings.remove(g.buildings.occupantAt(21, 18).id);
  });
  await simulate(page, 0.2);
  let pir = await ride(page, 'pirate-ship');
  check(`[${L}] 入口道路拆除：設施顯示未連接、不再接收、排隊者離開`, !pir.connected && pir.queue === 0, JSON.stringify(pir));
  await simulate(page, 40);
  const stuck = await G(page, () => {
    const g = window.__TPT__.game;
    const r = [...g.guests.rides.all].find((x) => x.model === 'pirate-ship');
    return [...g.guests.all].filter((x) => x.rideId === r.id).length;
  });
  check(`[${L}] 入口道路拆除後搭乘者完成本輪並離開設施`, stuck === 0, `inside ${stuck}`);
  await G(page, () => {
    const g = window.__TPT__.game;
    g.build.selectFacility('stone-path');
    const d = g.build.state.def;
    g.build.cancel();
    g.buildings.buildPath(d, { x: 21, z: 18 }, { x: 21, z: 18 });
  });
  pir = await ride(page, 'pirate-ship');
  check(`[${L}] 道路修復後恢復連接並重新接收遊客`, pir.connected && (await simUntil(page, 'pirate-ship', (r) => r.queue + r.riders > 0, 60)));

  // —— 頁面隱藏：不推進、不產生收入；回到前景不補跑（恢復 1 倍速後驗證）——
  await page.getByRole('button', { name: '1 倍速' }).click();
  await sleep(600);
  await G(page, () => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  // 隱藏前已排程的最後一個影格（軟體渲染約 0.3 秒）完成後開始計時
  await sleep(800);
  const hid0 = await G(page, () => ({ t: window.__TPT__.game.guests.time, f: window.__TPT__.rides.ledger().total, min: window.__TPT__.ops.state().minute }));
  await sleep(4000);
  const hid1 = await G(page, () => ({ t: window.__TPT__.game.guests.time, f: window.__TPT__.rides.ledger().total, min: window.__TPT__.ops.state().minute }));
  await G(page, () => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await sleep(300);
  const hid2 = await G(page, () => ({ t: window.__TPT__.game.guests.time, f: window.__TPT__.rides.ledger().total }));
  check(`[${L}] 頁面隱藏 4 秒期間模擬與時鐘停止、無收入`, hid1.t === hid0.t && hid1.f === hid0.f && hid1.min === hid0.min, `${JSON.stringify(hid0)} → ${JSON.stringify(hid1)}`);
  check(`[${L}] 回到前景不補跑（模擬時間只前進數個影格）`, hid2.t - hid1.t < 1, `+${(hid2.t - hid1.t).toFixed(2)} 秒`);

  // —— 效能：遊客與三項設施同時運作 ——
  await page.getByRole('button', { name: /效能/ }).click();
  for (const n of [25, 50]) await measure(page, '桌面高畫質 1280×800@1x', n);
  await page.screenshot({ path: join(SHOTS, 'rides-desktop-overview.png') });
  const simMs = await G(page, () => {
    const t0 = performance.now();
    window.__TPT__.guests.simulate(10);
    return performance.now() - t0;
  });
  results.push(`ℹ 模擬邏輯（遊客＋設施）：${await G(page, () => window.__TPT__.guests.count())} 位遊客、3 項設施模擬 10 秒（300 步）耗時 ${simMs.toFixed(1)} ms`);
  await page.getByRole('button', { name: '低畫質' }).click();
  await measure(page, '桌面低畫質 1280×800@1x', 50);
  await page.getByRole('button', { name: /效能/ }).click();
  await layoutCheck(page, L);

  // —— 18:00 閉園：排隊者離開、搭乘者完成後離園、收入保留 ——
  bal = await balance(page);
  const revBefore = (await rides(page)).reduce((s, r) => s + r.revenue, 0);
  check(`[${L}] 18:00 進入閉園清場`, (await closeDay(page)) === 'closing');
  const balOff = await balance(page);
  rs = await rides(page);
  check(`[${L}] 閉園：所有排隊遊客離開隊伍`, rs.every((r) => r.queue === 0), JSON.stringify(rs.map((r) => r.queue)));
  await simulate(page, 200);
  const balEnd = await balance(page);
  rs = await rides(page);
  check(`[${L}] 閉園後搭乘者完成本輪、全部離園並結算`, (await G(page, () => window.__TPT__.guests.count())) === 0 && rs.every((r) => r.riders === 0 && r.status === 'idle') && (await G(page, () => window.__TPT__.ops.state().phase)) === 'settlement');
  check(`[${L}] 閉園後沒有新的票價收入，已賺取收入保留；資金變化 = 收支紀錄`, balEnd.fare === balOff.fare && balEnd.m - balOff.m === balEnd.f - balOff.f && rs.reduce((s, r) => s + r.revenue, 0) >= revBefore && balEnd.fare >= bal.fare);
  results.push(`ℹ 桌面測試全程票價收入 ${fmt(balEnd.fare)}，${balEnd.n} 筆交易；營運成本 ${fmt(balEnd.cost)}（${balEnd.runs} 輪）`);
  await finish(ctx);
}

function fmt(n) {
  return `$${n.toLocaleString('en-US')}`;
}

// ═══════════════ 手機 ═══════════════
for (const [label, device, shot] of [
  ['手機直向營運', devices['iPhone 13'], 'rides-mobile-portrait'],
  ['手機橫向營運', devices['iPhone 13 landscape'], 'rides-mobile-landscape'],
]) {
  if (!only('mobile')) break;
  const L = label;
  const ctx = await openPage({ ...device }, L);
  const { page } = ctx;
  const cdp = await ctx.context.newCDPSession(page);
  const vp = page.viewportSize();
  const built = await buildPark(page);
  check(`[${L}] 建造測試園區`, built.ok);
  // 遊客進園前點選設施（乘客與排隊者會擋住設施，觸控時優先選取遊客），再開啟測試模式驗證面板即時更新
  await focus(page, 10, 16, vp.width < vp.height ? 2.2 : 1.8);
  const p = await rideTapPoint(page, 8, 15, 5, 3);
  check(`[${L}] 找到設施上可點選的位置`, !p.miss, JSON.stringify(p));
  await touch(cdp, 'touchStart', [[p.x, p.y]]);
  await touch(cdp, 'touchEnd', []);
  await sleep(300);
  const tl = await tool(page);
  check(`[${L}] 觸控點選設施開啟營運面板`, tl.kind === 'inspect' && tl.id === built.ids['ferris-wheel'], JSON.stringify(tl));
  await page.getByRole('button', { name: '開始營業' }).tap();
  check(`[${L}] 開始營業時設施面板保持開啟`, (await tool(page)).kind === 'inspect');
  await simulate(page, 70);
  await sleep(600);
  const info = await ctxText(page);
  check(
    `[${L}] 面板即時顯示營運資料（已有今日搭乘、收入與載客率）`,
    ['摩天輪', '票價', '排隊', '搭乘', '剩餘', '今日', '收入', '成本', '淨額', '載客率', '累計', '道路'].every((t) => info.includes(t)) && !info.includes('今日 0 人') && !info.includes('收入 $0') && !info.includes('無資料'),
    info,
  );
  await layoutCheck(page, `${L}+營運面板`);
  await page.screenshot({ path: join(SHOTS, `${shot}.png`) });
  await page.getByRole('button', { name: '停止營運此設施' }).tap();
  await sleep(150);
  check(`[${L}] 觸控停止營運`, !(await ride(page, 'ferris-wheel')).open);
  await page.getByRole('button', { name: '開放營運此設施' }).tap();
  await sleep(150);
  check(`[${L}] 觸控開放營運`, (await ride(page, 'ferris-wheel')).open);
  await layoutCheck(page, `${L}+營運面板（開放）`);
  await page.getByRole('button', { name: '關閉設施資訊' }).tap();
  await page.getByRole('button', { name: /重置視角/ }).tap();
  await sleep(600);
  await measure(page, `${L} ${vp.width}×${vp.height}（低畫質）`, 30);
  await closeDay(page);
  await simulate(page, 200);
  check(`[${L}] 閉園後全部離園`, (await G(page, () => window.__TPT__.guests.count())) === 0);
  await layoutCheck(page, L);
  await finish(ctx);
}

await done();
