/**
 * Tiny Park Tycoon — M09-B 遊客個性、設施偏好與暈眩瀏覽器驗收測試（Playwright）。
 *
 * 桌面：營運中選取遊客 → 情境列顯示類型、理想刺激度、可接受上限、暈眩耐受度、暈眩值（越高越不舒服）、舒適狀態、
 *   選擇理由、最近體驗；測試注入暈眩值（明顯／嚴重不適）後畫面即時更新；營運面板「遊客類型與暈眩」：
 *   目前在園（即時）與今日累計分開顯示、數字與除錯介面一致；結算後每日報表顯示該日統計；
 *   存檔 v7 不保存個別遊客 → 重新整理 → 報表保留。
 * 舊存檔：匯入 v0.3.0（v6）真實存檔 → 舊報表顯示「無資料」，不以 0 代替；營運一天後新報表有資料。
 * 手機（觸控模擬，直向＋橫向）：遊客情境列與營運面板排版、無裁切／重疊。
 *
 * 用法：node tests/e2e-profiles.mjs [--skip-build]
 * 注意：此為瀏覽器模擬測試（SwiftShader 軟體渲染），不等同手機真機測試；暈眩值以除錯介面注入的情境會標示「注入」。
 */
import { devices } from 'playwright';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setupE2E, ROOT } from './e2e-lib.mjs';

const { SHOTS, check, sleep, openPage, T, layoutCheck, finish, done } = await setupE2E({
  build: !process.env.E2E_SKIP_BUILD && !process.argv.includes('--skip-build'),
  port: 4335,
  outDir: process.env.E2E_OUT || 'dist-e2e',
});
const only = (name) => !process.env.E2E_ONLY || process.env.E2E_ONLY.split(',').includes(name);
const G = (page, fn, arg) => T(page, fn, arg);
const LABELS = { casual: '休閒型', balanced: '均衡型', thrill: '刺激型' };
const PROFILE = { casual: [15, 55, 20, 45], balanced: [40, 80, 45, 70], thrill: [70, 100, 65, 90] };
/** M09-C：兒童的理想刺激度 ≤ 25、可接受上限 ≤ 40（青少年與成人沿用類型值） */
const CHILD_CAP = { ideal: 25, max: 40 };
const idealOf = (g) => (g.age === 'child' ? Math.min(PROFILE[g.profile][0], CHILD_CAP.ideal) : PROFILE[g.profile][0]);
const maxOf = (g) => (g.age === 'child' ? Math.min(PROFILE[g.profile][1], CHILD_CAP.max) : PROFILE[g.profile][1]);

/** 以 API 建造測試園區（三種遊樂設施、餐飲、廁所、2 張長椅） */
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
    const ok = [
      g.buildings.buildPath(path, { x: 15, z: 29 }, { x: 15, z: 18 }).ok,
      g.buildings.buildPath(path, { x: 8, z: 18 }, { x: 24, z: 18 }).ok,
      g.buildings.buildPath(path, { x: 15, z: 22 }, { x: 22, z: 22 }).ok,
    ];
    const ids = {};
    for (const [key, id, x, z, rot] of [
      ['carousel', 'carousel', 16, 14, 0],
      ['wheel', 'ferris-wheel', 8, 15, 0],
      ['ship', 'pirate-ship', 20, 15, 0],
      ['burger', 'burger-shop', 12, 19, 2],
      ['drink', 'drink-shop', 17, 19, 2],
      ['bench1', 'bench', 17, 23, 2],
      ['bench2', 'bench', 19, 23, 2],
    ]) {
      const r = g.buildings.place(def(id), x, z, rot);
      ok.push(r.ok);
      ids[key] = r.placement?.id;
    }
    g.guests.worldChanged();
    return { ok: ok.every(Boolean), ids };
  });
}

async function focus(page, x, z, zoom) {
  await G(
    page,
    ([x, z, zoom]) => {
      const g = window.__TPT__.game;
      const m = g.park.map;
      g.rig.reset(false);
      g.rig.panBy(m.originX + x - g.rig.state.targetX, m.originZ + z - g.rig.state.targetZ);
      g.rig.transformAround({ x: 0, y: 0 }, zoom, 0);
    },
    [x, z, zoom],
  );
  await sleep(300);
}

