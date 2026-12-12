/**
 * Tiny Park Tycoon — M09-A 遊樂設施體驗評分瀏覽器驗收測試（Playwright）。
 *
 * 桌面：建造選單選擇三種遊樂設施 → 建造預覽顯示樂趣度／刺激度／暈眩度（數值、量條、程度、說明）；
 *   已建設施面板「體驗」分頁與建造選單數值一致；三項評分色系不同；新建、移動、升級、更換外觀後評分不變；
 *   營運一天（收費＝人次×票價、運轉時間仍依升級）；存檔不新增評分欄位（M09-B 起為 v7，仍不含評分）→ 重新整理 → 繼續遊戲評分一致。
 * 舊存檔：匯入 M08-B（v5）真實存檔 → 評分正確、升級／外觀保留。
 * 手機（觸控模擬，直向＋橫向）：建造預覽與「體驗」分頁排版、無裁切／重疊。
 *
 * 用法：node tests/e2e-ratings.mjs [--skip-build]
 * 注意：此為瀏覽器模擬測試（SwiftShader 軟體渲染），不等同手機真機測試。
 */
import { devices } from 'playwright';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setupE2E, ROOT } from './e2e-lib.mjs';

const { SHOTS, check, sleep, openPage, T, tileScreen, layoutCheck, finish, done } = await setupE2E({
  build: !process.env.E2E_SKIP_BUILD && !process.argv.includes('--skip-build'),
  port: 4334,
  outDir: process.env.E2E_OUT || 'dist-e2e',
});
const only = (name) => !process.env.E2E_ONLY || process.env.E2E_ONLY.split(',').includes(name);
const G = (page, fn, arg) => T(page, fn, arg);

const EXPECT = {
  carousel: { excitement: 45, intensity: 15, nausea: 10, bands: ['中等', '極低', '極低'], note: '低刺激、適合輕鬆搭乘' },
  'ferris-wheel': { excitement: 55, intensity: 20, nausea: 8, bands: ['中等', '低', '極低'], note: '低刺激、觀景及休閒' },
  'pirate-ship': { excitement: 70, intensity: 65, nausea: 50, bands: ['高', '高', '中等'], note: '高刺激、較高暈眩感' },
};
const KEYS = ['excitement', 'intensity', 'nausea'];
const same = (a, b) => !!a && !!b && KEYS.every((k) => a[k] === b[k]);
const matches = (r, id) => !!r && KEYS.every((k) => r[k] === EXPECT[id][k]);

/** 畫面上的評分區塊（建造預覽或「體驗」分頁） */
const readPane = (page) =>
  G(page, () => {
    const box = document.querySelector('.context-bar .ride-exp');
    if (!box || !box.offsetParent) return null;
    const rows = [...box.querySelectorAll('.exp-row')].map((r) => ({
      key: r.dataset.rating,
      band: r.querySelector('.exp-band')?.textContent,
      num: Number(r.querySelector('.exp-num')?.textContent),
      label: r.querySelector('.exp-k')?.textContent,
      width: parseFloat(r.querySelector('.exp-fill')?.style.width ?? 'NaN'),
      aria: r.querySelector('.exp-bar')?.getAttribute('aria-label'),
      color: getComputedStyle(r.querySelector('.exp-fill')).backgroundColor,
      clipped: [...r.querySelectorAll('.exp-k span, .exp-num, .exp-band')].some((e) => e.scrollWidth > e.clientWidth + 1),
      overflow: (() => {
        const rb = r.getBoundingClientRect();
        return [...r.children].some((c) => {
          const b = c.getBoundingClientRect();
          return b.left < rb.left - 1 || b.right > rb.right + 1;
        });
      })(),
    }));
    // 「體驗」分頁的說明在區塊內；建造預覽（精簡版）的說明在資訊標籤列
    const chip = document.querySelector('.context-bar .ctx-meta .exp-chip');
    const note = box.classList.contains('compact') ? (chip && chip.offsetParent ? chip.textContent : '') : (box.querySelector('.exp-note')?.textContent ?? '');
    return { ride: box.dataset.ride, compact: box.classList.contains('compact'), note, rows };
  });
const paneValues = (p) => (p ? Object.fromEntries(p.rows.map((r) => [r.key, r.num])) : null);
const paneOk = (p, id) =>
  !!p &&
  p.ride === id &&
  p.note === EXPECT[id].note &&
  p.rows.length === 3 &&
  p.rows.map((r) => r.key).join() === KEYS.join() &&
  p.rows.map((r) => r.label).join() === '樂趣度,刺激度,暈眩度' &&
  p.rows.every((r, i) => r.num === EXPECT[id][KEYS[i]] && r.band === EXPECT[id].bands[i] && Math.abs(r.width - r.num) < 1e-6 && r.aria === `${r.label} ${r.num}，${r.band}`);
