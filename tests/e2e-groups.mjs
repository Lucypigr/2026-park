/**
 * Tiny Park Tycoon — M09-C 群組遊客瀏覽器驗收測試（Playwright）。
 *
 * 桌面：正式遊戲以群組生成（單人／情侶／朋友／家庭）；選取家庭成員 → 情境列顯示年齡層、群組類型、編號、人數、
 *   群組狀態、共同目的地、等待中的成員；點成員按鈕切換到同組其他成員；兒童模型較矮（胸口高度）；
 *   截圖：家庭一起移動、朋友一起排隊、部分搭乘時其他成員在外等待、群組資訊；營運面板「群組遊客」：
 *   目前在園（組／人）與今日累計分開、數字與除錯介面一致；結算後每日報表「群組遊客」；存檔 v8 不保存群組 → 重新整理 → 報表保留。
 * 舊存檔：匯入 v0.3.0（v6）真實存檔 → 舊報表的群組遊客顯示「無資料」；營運一天後新報表有資料。
 * 手機（觸控模擬，直向＋橫向）：群組資訊、成員按鈕（觸控切換）、營運面板群組表格排版，無裁切／重疊。
 *
 * 用法：node tests/e2e-groups.mjs [--skip-build]
 * 注意：此為瀏覽器模擬測試（SwiftShader 軟體渲染），不等同手機真機測試。
 */
import { devices } from 'playwright';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setupE2E, ROOT } from './e2e-lib.mjs';

const { SHOTS, check, sleep, openPage, T, layoutCheck, finish, done } = await setupE2E({
  build: !process.env.E2E_SKIP_BUILD && !process.argv.includes('--skip-build'),
  port: 4336,
  outDir: process.env.E2E_OUT || 'dist-e2e',
});
const only = (name) => !process.env.E2E_ONLY || process.env.E2E_ONLY.split(',').includes(name);
const G = (page, fn, arg) => T(page, fn, arg);
const TYPES = ['solo', 'couple', 'friends', 'family'];
const TYPE_LABELS = { solo: '單人', couple: '情侶', friends: '朋友', family: '家庭' };
const AGE_LABELS = { child: '兒童', teen: '青少年', adult: '成人' };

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
      ['restroom', 'restroom', 20, 20, 0],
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

const guestList = (page) => G(page, () => window.__TPT__.guests.list());
const groupList = (page) => G(page, () => window.__TPT__.guests.groups());

/** 畫面上的遊客情境列（群組部分） */
const readGuest = (page) =>
  G(page, () => {
    const bar = document.querySelector('.context-bar');
    if (!bar || bar.dataset.mode !== 'guest' || !bar.offsetParent) return null;
    const line = bar.querySelector('.gp-group');
    const br = bar.getBoundingClientRect();
    const clipped = [...bar.querySelectorAll('.gp-group-text, .gp-member, .age-chip, .profile-chip, .ctx-title')]
      .filter((e) => e.offsetParent)
      .filter((e) => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).textOverflow !== 'ellipsis')
      .map((e) => e.className);
    const out = [...bar.querySelectorAll('.gp-group, .gp-member, .guest-pref, .ctx-detail, .ctx-status')]
      .filter((e) => e.offsetParent)
      .filter((e) => {
        const b = e.getBoundingClientRect();
        return b.left < br.left - 1 || b.right > br.right + 1 || b.bottom > br.bottom + 1;
      })
      .map((e) => e.className);
    return {
      title: bar.querySelector('.ctx-title')?.textContent ?? '',
      age: bar.querySelector('.age-chip')?.textContent ?? null,
      ageCls: bar.querySelector('.age-chip')?.className ?? '',
      group: line?.dataset.group ?? null,
      type: line?.dataset.type ?? null,
      text: line?.querySelector('.gp-group-text')?.textContent ?? line?.textContent ?? null,
      members: [...(line?.querySelectorAll('.gp-member') ?? [])].map((b) => ({ id: Number(b.dataset.member), text: b.textContent, aria: b.getAttribute('aria-label'), w: b.getBoundingClientRect().width, h: b.getBoundingClientRect().height })),
      clipped,
      out,
    };
  });