/** 畫面上的遊客情境列 */
const readGuest = (page) =>
  G(page, () => {
    const bar = document.querySelector('.context-bar');
    if (!bar || bar.dataset.mode !== 'guest' || !bar.offsetParent) return null;
    const pref = bar.querySelector('.guest-pref');
    const fact = (k) => pref?.querySelector(`.gp-fact[data-k="${k}"] dd`)?.textContent ?? null;
    const naus = bar.querySelector('.d-item.naus');
    const fill = naus?.querySelector('.d-fill, .meter-fill, [class*="fill"]');
    const clipped = [...bar.querySelectorAll('.gp-fact dt, .gp-fact dd, .gp-naus, .profile-chip, .d-item, .ctx-status')]
      .filter((e) => e.offsetParent)
      .filter((e) => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).textOverflow !== 'ellipsis')
      .map((e) => e.className);
    const br = bar.getBoundingClientRect();
    const out = [...bar.querySelectorAll('.guest-pref, .ctx-detail, .ctx-meta, .ctx-status')]
      .filter((e) => e.offsetParent)
      .filter((e) => {
        const b = e.getBoundingClientRect();
        return b.left < br.left - 1 || b.right > br.right + 1 || b.bottom > br.bottom + 1;
      })
      .map((e) => e.className);
    return {
      title: bar.querySelector('.ctx-title')?.textContent,
      chip: bar.querySelector('.profile-chip')?.textContent ?? null,
      profile: pref?.dataset.profile ?? null,
      nauseaAttr: pref ? Number(pref.dataset.nausea) : null,
      ideal: fact('ideal'),
      max: fact('max'),
      tolerance: fact('tolerance'),
      comfort: pref?.querySelector('.gp-naus')?.textContent ?? null,
      comfortCls: pref?.querySelector('.gp-naus')?.className ?? '',
      exp: pref?.querySelector('.gp-exp')?.textContent ?? null,
      expVisible: !!pref?.querySelector('.gp-exp')?.offsetParent,
      nausItem: naus ? { text: naus.textContent, cls: naus.className, aria: naus.getAttribute('aria-label') ?? naus.querySelector('[aria-label]')?.getAttribute('aria-label') ?? '', fillW: fill ? parseFloat(fill.style.width) : null, color: fill ? getComputedStyle(fill).backgroundColor : null } : null,
      status: bar.querySelector('.ctx-status')?.textContent ?? '',
      meta: bar.querySelector('.ctx-meta')?.textContent ?? '',
      clipped,
      out,
    };
  });

const guestList = (page) => G(page, () => window.__TPT__.guests.list());

async function openOps(page, tab = '營運', coarse = false) {
  if (!(await page.locator('.ops-card').isVisible())) {
    if (coarse) await page.tap('[data-action="open-ops"]');
    else await page.click('[data-action="open-ops"]');
  }
  const t = page.locator('.ops-tab', { hasText: tab });
  if (coarse) await t.tap();
  else await t.click();
  await sleep(200);
}
const closeOps = (page) => G(page, () => window.__TPT__.game.opsPanel.close());

/** 只捲動營運面板內最近的可捲動容器（不用 scrollIntoView，避免連帶捲動 HUD） */
const scrollCard = (page, sel, text = null) =>
  G(
    page,
    ([sel, text]) => {
      const t = [...document.querySelectorAll(sel)].find((e) => text === null || e.textContent === text);
      if (!t) return false;
      let sc = t.parentElement;
      while (sc && !(sc.scrollHeight > sc.clientHeight + 1 && /(auto|scroll)/.test(getComputedStyle(sc).overflowY))) sc = sc.parentElement;
      if (!sc) return false;
      sc.scrollTop += t.getBoundingClientRect().top - sc.getBoundingClientRect().top - 8;
      return true;
    },
    [sel, text],
  ).then(() => sleep(200));