const noClip = (p) => !!p && p.rows.every((r) => !r.clipped && !r.overflow);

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
    const ok = [g.buildings.buildPath(path, { x: 15, z: 29 }, { x: 15, z: 18 }).ok, g.buildings.buildPath(path, { x: 8, z: 18 }, { x: 24, z: 18 }).ok];
    const ids = {};
    for (const [key, id, x, z] of [
      ['carousel', 'carousel', 16, 14],
      ['wheel', 'ferris-wheel', 8, 15],
      ['ship', 'pirate-ship', 20, 15],
    ]) {
      const r = g.buildings.place(def(id), x, z, 0);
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
  await sleep(400);
}

/** 由建造選單選擇項目（點分類 → 點項目），並把預覽移到 (x, z) */
async function pickRide(page, id, x, z, coarse = false) {
  if (!(await page.locator(`.build-tray [data-facility="${id}"]`).isVisible())) {
    if (coarse) await page.tap('.dock-btn[data-category="ride"]');
    else await page.click('.dock-btn[data-category="ride"]');
    await sleep(200);
  }
  if (coarse) await page.tap(`.build-tray [data-facility="${id}"]`);
  else await page.click(`.build-tray [data-facility="${id}"]`);
  await sleep(200);
  const p = await tileScreen(page, x, z);
  if (!coarse) await page.mouse.move(p.x, p.y);
  await sleep(300);
}

async function openExp(page, id, coarse = false) {
  await G(page, (id) => window.__TPT__.game.build.inspect(id), id);
  await sleep(250);
  if (coarse) await page.tap('.ctx-tab[data-tab="exp"]');
  else await page.click('.ctx-tab[data-tab="exp"]');
  await sleep(250);
}

const tabsFit = (page) =>
  G(page, () => [...document.querySelectorAll('.ctx-tab')].filter((b) => b.offsetParent).map((b) => [b.textContent, b.scrollWidth <= b.clientWidth + 1, Math.round(b.getBoundingClientRect().width)]));