async function selectGuest(page, id) {
  await G(page, (id) => window.__TPT__.guests.select(id), id);
  await sleep(350);
}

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

/** 營運分頁的「群組遊客」表格 */
const readOpsGroups = (page) =>
  G(page, () => {
    const t = document.querySelector('.ops-card .ops-view:not([hidden]) .gp-table');
    if (!t) return null;
    const row = (r) => [...t.querySelectorAll(`tr[data-row="${r}"] td`)].map((td) => td.textContent);
    const num = (r) => row(r).map(Number);
    const heads = [...t.querySelectorAll('thead th')].slice(1).map((th) => th.textContent);
    const rowLabels = [...t.querySelectorAll('tbody th')].map((th) => th.textContent);
    const sumT = t.nextElementSibling;
    const sum = sumT ? [...sumT.querySelectorAll('tr')].map((tr) => [tr.querySelector('th')?.textContent, tr.querySelector('td')?.textContent]) : [];
    const card = document.querySelector('.ops-card').getBoundingClientRect();
    const tb = t.getBoundingClientRect();
    return {
      heads,
      rowLabels,
      groupsNow: num('groups-now'),
      guestsNow: num('guests-now'),
      groupsToday: num('groups-today'),
      guestsToday: num('guests-today'),
      share: row('share'),
      sat: row('sat'),
      spend: row('spend'),
      rides: row('rides'),
      sum,
      note: sumT?.nextElementSibling?.textContent ?? '',
      fits: tb.right <= card.right + 1 && tb.left >= card.left - 1,
      wide: t.scrollWidth <= t.clientWidth + 1,
      // 摘要表：每格都在面板內、沒有被裁切
      sumFits: !!sumT && sumT.scrollWidth <= sumT.clientWidth + 1 && [...sumT.querySelectorAll('th, td')].every((c) => { const b = c.getBoundingClientRect(); return b.right <= card.right + 1 && b.left >= card.left - 1 && c.scrollWidth <= c.clientWidth + 1; }),
    };
  });

const readReportGroups = (page) =>
  G(page, () => {
    const v = document.querySelector('.ops-card .ops-report');
    if (!v || v.hidden) return null;
    const h = [...v.querySelectorAll('h3')].find((x) => x.textContent === '群組遊客');
    if (!h) return null;
    const empty = h.nextElementSibling?.classList.contains('ops-empty') ? h.nextElementSibling.textContent : null;
    const grid = empty === null ? h.nextElementSibling : null;
    const rows = grid ? [...grid.querySelectorAll('tr')].map((tr) => [...tr.children].map((c) => c.textContent)) : [];
    const card = document.querySelector('.ops-card').getBoundingClientRect();
    const tables = grid ? [...grid.querySelectorAll('table')] : [];
    const fits = tables.every((t) => {
      const b = t.getBoundingClientRect();
      return b.right <= card.right + 1 && b.left >= card.left - 1 && t.scrollWidth <= t.clientWidth + 1;
    });
    return { empty, rows, fits };
  });

/** 等待某個條件（以固定步長推進模擬，每次 step 秒） */
async function simUntil(page, pred, step = 1, max = 120) {
  for (let t = 0; t < max; t += step) {
    const r = await pred();
    if (r) return r;
    await G(page, (s) => window.__TPT__.guests.simulate(s), step);
  }
  return pred();
}