/** 營運面板的「遊客類型與暈眩」 */
const readOpsProfiles = (page) =>
  G(page, () => {
    const t = document.querySelector('.ops-card .ops-view:not([hidden]) .pf-table');
    if (!t) return null;
    const row = (r) => [...t.querySelectorAll(`tr[data-row="${r}"] td`)].map((td) => Number(td.textContent));
    const heads = [...t.querySelectorAll('thead th')].slice(1).map((th) => th.textContent);
    const sum = [...document.querySelectorAll('.ops-card .ops-view:not([hidden]) .pf-sum tr')].map((tr) => [tr.querySelector('th')?.textContent, tr.querySelector('td')?.textContent]);
    const rowLabels = [...t.querySelectorAll('tbody th')].map((th) => th.textContent);
    const card = document.querySelector('.ops-card').getBoundingClientRect();
    const tb = t.getBoundingClientRect();
    return { heads, rowLabels, inPark: row('in-park'), admitted: row('admitted'), rides: row('rides'), sum, note: document.querySelector('.ops-card .ops-view:not([hidden]) .pf-sum')?.nextElementSibling?.textContent ?? '', fits: tb.right <= card.right + 1 && tb.left >= card.left - 1, wide: t.scrollWidth <= t.clientWidth + 1 };
  });

const readReportProfiles = (page) =>
  G(page, () => {
    const v = document.querySelector('.ops-card .ops-report');
    if (!v || v.hidden) return null;
    const h = [...v.querySelectorAll('h3')].find((x) => x.textContent === '遊客類型與暈眩');
    if (!h) return null;
    const empty = h.nextElementSibling?.classList.contains('ops-empty') ? h.nextElementSibling.textContent : null;
    const grid = h.nextElementSibling;
    const rows = grid ? [...grid.querySelectorAll('tr')].map((tr) => [...tr.children].map((c) => c.textContent)) : [];
    const fame = [...v.querySelectorAll('tr')].map((tr) => [...tr.children].map((c) => c.textContent)).find((r) => r[0]?.includes('刺激度不合'));
    return { empty, rows, fame };
  });

async function selectGuest(page, id) {
  await G(page, (id) => window.__TPT__.guests.select(id), id);
  await sleep(350);
}

const profileCheck = (gv, g) =>
  !!gv &&
  !!g &&
  gv.profile === g.profile &&
  gv.chip === LABELS[g.profile] &&
  Number(gv.ideal) === g.traits.idealIntensity &&
  Number(gv.max) === g.traits.maxIntensity &&
  Number(gv.tolerance) === g.traits.nauseaTolerance &&
  idealOf(g) === g.traits.idealIntensity &&
  maxOf(g) === g.traits.maxIntensity &&
  g.traits.nauseaTolerance >= PROFILE[g.profile][2] &&
  g.traits.nauseaTolerance <= PROFILE[g.profile][3] &&
  /越高越不舒服/.test(gv.comfort ?? '');