// ———————————————————— 桌面 ————————————————————
if (only('desktop')) {
  const L = 'rate-desktop';
  const ctx = await openPage({ viewport: { width: 1440, height: 900 } }, L);
  const { page } = ctx;
  const built = await buildPark(page);
  check(`[${L}] 建造測試園區`, built.ok, JSON.stringify(built));
  const { carousel, wheel, ship } = built.ids;

  // —— 共用評分介面：三種設施類型 ——
  const types = await G(page, () => ['carousel', 'ferris-wheel', 'pirate-ship', 'burger-shop', 'stone-path'].map((id) => window.__TPT__.rides.typeRatings(id)));
  check(`[${L}] 設施類型評分：旋轉木馬 45/15/10、摩天輪 55/20/8、海盜船 70/65/50`, matches(types[0]?.ratings, 'carousel') && matches(types[1]?.ratings, 'ferris-wheel') && matches(types[2]?.ratings, 'pirate-ship'), JSON.stringify(types.slice(0, 3).map((t) => t?.ratings)));
  check(`[${L}] 非遊樂設施沒有評分（餐飲、道路）`, types[3] === null && types[4] === null);

  // —— 建造選單：選擇設施 → 預覽顯示評分 ——
  await focus(page, 16, 8, 1.4);
  const build = {};
  for (const [id, x, z] of [
    ['carousel', 6, 6],
    ['ferris-wheel', 12, 6],
    ['pirate-ship', 20, 6],
  ]) {
    await pickRide(page, id, x, z);
    const p = await readPane(page);
    build[id] = paneValues(p);
    check(`[${L}] 建造選單「${EXPECT[id].note}」：${id} 的三項評分、量條、程度與說明（精簡版）`, paneOk(p, id) && p.compact, JSON.stringify(p));
    if (id === 'carousel') await page.screenshot({ path: join(SHOTS, 'ratings-build-carousel.png') });
  }
  await page.keyboard.press('Escape');
  await sleep(200);

  // —— 已建設施面板「體驗」分頁 ——
  const panel = {};
  const colors = new Set();
  for (const [key, id, defId] of [
    ['carousel', carousel, 'carousel'],
    ['wheel', wheel, 'ferris-wheel'],
    ['ship', ship, 'pirate-ship'],
  ]) {
    await openExp(page, id);
    const p = await readPane(page);
    const api = await G(page, (id) => window.__TPT__.rides.ratings(id), id);
    panel[defId] = paneValues(p);
    p?.rows.forEach((r) => colors.add(`${r.key}:${r.color}`));
    const tabSel = await page.getAttribute('.ctx-tab[data-tab="exp"]', 'aria-selected');
    const detailHidden = await G(page, () => getComputedStyle(document.querySelector('.ctx-detail')).display === 'none');
    check(`[${L}] 設施面板「體驗」分頁（${key}）：數值與建造選單、評分介面一致`, paneOk(p, defId) && !p.compact && same(panel[defId], build[defId]) && same(api, build[defId]) && tabSel === 'true' && detailHidden, JSON.stringify({ p: panel[defId], api }));
    await page.screenshot({ path: join(SHOTS, `ratings-panel-${defId}.png`) });
    await layoutCheck(page, `${L} 體驗分頁 ${key}`);
  }
  const fills = [...colors].map((c) => c.split(':')[1]);
  const perKey = KEYS.map((k) => [...colors].filter((c) => c.startsWith(k + ':')).map((c) => c.split(':')[1]));
  check(`[${L}] 三項評分色系不同，且各設施同一評分顏色一致（不依數值高低變色）`, perKey.every((l) => l.length === 1) && new Set(perKey.map((l) => l[0])).size === 3, JSON.stringify([...new Set(fills)]));
  const st = await page.locator('.context-bar .ctx-status').innerText();
  check(`[${L}] 體驗分頁說明：升級與外觀不改變評分；刺激度不是越高越好、暈眩度不是品質分數`, /升級與外觀不改變/.test(st) && /不是越高越好/.test(st) && /不是品質分數/.test(st), st);
  check(`[${L}] 分頁：營運／體驗／升級／外觀`, (await tabsFit(page)).map((t) => t[0]).join() === '營運,體驗,升級,外觀');

  // —— 新建、移動、升級、外觀後評分不變 ——
  await G(page, () => window.__TPT__.ops.setReputation(90, 4));
  await G(page, () => window.__TPT__.land.setFunds(200000));
  await sleep(300);
  const before = await G(page, () => window.__TPT__.rides.list().map((r) => [r.id, r.ratings]));
  const changes = await G(
    page,
    ([carousel, ship]) => {
      const t = window.__TPT__;
      const g = t.game;
      g.build.selectFacility('carousel');
      const def = g.build.state.def;
      g.build.cancel();
      const extra = g.buildings.place(def, 2, 4, 1);
      const moved = g.buildings.move(carousel, 16, 6, 2);
      g.guests.worldChanged();
      const up = [t.rides.upgrade(ship, 'speed', 1), t.rides.upgrade(ship, 'structure', 1), t.rides.upgrade(ship, 'comfort', 1), t.rides.upgrade(ship, 'speed', 2)];
      const skin = t.rides.applySkin(ship, 'steam');
      return { extra: extra.ok ? extra.placement.id : extra.reason, moved: moved.ok, up: up.map((u) => u.ok), skin: skin.ok };
    },
    [carousel, ship],
  );
  await sleep(300);
  const after = await G(page, () => window.__TPT__.rides.list().map((r) => [r.id, r.ratings, r.upgrades, r.skin, r.duration, r.baseDuration, r.wear, r.baseWear]));
  const shipAfter = after.find((r) => r[0] === ship);
  const extraR = after.find((r) => r[0] === changes.extra);
  check(`[${L}] 新建第二座旋轉木馬：評分相同`, typeof changes.extra === 'number' && matches(extraR?.[1], 'carousel'), JSON.stringify(changes));
  check(`[${L}] 移動旋轉木馬後評分不變`, changes.moved && matches(after.find((r) => r[0] === carousel)?.[1], 'carousel'));
  check(`[${L}] 海盜船升級（營運效率 2 階、結構、舒適）與蒸氣外觀後評分不變`, changes.up.every(Boolean) && changes.skin && matches(shipAfter?.[1], 'pirate-ship') && shipAfter[3] === 'steam', JSON.stringify(shipAfter));
  check(`[${L}] 升級效果保留：運轉時間與磨損減少（評分不重複計算）`, shipAfter[4] < shipAfter[5] && shipAfter[6] < shipAfter[7], JSON.stringify(shipAfter.slice(4)));
  check(`[${L}] 其他設施評分不受影響`, before.every(([id, r]) => same(r, after.find((a) => a[0] === id)?.[1])));
  await openExp(page, ship);
  let p = await readPane(page);
  check(`[${L}] 升級／外觀後「體驗」分頁仍為 70/65/50`, paneOk(p, 'pirate-ship'), JSON.stringify(paneValues(p)));
  await openExp(page, changes.extra);
  p = await readPane(page);
  check(`[${L}] 新建設施的「體驗」分頁正確`, paneOk(p, 'carousel'));
  await page.keyboard.press('Escape');

  // —— 營運一天：收費與運轉不受評分影響 ——
  await G(page, () => {
    const g = window.__TPT__.game;
    g.build.selectFacility('stone-path');
    const path = g.build.state.def;
    g.build.cancel();
    g.buildings.buildPath(path, { x: 4, z: 8 }, { x: 24, z: 8 });
    g.buildings.buildPath(path, { x: 4, z: 8 }, { x: 4, z: 18 });
    g.guests.worldChanged();
  });
  check(`[${L}] 開始營業`, await G(page, () => window.__TPT__.ops.open()));
  await G(page, () => window.__TPT__.ops.simulateUntil('settlement', 4000));
  await sleep(500);
  const ops = await G(page, () => window.__TPT__.rides.list().map((r) => ({ id: r.id, served: r.served, revenue: r.revenue, price: r.price, runs: r.runs, ratings: r.ratings })));
  // 移動後的旋轉木馬與新建設施不一定連通道路，只要求原本連通的摩天輪與升級後的海盜船有搭乘
  check(`[${L}] 營運一天：設施有搭乘，收入＝人次×票價（升級後的海盜船照常營運）`, ops.filter((r) => r.served > 0).length >= 2 && ops.find((r) => r.id === ship)?.served > 0 && ops.every((r) => r.revenue === r.served * r.price), JSON.stringify(ops.map((r) => [r.id, r.served, r.revenue, r.price])));
  check(`[${L}] 營運後評分不變（評分不隨時間改變）`, ops.every((r) => same(r.ratings, after.find((a) => a[0] === r.id)?.[1])));

  // —— 存檔：不新增評分欄位（v7）→ 重新整理 → 繼續遊戲 ——
  const cp = await G(page, () => window.__TPT__.save.checkpoint());
  const raw = await G(page, () => window.__TPT__.save.raw('main'));
  const file = JSON.parse(raw);
  // M09-B：存檔 v7 的拒絕原因新增 intensity（刺激度不合的人數），不是設施評分；設施資料仍不得含評分欄位
  const rideKeys = JSON.stringify([file.park.rides, file.park.placements]);
  check(`[${L}] 存檔為 v7（M09-B），沒有評分欄位（由設施類型推導）`, cp?.ok && file.version === 7 && !/"excitement"|"ratings"/.test(raw) && !/excitement|intensity|nausea|ratings/.test(rideKeys), JSON.stringify({ cp, v: file.version }));
  const snap = await G(page, () => ({ rides: window.__TPT__.rides.list().map((r) => [r.id, r.ratings, r.upgrades, r.skin, r.durability, r.price]), owned: window.__TPT__.land.owned(), rep: window.__TPT__.ops.reputation().maxLevel, money: window.__TPT__.game.state.money }));
  await page.reload();
  await page.waitForFunction(() => window.__TPT__?.ready === true, null, { timeout: 30000 });
  await sleep(1200);
  await page.click('[data-action="menu-continue"]');
  await page.waitForFunction(() => !window.__TPT__.save.menuOpen());
  await sleep(800);
  const snap2 = await G(page, () => ({ rides: window.__TPT__.rides.list().map((r) => [r.id, r.ratings, r.upgrades, r.skin, r.durability, r.price]), owned: window.__TPT__.land.owned(), rep: window.__TPT__.ops.reputation().maxLevel, money: window.__TPT__.game.state.money }));
  check(`[${L}] 重新整理後：評分、升級、外觀、耐久、票價、土地、等級與資金一致`, JSON.stringify(snap) === JSON.stringify(snap2), JSON.stringify(snap2).slice(0, 300));
  await openExp(page, ship);
  p = await readPane(page);
  check(`[${L}] 重新整理後「體驗」分頁正確`, paneOk(p, 'pirate-ship'));
  await finish(ctx);
}