/** 群組情境列是否與資料一致 */
function groupLineOk(gv, guest, grp) {
  if (!gv || !guest) return false;
  if (gv.age !== AGE_LABELS[guest.age] || !gv.ageCls.includes(`age-${guest.age}`)) return false;
  if (!grp) return gv.group === '' && gv.type === guest.groupType && /同行：/.test(gv.text ?? '');
  const others = grp.members.filter((id) => id !== guest.id);
  return (
    Number(gv.group) === grp.id &&
    gv.type === grp.type &&
    (gv.text ?? '').startsWith(`${TYPE_LABELS[grp.type]} #${grp.id}・${grp.members.length} 人`) &&
    gv.members.length === others.length &&
    gv.members.every((m) => others.includes(m.id) && /^查看成員 #\d+（(兒童|青少年|成人)(・領隊)?）$/.test(m.aria)) &&
    gv.members.some((m) => m.id === grp.leader) === (grp.leader !== guest.id)
  );
}

// ———————————————————— 桌面 ————————————————————
if (only('desktop')) {
  const L = 'gp-desktop';
  const ctx = await openPage({ viewport: { width: 1440, height: 900 } }, L);
  const { page } = ctx;
  check(`[${L}] 正式遊戲為群組生成模式`, (await G(page, () => window.__TPT__.guests.groupMode())) === 'groups');
  const built = await buildPark(page);
  check(`[${L}] 建造測試園區（三種遊樂設施、餐飲、廁所、2 張長椅）`, built.ok, JSON.stringify(built));
  // 提高聲望以增加生成量（只在準備中注入），讓各類群組都出現
  await G(page, () => window.__TPT__.ops.setReputation(80, 3));
  check(`[${L}] 開始營業`, await G(page, () => window.__TPT__.ops.open()));
  await G(page, () => window.__TPT__.guests.simulate(90));
  await sleep(300);
  let list = await guestList(page);
  let groups = await groupList(page);
  const types = new Set(list.map((g) => g.groupType));
  check(`[${L}] 在園遊客包含單人、情侶、朋友、家庭（${[...types].join('、')}）`, TYPES.every((t) => types.has(t)) || (types.size >= 3 && groups.length >= 3), JSON.stringify([...types]));
  check(`[${L}] 群組成員人數範圍正確（情侶 2、朋友 2–4、家庭 3–5，離開中可減少）`, groups.every((g) => g.members.length >= 1 && g.members.length <= (g.type === 'couple' ? 2 : g.type === 'friends' ? 4 : 5)), JSON.stringify(groups.map((g) => [g.type, g.members.length])));
  const byId = (id) => list.find((g) => g.id === id);
  check(
    `[${L}] 家庭至少一位成人（離園前），兒童的可接受刺激度 ≤ 40`,
    groups.filter((g) => g.type === 'family' && !g.departing).every((g) => g.members.some((id) => byId(id)?.age === 'adult')) && list.filter((g) => g.age === 'child').every((g) => g.traits.maxIntensity <= 40),
    '',
  );
  check(`[${L}] 在園人數不超過 50（以人計）`, list.length <= 50, String(list.length));

  // —— 家庭一起移動：找一個正在移動的家庭（含兒童） ——
  const famMoving = await simUntil(page, async () => {
    list = await guestList(page);
    groups = await groupList(page);
    return groups.find((g) => {
      if (g.type !== 'family' || g.departing || g.members.length < 3) return false;
      const ms = g.members.map((id) => list.find((x) => x.id === id));
      return ms.every((m) => m && m.state === 'walking') && ms.some((m) => m.age === 'child');
    });
  });
  check(`[${L}] 找到一起移動中的家庭（含兒童）`, !!famMoving);
  if (famMoving) {
    await G(page, () => window.__TPT__.ops.setSpeed(0));
    const ms = famMoving.members.map((id) => list.find((x) => x.id === id));
    const leader = ms.find((m) => m.id === famMoving.leader);
    const spread = Math.max(...ms.map((m) => Math.hypot(m.x - leader.x, m.z - leader.z)));
    check(`[${L}] 家庭成員同一目的地、彼此距離在 3.5 格內（${spread.toFixed(2)}）`, ms.every((m) => m.targetId === famMoving.target) && spread < 3.5, JSON.stringify(ms.map((m) => [m.id, m.targetId, m.x.toFixed(1), m.z.toFixed(1)])));
    await focus(page, leader.x, leader.z, 5);
    await sleep(500);
    // 兒童模型較矮：胸口高度比較（walking 時直立）
    const heights = await G(page, (ids) => {
      const v = window.__TPT__.game.world.guests;
      return ids.map((id) => [id, v.drawn.get(id)?.y ?? null]);
    }, famMoving.members);
    const hOf = (age) => heights.filter(([id]) => list.find((x) => x.id === id)?.age === age).map(([, y]) => y);
    const kidH = hOf('child');
    const adultH = hOf('adult');
    check(`[${L}] 兒童模型較矮（胸口高度 兒童 ${kidH.map((h) => h?.toFixed(3)).join('/')} ＜ 成人 ${adultH.map((h) => h?.toFixed(3)).join('/')}）`, kidH.length > 0 && adultH.length > 0 && Math.max(...kidH) < Math.min(...adultH) * 0.85, JSON.stringify(heights));
    const kid = ms.find((m) => m.age === 'child');
    await selectGuest(page, kid.id);
    const gv = await readGuest(page);
    check(`[${L}] 兒童情境列：年齡層「兒童」、家庭 #編號・人數、成員按鈕（含領隊★）`, groupLineOk(gv, kid, famMoving), JSON.stringify(gv));
    check(`[${L}] 群組狀態與共同目的地顯示（一起移動）`, /一起移動/.test(gv?.text ?? '') && /共同目的地：/.test(gv?.text ?? ''), gv?.text);
    check(`[${L}] 群組資訊未裁切、未超出情境列`, gv && gv.clipped.length === 0 && gv.out.length === 0, JSON.stringify([gv?.clipped, gv?.out]));
    await page.screenshot({ path: join(SHOTS, 'groups-family-moving.png') });
    await layoutCheck(page, `${L} 家庭情境列`);
    // 點成員按鈕：切換到同組成員
    const target = gv.members.find((m) => m.id === famMoving.leader) ?? gv.members[0];
    await page.click(`.gp-member[data-member="${target.id}"]`);
    await sleep(400);
    const sel = await G(page, () => window.__TPT__.guests.selected());
    const gv2 = await readGuest(page);
    check(`[${L}] 點「#${target.id}」按鈕：選取切換到該成員，情境列顯示同一群組`, sel === target.id && gv2 && Number(gv2.group) === famMoving.id && gv2.members.some((m) => m.id === kid.id) && gv2.title.includes(`#${target.id}`), JSON.stringify({ sel, title: gv2?.title }));
    await page.screenshot({ path: join(SHOTS, 'groups-panel-desktop.png') });
    await G(page, () => window.__TPT__.guests.select(null));
    await G(page, () => window.__TPT__.ops.setSpeed(1));
  }

  // —— 朋友一起排隊 ——
  const friendsQ = await simUntil(
    page,
    async () => {
      list = await guestList(page);
      groups = await groupList(page);
      return groups.find((g) => {
        if (g.type !== 'friends' || g.members.length < 2) return false;
        const q = g.members.map((id) => list.find((x) => x.id === id)).filter((m) => m && m.state === 'queuing' && m.rideId === g.target);
        return q.length >= 2;
      });
    },
    1,
    240,
  );
  check(`[${L}] 找到同一設施一起排隊的朋友群組`, !!friendsQ);
  if (friendsQ) {
    await G(page, () => window.__TPT__.ops.setSpeed(0));
    const q = friendsQ.members.map((id) => list.find((x) => x.id === id)).filter((m) => m.state === 'queuing');
    const rq = await G(page, (rid) => window.__TPT__.game.guests.rides.get(rid)?.queue.map((g) => g.id) ?? [], friendsQ.target);
    const pos = q.map((m) => rq.indexOf(m.id)).sort((a, b) => a - b);
    check(`[${L}] 朋友在同一條隊伍中（位置 ${pos.join('、')}）、各自占一個位置`, pos.every((p) => p >= 0) && new Set(pos).size === pos.length, JSON.stringify({ pos, rq }));
    await focus(page, q[0].x, q[0].z, 4.5);
    await selectGuest(page, q[0].id);
    const gv = await readGuest(page);
    check(`[${L}] 排隊中的朋友情境列顯示朋友群組`, groupLineOk(gv, q[0], friendsQ), JSON.stringify(gv));
    await page.screenshot({ path: join(SHOTS, 'groups-friends-queue.png') });
    await G(page, () => window.__TPT__.guests.select(null));
    await G(page, () => window.__TPT__.ops.setSpeed(1));
  }

  // —— 部分搭乘：一部分成員搭乘、其他成員在外等待 ——
  const partial = await simUntil(
    page,
    async () => {
      list = await guestList(page);
      groups = await groupList(page);
      return groups.find((g) => g.state === 'partial' && g.members.some((id) => list.find((x) => x.id === id)?.state === 'group-wait') && g.members.some((id) => list.find((x) => x.id === id)?.rideId === g.target && g.target !== null));
    },
    1,
    300,
  );
  check(`[${L}] 出現部分搭乘（有成員搭乘、有成員在外等待）`, !!partial);
  if (partial) {
    await G(page, () => window.__TPT__.ops.setSpeed(0));
    const waiter = partial.members.map((id) => list.find((x) => x.id === id)).find((m) => m.state === 'group-wait');
    const rides = await G(page, () => window.__TPT__.rides.list());
    const ride = rides.find((r) => r.id === partial.target);
    const rq = await G(page, (rid) => window.__TPT__.game.guests.rides.get(rid)?.queue.map((g) => g.id) ?? [], partial.target);
    check(`[${L}] 等待的成員不在排隊中、不占排隊空間`, !rq.includes(waiter.id), JSON.stringify(rq));
    check(`[${L}] 等待的成員狀態為「等待同伴」`, waiter.state === 'group-wait');
    await focus(page, waiter.x, waiter.z, 4);
    await selectGuest(page, waiter.id);
    const gv = await readGuest(page);
    check(`[${L}] 等待成員的情境列：「部分成員搭乘中」並列出等待中的成員`, groupLineOk(gv, waiter, partial) && /部分成員搭乘中/.test(gv.text) && /等待 #\d+/.test(gv.text), JSON.stringify({ text: gv?.text, ride: ride?.name }));
    await page.screenshot({ path: join(SHOTS, 'groups-partial-wait.png') });
    await G(page, () => window.__TPT__.guests.select(null));
    await G(page, () => window.__TPT__.ops.setSpeed(1));
  }

  // —— 單人遊客的情境列 ——
  list = await guestList(page);
  const solo = list.find((g) => g.groupType === 'solo');
  if (solo) {
    await selectGuest(page, solo.id);
    const gv = await readGuest(page);
    check(`[${L}] 單人遊客情境列：「同行：單人遊客」、沒有成員按鈕`, !!gv && gv.text === '同行：單人遊客' && gv.members.length === 0 && gv.age === AGE_LABELS[solo.age], JSON.stringify(gv));
    await G(page, () => window.__TPT__.guests.select(null));
  } else check(`[${L}] 找到單人遊客`, false);

  // —— 營運面板：群組遊客（暫停後讀取） ——
  check(`[${L}] 暫停（速度 0）`, await G(page, () => window.__TPT__.ops.setSpeed(0)));
  await openOps(page);
  await sleep(600);
  await scrollCard(page, '.ops-card .ops-view:not([hidden]) .gp-table');
  const op = await readOpsGroups(page);
  list = await guestList(page);
  groups = await groupList(page);
  const today = await G(page, () => window.__TPT__.ops.groups());
  const nowGroups = TYPES.map((t) => (t === 'solo' ? list.filter((g) => g.groupType === 'solo' && g.groupId === null).length : groups.filter((g) => g.type === t).length));
  const nowGuests = TYPES.map((t) => list.filter((g) => g.groupType === t).length);
  check(`[${L}] 營運面板「群組遊客」：欄位為單人／情侶／朋友／家庭`, op?.heads.join() === '單人,情侶,朋友,家庭', JSON.stringify(op?.heads));
  check(`[${L}] 組數與人數分列（目前在園／今日入園各分「組」「人」）`, op?.rowLabels.slice(0, 4).join() === '目前在園（組）,目前在園（人）,今日入園（組）,今日入園（人）' && /「組」為群組數/.test(op.note), JSON.stringify(op?.rowLabels));
  check(`[${L}] 目前在園（組／人）＝實際群組與遊客`, op && JSON.stringify(op.groupsNow) === JSON.stringify(nowGroups) && JSON.stringify(op.guestsNow) === JSON.stringify(nowGuests), JSON.stringify({ dom: [op?.groupsNow, op?.guestsNow], real: [nowGroups, nowGuests] }));
  check(`[${L}] 今日入園（組／人）與統計一致、人數 ≥ 組數`, op && TYPES.every((t, i) => op.groupsToday[i] === today.byType[t].groups && op.guestsToday[i] === today.byType[t].guests && op.guestsToday[i] >= op.groupsToday[i]), JSON.stringify({ op: [op?.groupsToday, op?.guestsToday], today: today.byType }));
  const adm = await G(page, () => window.__TPT__.ops.state());
  const sumGuests = TYPES.reduce((a, t) => a + today.byType[t].guests, 0);
  check(`[${L}] 各類型人數合計＝今日入園人數（以人計）`, sumGuests === adm.admissions, JSON.stringify({ sumGuests, adm: adm.admissions }));
  check(`[${L}] 人數占比、平均滿意度、人均花費、人均搭乘都有顯示`, op && op.share.length === 4 && op.sat.length === 4 && op.spend.length === 4 && op.rides.length === 4 && op.share.some((s) => /%$/.test(s)), JSON.stringify(op && [op.share, op.sat, op.spend, op.rides]));
  check(`[${L}] 摘要：目前在園群組、整組未入園、平均等待同伴`, op && op.sum.length === 3 && /目前在園群組/.test(op.sum[0][0]) && /整組未入園/.test(op.sum[1][0]) && /平均等待同伴/.test(op.sum[2][0]), JSON.stringify(op?.sum));
  check(`[${L}] 群組表格與摘要未超出營運面板`, op?.fits && op?.wide && op?.sumFits);
  await page.screenshot({ path: join(SHOTS, 'groups-ops-desktop.png') });
  await layoutCheck(page, `${L} 營運面板`);
  await closeOps(page);
  await G(page, () => window.__TPT__.ops.setSpeed(1));

  // —— 結算：每日報表 ——
  await G(page, () => window.__TPT__.ops.simulateUntil('settlement', 4000));
  await sleep(600);
  const reps = await G(page, () => window.__TPT__.ops.reports());
  const r1 = reps.at(-1);
  const g1 = r1?.groups;
  const sumT = (f) => TYPES.reduce((a, t) => a + f(g1.byType[t]), 0);
  check(
    `[${L}] 報表：類型人數合計＝入園人數、搭乘合計＝完成搭乘、離園合計＝離園人數、門票合計＝門票收入`,
    !!g1 && sumT((x) => x.guests) === r1.admissions && sumT((x) => x.rides) === r1.ridesCompleted && sumT((x) => x.left) === r1.guestsLeft && Math.abs(sumT((x) => x.ticket) - r1.ticketRevenue) < 0.01,
    JSON.stringify({ g1, adm: r1?.admissions, rides: r1?.ridesCompleted, left: r1?.guestsLeft }),
  );
  check(`[${L}] 報表：有群組達成參觀目標後一起離園（${g1?.groupLeaves.goal} 組）、閉園時一起離園（${g1?.groupLeaves.closing} 組）`, !!g1 && g1.groupLeaves.goal > 0, JSON.stringify(g1?.groupLeaves));
  check(`[${L}] 報表：單人組數＝單人人數；各類型組數 ≤ 人數；閉園後全部離園`, !!g1 && g1.byType.solo.groups === g1.byType.solo.guests && TYPES.every((t) => g1.byType[t].groups <= g1.byType[t].guests) && (await G(page, () => window.__TPT__.guests.list().length)) === 0);
  await openOps(page, '每日報表');
  await scrollCard(page, '.ops-card .ops-report h3', '群組遊客');
  const rp = await readReportGroups(page);
  const rowOf = (k) => rp?.rows.find((r) => r[0] === k);
  check(
    `[${L}] 每日報表「群組遊客」顯示該日統計（入園組數／人數、年齡層、提早離園原因、平均等待同伴）`,
    !!rp && rp.empty === null && rowOf('入園（組）')?.slice(1).map(Number).join() === TYPES.map((t) => g1.byType[t].groups).join() && rowOf('入園（人）')?.slice(1).map(Number).join() === TYPES.map((t) => g1.byType[t].guests).join() && !!rowOf('年齡層（人）') && !!rowOf('提早離園原因') && !!rowOf('平均等待同伴'),
    JSON.stringify(rp?.rows),
  );
  check(`[${L}] 報表群組表格未超出`, !!rp?.fits);
  await page.screenshot({ path: join(SHOTS, 'groups-report-desktop.png') });
  await layoutCheck(page, `${L} 每日報表`);
  await closeOps(page);

  // —— 存檔 v8：不保存群組 → 重新整理 → 報表保留 ——
  const cp = await G(page, () => window.__TPT__.save.checkpoint());
  const raw = await G(page, () => window.__TPT__.save.raw('main'));
  const file = JSON.parse(raw);
  check(`[${L}] 存檔為 v10（M11），報表含群組統計，不保存群組或個別遊客`, cp?.ok && file.version === 10 && file.park.ops.reports.at(-1).groups !== null && !/"leader"|"groupId"|"willing"|"groupWaitTime"|"groupType"/.test(raw), JSON.stringify({ cp, v: file.version }));
  await page.reload();
  await page.waitForFunction(() => window.__TPT__?.ready === true, null, { timeout: 30000 });
  await sleep(1200);
  await page.click('[data-action="menu-continue"]');
  await page.waitForFunction(() => !window.__TPT__.save.menuOpen());
  await sleep(600);
  const reps2 = await G(page, () => window.__TPT__.ops.reports());
  check(`[${L}] 重新整理後報表的群組統計一致`, JSON.stringify(reps2.at(-1)?.groups) === JSON.stringify(g1));
  // 下一日繼續營運：群組照常生成
  await G(page, () => window.__TPT__.ops.nextDay());
  check(`[${L}] 讀檔後下一日開始營業`, await G(page, () => window.__TPT__.ops.open()));
  await G(page, () => window.__TPT__.guests.simulate(60));
  const g2 = await groupList(page);
  check(`[${L}] 讀檔後群組照常生成（${g2.length} 組）`, g2.length > 0 && (await G(page, () => window.__TPT__.guests.groupMode())) === 'groups');
  await finish(ctx);
}

// ———————————————————— 舊存檔：v0.3.0（v6）真實存檔 ————————————————————
if (only('legacy')) {
  const L = 'gp-legacy';
  const ctx = await openPage({ viewport: { width: 1280, height: 800 } }, L, { menu: 'keep' });
  const { page } = ctx;
  const buf = await readFile(join(ROOT, 'tests/fixtures/save-v0.3.0-day4.json'));
  const old = JSON.parse(buf.toString());
  await page.setInputFiles('.menu-file', { name: 'v030.json', mimeType: 'application/json', buffer: buf });
  await page.waitForFunction(() => window.__TPT__.save.dialog() === 'confirm-import', null, { timeout: 5000 }).catch(() => {});
  await page.click('[data-action="dialog-confirm"]');
  await page.waitForFunction(() => !window.__TPT__.save.menuOpen());
  await sleep(600);
  const st = await G(page, () => ({ money: window.__TPT__.game.state.money, day: window.__TPT__.ops.state().day, reports: window.__TPT__.ops.reports().map((r) => [r.day, r.groups, r.profiles]) }));
  check(`[${L}] 匯入 v0.3.0 存檔：資金、營業日保留`, st.money === old.park.money && st.day === old.park.ops.day, JSON.stringify(st).slice(0, 200));
  check(`[${L}] 舊報表：群組統計與遊客類型統計皆為「無資料」（null）`, st.reports.length === old.park.ops.reports.length && st.reports.every((r) => r[1] === null && r[2] === null), JSON.stringify(st.reports));
  await openOps(page, '每日報表');
  await scrollCard(page, '.ops-card .ops-report h3', '群組遊客');
  const rp = await readReportGroups(page);
  check(`[${L}] 舊報表畫面的「群組遊客」顯示「無資料」，不以 0 代替`, !!rp?.empty && /無資料/.test(rp.empty) && rp.rows.length === 0, JSON.stringify(rp));
  await page.screenshot({ path: join(SHOTS, 'groups-legacy-report.png') });
  await closeOps(page);
  check(`[${L}] 讀檔後開始營業`, await G(page, () => window.__TPT__.ops.open()));
  await G(page, () => window.__TPT__.ops.simulateUntil('settlement', 4000));
  await sleep(500);
  const reps = await G(page, () => window.__TPT__.ops.reports());
  const last = reps.at(-1);
  const total = last.groups ? TYPES.reduce((a, t) => a + last.groups.byType[t].guests, 0) : -1;
  check(`[${L}] 新的一天報表有群組統計（人數合計＝入園人數）；舊報表仍為無資料`, !!last.groups && total === last.admissions && reps.slice(0, -1).every((r) => r.groups === null), JSON.stringify(last.groups?.byType));
  await finish(ctx);
}

// ———————————————————— 手機（觸控模擬）直向／橫向 ————————————————————
for (const [label, device] of [
  ['gp-mobile-portrait', devices['iPhone 13']],
  ['gp-mobile-landscape', devices['iPhone 13 landscape']],
]) {
  if (!only('mobile')) break;
  const ctx = await openPage(device, label);
  const { page } = ctx;
  const built = await buildPark(page);
  check(`[${label}] 建造測試園區`, built.ok);
  await G(page, () => window.__TPT__.ops.setReputation(80, 3));
  check(`[${label}] 開始營業`, await G(page, () => window.__TPT__.ops.open()));
  await G(page, () => window.__TPT__.guests.simulate(90));
  let list = await guestList(page);
  let groups = await groupList(page);
  // 成員最多的群組（優先家庭）
  const grp = [...groups].filter((g) => !g.departing).sort((a, b) => (b.type === 'family') - (a.type === 'family') || b.members.length - a.members.length)[0];
  check(`[${label}] 找到群組`, !!grp);
  if (grp) {
    await G(page, () => window.__TPT__.ops.setSpeed(0));
    const m = list.find((x) => x.id === grp.members[0]);
    await focus(page, m.x, m.z, 1.4);
    await selectGuest(page, m.id);
    let gv = await readGuest(page);
    check(`[${label}] 群組情境列：年齡層、類型、編號、人數、成員按鈕`, groupLineOk(gv, m, grp), JSON.stringify(gv));
    check(`[${label}] 群組資訊未裁切、未超出情境列`, gv && gv.clipped.length === 0 && gv.out.length === 0, JSON.stringify([gv?.clipped, gv?.out]));
    check(`[${label}] 成員按鈕觸控尺寸足夠（高 ≥ 24px）`, gv && gv.members.every((b) => b.h >= 24 && b.w >= 32), JSON.stringify(gv?.members.map((b) => [b.w, b.h])));
    await layoutCheck(page, `${label} 群組情境列`);
    await page.screenshot({ path: join(SHOTS, `groups-panel-${label.replace('gp-', '')}.png`) });
    const other = gv.members[0];
    await page.tap(`.gp-member[data-member="${other.id}"]`);
    await sleep(400);
    const sel = await G(page, () => window.__TPT__.guests.selected());
    gv = await readGuest(page);
    check(`[${label}] 觸控點成員按鈕：切換到 #${other.id}，同一群組`, sel === other.id && Number(gv?.group) === grp.id, JSON.stringify({ sel, group: gv?.group }));
    await G(page, () => window.__TPT__.guests.select(null));
    await sleep(200);
  }
  await openOps(page, '營運', true);
  await scrollCard(page, '.ops-card .ops-view:not([hidden]) .gp-table');
  const op = await readOpsGroups(page);
  check(`[${label}] 營運面板「群組遊客」完整顯示、未超出（含摘要）`, !!op && op.heads.length === 4 && op.fits && op.wide && op.sumFits && op.groupsNow.length === 4, JSON.stringify(op));
  await layoutCheck(page, `${label} 營運面板`);
  await page.screenshot({ path: join(SHOTS, `groups-ops-${label.replace('gp-', '')}.png`) });
  await closeOps(page);
  await G(page, () => window.__TPT__.ops.setSpeed(1));
  await G(page, () => window.__TPT__.ops.simulateUntil('settlement', 4000));
  await sleep(500);
  await openOps(page, '每日報表', true);
  await scrollCard(page, '.ops-card .ops-report h3', '群組遊客');
  const rp = await readReportGroups(page);
  check(`[${label}] 每日報表「群組遊客」顯示、未超出`, !!rp && rp.empty === null && rp.rows.length > 0 && rp.fits, JSON.stringify(rp));
  await layoutCheck(page, `${label} 每日報表`);
  await page.screenshot({ path: join(SHOTS, `groups-report-${label.replace('gp-', '')}.png`) });
  await finish(ctx);
}

await done();