// ———————————————————— 桌面 ————————————————————
if (only('desktop')) {
  const L = 'pf-desktop';
  const ctx = await openPage({ viewport: { width: 1440, height: 900 } }, L);
  const { page } = ctx;
  const built = await buildPark(page);
  check(`[${L}] 建造測試園區（三種遊樂設施、餐飲、2 張長椅）`, built.ok, JSON.stringify(built));
  check(`[${L}] 開始營業`, await G(page, () => window.__TPT__.ops.open()));
  await G(page, () => window.__TPT__.guests.simulate(150));
  await sleep(300);
  let list = await guestList(page);
  const kinds = new Set(list.map((g) => g.profile));
  check(`[${L}] 在園遊客有三種類型，每人有固定特徵`, kinds.size === 3 && list.every((g) => g.traits && maxOf(g) === g.traits.maxIntensity), JSON.stringify([...kinds]));
  const stats = await G(page, () => window.__TPT__.rides.list().map((r) => r));
  const ship = built.ids.ship;
  check(`[${L}] 休閒型（上限 55）不會在海盜船（刺激度 65）`, list.filter((g) => g.profile === 'casual').every((g) => g.rideId !== ship && !(g.targetId === ship && g.state !== 'walking')), '');
  void stats;

  // —— 遊客情境列：刺激型與休閒型各選一位 ——
  await focus(page, 16, 18, 1.3);
  for (const p of ['thrill', 'casual', 'balanced']) {
    list = await guestList(page);
    const g = list.find((x) => x.profile === p && x.state !== 'leaving') ?? list.find((x) => x.profile === p);
    if (!g) {
      check(`[${L}] 找到${LABELS[p]}遊客`, false);
      continue;
    }
    await selectGuest(page, g.id);
    const gv = await readGuest(page);
    check(`[${L}] ${LABELS[p]}遊客 #${g.id}：類型、理想刺激度、上限、耐受度與「越高越不舒服」說明`, profileCheck(gv, g), JSON.stringify(gv));
    check(`[${L}] ${LABELS[p]}遊客：暈眩值顯示在需求列（梅紫色量條）`, !!gv?.nausItem && /暈眩/.test(gv.nausItem.text) && /naus/.test(gv.nausItem.cls), JSON.stringify(gv?.nausItem));
    check(`[${L}] ${LABELS[p]}遊客：未裁切、未超出情境列`, gv && gv.clipped.length === 0 && gv.out.length === 0, JSON.stringify([gv?.clipped, gv?.out]));
    if (p === 'thrill') {
      await page.screenshot({ path: join(SHOTS, 'profiles-guest-desktop.png') });
      await layoutCheck(page, `${L} 遊客情境列`);
    }
  }

  // —— 選擇理由：前往設施的遊客顯示「目標：設施（理由）」 ——
  let walker = null;
  for (let i = 0; i < 20 && !walker; i++) {
    list = await guestList(page);
    walker = list.find((g) => g.state === 'walking' && g.choiceReason && g.targetId !== null);
    if (!walker) await G(page, () => window.__TPT__.guests.simulate(2));
  }
  if (walker) {
    await selectGuest(page, walker.id);
    const gv = await readGuest(page);
    check(`[${L}] 前往設施的遊客顯示選擇理由（${walker.choiceReason}）`, !!gv && gv.status.includes(`（${walker.choiceReason}）`), JSON.stringify({ status: gv?.status, reason: walker.choiceReason }));
  } else check(`[${L}] 找到前往設施的遊客`, false);

  // —— 最近體驗：完成搭乘後顯示 ——
  let rider = null;
  for (let i = 0; i < 30 && !rider; i++) {
    list = await guestList(page);
    rider = list.find((g) => g.ridesTaken > 0 && g.state !== 'leaving' && g.thoughts.some((t) => /很好玩|合我口味|刺激的感覺|想玩更刺激|值得|不太划算/.test(t)));
    if (!rider) await G(page, () => window.__TPT__.guests.simulate(2));
  }
  if (rider) {
    await selectGuest(page, rider.id);
    const gv = await readGuest(page);
    check(`[${L}] 搭乘過的遊客顯示「最近體驗」想法`, !!gv?.exp && /^最近體驗：「.+」$/.test(gv.exp) && gv.expVisible, JSON.stringify(gv?.exp));
  } else check(`[${L}] 找到搭乘過且有體驗想法的遊客`, false);

  // —— 測試注入暈眩值：明顯不適／嚴重不適 → 畫面更新、前往長椅或提早離園 ——
  // 選一位正在前往遊樂設施的遊客（不是離園中的遊客），注入後應改去長椅或提早離園
  const rideIds = [built.ids.carousel, built.ids.wheel, built.ids.ship];
  let sickG = null;
  for (let i = 0; i < 30 && !sickG; i++) {
    list = await guestList(page);
    sickG = list.find((g) => g.state === 'walking' && rideIds.includes(g.targetId) && g.visited.length < g.goal);
    if (!sickG) await G(page, () => window.__TPT__.guests.simulate(1));
  }
  check(`[${L}] 找到前往遊樂設施的遊客（注入對象）`, !!sickG);
  sickG ??= list[0];
  // 注入與檢查畫面期間暫停（速度 0），避免遊客在 66（明顯不適，仍可搭溫和設施）時先完成參觀目標而正常離園
  await G(page, () => window.__TPT__.ops.setSpeed(0));
  await G(page, (id) => window.__TPT__.guests.setNausea(id, 66), sickG.id);
  await selectGuest(page, sickG.id);
  await sleep(400);
  let gv = await readGuest(page);
  check(`[${L}] （注入）暈眩值 66：舒適狀態「明顯不適」、量條寬度 66%`, !!gv && /明顯不適/.test(gv.comfort ?? '') && gv.nauseaAttr === 66 && (gv.nausItem?.fillW === null || Math.abs(gv.nausItem.fillW - 66) < 1), JSON.stringify({ c: gv?.comfort, n: gv?.nauseaAttr, item: gv?.nausItem }));
  await G(page, (id) => window.__TPT__.guests.setNausea(id, 88), sickG.id);
  // 暫停中情境列不定期刷新（暫停時模擬值不會改變；只有測試注入會改），重新選取以更新畫面
  await G(page, () => window.__TPT__.guests.select(null));
  await selectGuest(page, sickG.id);
  gv = await readGuest(page);
  check(`[${L}] （注入）暈眩值 88：舒適狀態「嚴重不適」`, !!gv && /嚴重不適/.test(gv.comfort ?? ''), gv?.comfort);
  await page.screenshot({ path: join(SHOTS, 'profiles-guest-sick-desktop.png') });
  // 嚴重不適：不選新設施；有長椅時前往休息（以固定步長推進，仍在暫停中）
  let after = null;
  for (let i = 0; i < 20; i++) {
    await G(page, () => window.__TPT__.guests.simulate(1));
    after = (await guestList(page)).find((g) => g.id === sickG.id);
    if (!after || after.svcPhase || (after.targetId !== null && [built.ids.bench1, built.ids.bench2].includes(after.targetId)) || after.earlyLeave) break;
  }
  const benches = [built.ids.bench1, built.ids.bench2];
  check(
    `[${L}] （注入）嚴重不適：改去長椅休息或因暈眩提早離園，不再搭乘遊樂設施`,
    !!after && (after.earlyLeave || benches.includes(after.targetId) || benches.includes(after.svcId) || /頭暈/.test(after.choiceReason ?? '')) && !rideIds.includes(after.rideId),
    JSON.stringify(after && { state: after.state, target: after.targetId, svc: after.svcId, reason: after.choiceReason, n: after.nausea }),
  );
  await G(page, () => window.__TPT__.guests.select(null));
  await G(page, () => window.__TPT__.ops.setSpeed(1));

  // —— 營運面板：目前在園 vs 今日累計（先暫停，避免讀取期間模擬繼續推進） ——
  check(`[${L}] 暫停（速度 0）`, await G(page, () => window.__TPT__.ops.setSpeed(0)));
  await openOps(page);
  await sleep(600);
  await scrollCard(page, '.ops-card .ops-view:not([hidden]) .pf-table');
  const op = await readOpsProfiles(page);
  list = await guestList(page);
  const api = await G(page, () => window.__TPT__.ops.profiles());
  const count = (p) => list.filter((g) => g.profile === p).length;
  check(`[${L}] 營運面板「遊客類型與暈眩」：欄位為休閒型／均衡型／刺激型`, op?.heads.join() === '休閒型,均衡型,刺激型', JSON.stringify(op?.heads));
  check(`[${L}] 「目前在園」與「今日入園（累計）」「今日搭乘（累計）」分列`, op?.rowLabels.join() === '目前在園,今日入園（累計）,今日搭乘（累計）' && /「目前」為即時在園人數/.test(op.note), JSON.stringify(op?.rowLabels));
  check(`[${L}] 目前在園人數＝實際在園遊客`, op && ['casual', 'balanced', 'thrill'].every((p, i) => Math.abs(op.inPark[i] - count(p)) <= 2), JSON.stringify({ dom: op?.inPark, real: ['casual', 'balanced', 'thrill'].map(count) }));
  check(`[${L}] 今日入園／搭乘累計與統計一致（≥ 目前在園）`, op && ['casual', 'balanced', 'thrill'].every((p, i) => op.admitted[i] === api.admitted[p] && op.rides[i] === api.rides[p] && op.admitted[i] >= op.inPark[i]), JSON.stringify({ op, api }));
  check(
    `[${L}] 刺激度拒絕、暈眩休息、嚴重暈眩離園、目前不適人數列出`,
    op && op.sum.length === 4 && /刺激度不合未入園/.test(op.sum[0][0]) && /因暈眩前往休息/.test(op.sum[1][0]) && /嚴重暈眩提前離園/.test(op.sum[2][0]) && /目前明顯不適/.test(op.sum[3][0]),
    JSON.stringify(op?.sum),
  );
  check(`[${L}] 營運面板表格未超出`, op?.fits && op?.wide);
  await page.screenshot({ path: join(SHOTS, 'profiles-ops-desktop.png') });
  await layoutCheck(page, `${L} 營運面板`);
  await closeOps(page);
  await G(page, () => window.__TPT__.ops.setSpeed(1));

  // —— 結算：每日報表 ——
  await G(page, () => window.__TPT__.ops.simulateUntil('settlement', 4000));
  await sleep(600);
  const reps = await G(page, () => window.__TPT__.ops.reports());
  const r1 = reps.at(-1);
  const sumP = (o) => o.casual + o.balanced + o.thrill;
  check(`[${L}] 報表：類型入園合計＝入園人數、搭乘合計＝完成搭乘`, !!r1?.profiles && sumP(r1.profiles.admitted) === r1.admissions && sumP(r1.profiles.rides) === r1.ridesCompleted && r1.profiles.rejectedIntensity === r1.rejectReasons.intensity, JSON.stringify(r1?.profiles));
  check(`[${L}] 注入的嚴重暈眩反映在報表（休息或提早離園至少一項）`, r1.profiles.nauseaRest + r1.profiles.nauseaLeave >= 1, JSON.stringify(r1.profiles));
  await openOps(page, '每日報表');
  await scrollCard(page, '.ops-card .ops-report h3', '遊客類型與暈眩');
  const rp = await readReportProfiles(page);
  check(`[${L}] 每日報表「遊客類型與暈眩」顯示該日統計`, !!rp && rp.empty === null && rp.rows.some((r) => r[0] === '入園' && Number(r[1]) === r1.profiles.admitted.casual && Number(r[3]) === r1.profiles.admitted.thrill), JSON.stringify(rp?.rows.slice(0, 4)));
  check(`[${L}] 報表客源區塊列出「刺激度不合」`, !!rp?.fame && /\d/.test(rp.fame.join('')), JSON.stringify(rp?.fame));
  await page.screenshot({ path: join(SHOTS, 'profiles-report-desktop.png') });
  await layoutCheck(page, `${L} 每日報表`);
  await closeOps(page);

  // —— 存檔 v7：不保存遊客 → 重新整理 → 報表保留 ——
  const cp = await G(page, () => window.__TPT__.save.checkpoint());
  const raw = await G(page, () => window.__TPT__.save.raw('main'));
  const file = JSON.parse(raw);
  check(`[${L}] 存檔為 v10（M11），報表含遊客類型統計，不保存個別遊客的個性與暈眩`, cp?.ok && file.version === 10 && file.park.ops.reports.at(-1).profiles !== null && !/"traits"|"peakNausea"|"choiceReason"/.test(raw), JSON.stringify({ cp, v: file.version }));
  await page.reload();
  await page.waitForFunction(() => window.__TPT__?.ready === true, null, { timeout: 30000 });
  await sleep(1200);
  await page.click('[data-action="menu-continue"]');
  await page.waitForFunction(() => !window.__TPT__.save.menuOpen());
  await sleep(600);
  const reps2 = await G(page, () => window.__TPT__.ops.reports());
  check(`[${L}] 重新整理後報表的遊客類型統計一致`, JSON.stringify(reps2.at(-1)?.profiles) === JSON.stringify(r1.profiles));
  await finish(ctx);
}