// ———————————————————— 舊存檔：M08-B（v5）真實存檔 ————————————————————
if (only('legacy')) {
  const L = 'rate-legacy';
  const ctx = await openPage({ viewport: { width: 1280, height: 800 } }, L, { menu: 'keep' });
  const { page } = ctx;
  const buf = await readFile(join(ROOT, 'tests/fixtures/save-m08b-day4.json'));
  const old = JSON.parse(buf.toString());
  await page.setInputFiles('.menu-file', { name: 'm08b.json', mimeType: 'application/json', buffer: buf });
  await page.waitForFunction(() => window.__TPT__.save.dialog() === 'confirm-import', null, { timeout: 5000 }).catch(() => {});
  await page.click('[data-action="dialog-confirm"]');
  await page.waitForFunction(() => !window.__TPT__.save.menuOpen());
  await sleep(600);
  const rides = await G(page, () => window.__TPT__.rides.list().map((r) => ({ id: r.id, def: window.__TPT__.game.buildings.get(r.id).def.id, ratings: r.ratings, upgrades: r.upgrades, skin: r.skin })));
  check(`[${L}] 匯入 M08-B 存檔：每座設施評分依類型正確`, rides.length === old.park.rides.length && rides.every((r) => matches(r.ratings, r.def)), JSON.stringify(rides.map((r) => [r.def, r.ratings])));
  check(`[${L}] 升級與外觀保留`, JSON.stringify(rides.map((r) => [r.id, r.upgrades, r.skin])) === JSON.stringify(old.park.rides.map((r) => [r.id, r.upgrades, r.skin])));
  const ship = rides.find((r) => r.def === 'pirate-ship');
  await openExp(page, ship.id);
  const p = await readPane(page);
  check(`[${L}] 舊存檔設施「體驗」分頁正確`, paneOk(p, 'pirate-ship'));
  await finish(ctx);
}