// ———————————————————— 舊存檔：v0.3.0（v6）真實存檔 ————————————————————
if (only('legacy')) {
  const L = 'pf-legacy';
  const ctx = await openPage({ viewport: { width: 1280, height: 800 } }, L, { menu: 'keep' });
  const { page } = ctx;
  const buf = await readFile(join(ROOT, 'tests/fixtures/save-v0.3.0-day4.json'));
  const old = JSON.parse(buf.toString());
  await page.setInputFiles('.menu-file', { name: 'v030.json', mimeType: 'application/json', buffer: buf });
  await page.waitForFunction(() => window.__TPT__.save.dialog() === 'confirm-import', null, { timeout: 5000 }).catch(() => {});
  await page.click('[data-action="dialog-confirm"]');
  await page.waitForFunction(() => !window.__TPT__.save.menuOpen());
  await sleep(600);
  const st = await G(page, () => ({ money: window.__TPT__.game.state.money, day: window.__TPT__.ops.state().day, owned: window.__TPT__.land.owned(), reports: window.__TPT__.ops.reports().map((r) => [r.day, r.profiles, r.rejectReasons.intensity]) }));
  check(`[${L}] 匯入 v0.3.0 存檔：資金、營業日、土地保留`, st.money === old.park.money && st.day === old.park.ops.day && JSON.stringify(st.owned) === JSON.stringify(old.park.land.owned), JSON.stringify(st).slice(0, 200));
  check(`[${L}] 舊報表：遊客類型統計為「無資料」（null），刺激度不合 0`, st.reports.length === old.park.ops.reports.length && st.reports.every((r) => r[1] === null && r[2] === 0), JSON.stringify(st.reports));
  await openOps(page, '每日報表');
  await scrollCard(page, '.ops-card .ops-report h3', '遊客類型與暈眩');
  const rp = await readReportProfiles(page);
  check(`[${L}] 舊報表畫面顯示「無資料」，不以 0 代替`, !!rp?.empty && /無資料/.test(rp.empty) && rp.rows.length === 0, JSON.stringify(rp));
  check(`[${L}] 舊報表的「刺激度不合」顯示無資料`, !!rp?.fame && /無資料/.test(rp.fame.join('')), JSON.stringify(rp?.fame));
  await page.screenshot({ path: join(SHOTS, 'profiles-legacy-report.png') });
  await closeOps(page);
  // 讀檔後營運一天：新報表有資料
  check(`[${L}] 讀檔後開始營業`, await G(page, () => window.__TPT__.ops.open()));
  await G(page, () => window.__TPT__.ops.simulateUntil('settlement', 4000));
  await sleep(500);
  const reps = await G(page, () => window.__TPT__.ops.reports());
  const last = reps.at(-1);
  check(`[${L}] 新的一天報表有遊客類型統計；舊報表仍為無資料`, last.profiles && last.profiles.admitted.casual + last.profiles.admitted.balanced + last.profiles.admitted.thrill === last.admissions && reps.slice(0, -1).every((r) => r.profiles === null), JSON.stringify(last.profiles));
  await finish(ctx);
}