// ———————————————————— 手機（觸控模擬）直向／橫向 ————————————————————
for (const [label, device] of [
  ['rate-mobile-portrait', devices['iPhone 13']],
  ['rate-mobile-landscape', devices['iPhone 13 landscape']],
]) {
  if (!only('mobile')) break;
  const ctx = await openPage(device, label);
  const { page } = ctx;
  const built = await buildPark(page);
  check(`[${label}] 建造測試園區`, built.ok);
  await focus(page, 14, 8, 1.2);
  await pickRide(page, 'pirate-ship', 20, 6, true);
  const tp = await tileScreen(page, 20, 6);
  if (await G(page, (p) => document.elementFromPoint(p.x, p.y)?.classList.contains('game-canvas'), tp)) await page.touchscreen.tap(tp.x, tp.y);
  await sleep(300);
  let p = await readPane(page);
  check(`[${label}] 建造預覽：海盜船評分與說明`, paneOk(p, 'pirate-ship') && noClip(p), JSON.stringify(p?.rows.map((r) => [r.num, r.band, r.clipped, r.overflow])));
  await layoutCheck(page, `${label} 建造預覽`);
  await page.screenshot({ path: join(SHOTS, `ratings-${label.replace('rate-', '')}-build.png`) });
  await G(page, () => window.__TPT__.game.build.cancel());
  await sleep(200);
  for (const [key, id, defId] of [
    ['ship', built.ids.ship, 'pirate-ship'],
    ['carousel', built.ids.carousel, 'carousel'],
    ['wheel', built.ids.wheel, 'ferris-wheel'],
  ]) {
    await openExp(page, id, true);
    p = await readPane(page);
    const tabs = await tabsFit(page);
    check(`[${label}] 「體驗」分頁（${key}）：評分正確、文字未裁切、未超出卡片`, paneOk(p, defId) && noClip(p), JSON.stringify(p?.rows.map((r) => [r.num, r.band, r.clipped, r.overflow])));
    if (key === 'ship') {
      check(`[${label}] 四個分頁都能完整顯示`, tabs.length === 4 && tabs.every((t) => t[1]), JSON.stringify(tabs));
      await page.screenshot({ path: join(SHOTS, `ratings-${label.replace('rate-', '')}-panel.png`) });
    }
    await layoutCheck(page, `${label} 體驗分頁 ${key}`);
  }
  // 分頁切換回營運，再回體驗：內容穩定
  await page.tap('.ctx-tab[data-tab="ops"]');
  await sleep(200);
  check(`[${label}] 切回營運分頁：不顯示評分區塊`, (await readPane(page)) === null);
  await page.tap('.ctx-tab[data-tab="exp"]');
  await sleep(200);
  check(`[${label}] 再切回體驗分頁`, paneOk(await readPane(page), 'ferris-wheel'));
  await finish(ctx);
}

await done();