// ———————————————————— 手機（觸控模擬）直向／橫向 ————————————————————
for (const [label, device] of [
  ['pf-mobile-portrait', devices['iPhone 13']],
  ['pf-mobile-landscape', devices['iPhone 13 landscape']],
]) {
  if (!only('mobile')) break;
  const ctx = await openPage(device, label);
  const { page } = ctx;
  const built = await buildPark(page);
  check(`[${label}] 建造測試園區`, built.ok);
  check(`[${label}] 開始營業`, await G(page, () => window.__TPT__.ops.open()));
  await G(page, () => window.__TPT__.guests.simulate(140));
  await focus(page, 16, 18, 1.1);
  let list = await guestList(page);
  const g = list.find((x) => x.ridesTaken > 0 && x.state !== 'leaving') ?? list[0];
  await G(page, ([id, n]) => window.__TPT__.guests.setNausea(id, n), [g.id, 64]);
  await selectGuest(page, g.id);
  const gv = await readGuest(page);
  list = await guestList(page);
  const g2 = list.find((x) => x.id === g.id);
  check(`[${label}] 遊客情境列：類型、刺激度、耐受度、（注入）暈眩 64「明顯不適」`, profileCheck(gv, g2) && /明顯不適/.test(gv.comfort), JSON.stringify(gv));
  check(`[${label}] 遊客情境列：文字未裁切、未超出`, gv && gv.clipped.length === 0 && gv.out.length === 0, JSON.stringify([gv?.clipped, gv?.out]));
  check(`[${label}] 金錢等原有資訊仍顯示`, /\$/.test(gv?.meta ?? '') || /\$/.test(await page.locator('.context-bar').innerText()), gv?.meta);
  await layoutCheck(page, `${label} 遊客情境列`);
  await page.screenshot({ path: join(SHOTS, `profiles-guest-${label.replace('pf-', '')}.png`) });
  await G(page, () => window.__TPT__.guests.select(null));
  await sleep(200);
  await openOps(page, '營運', true);
  await scrollCard(page, '.ops-card .ops-view:not([hidden]) .pf-table');
  const op = await readOpsProfiles(page);
  check(`[${label}] 營運面板「遊客類型與暈眩」完整顯示、未超出`, !!op && op.heads.length === 3 && op.fits && op.wide && op.inPark.length === 3, JSON.stringify(op));
  await layoutCheck(page, `${label} 營運面板`);
  await page.screenshot({ path: join(SHOTS, `profiles-ops-${label.replace('pf-', '')}.png`) });
  await finish(ctx);
}

await done();
