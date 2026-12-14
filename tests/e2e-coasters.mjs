/**
 * M10 雲霄飛車與搭乘視角 e2e（正式子路徑建置）：
 *  - 四座雲霄飛車建造後為「尚未測試」且不接待遊客；介面「測試運轉」為空車測試（不收費、不產生交易、不增加遊客）
 *  - 「軌道」分頁顯示實測統計；搭乘視角（介面按鈕與除錯介面）四座都能進入：第一人稱／第三人稱、減少晃動（設定保存）、
 *    鏡頭跟隨列車、操作列資訊、離開／Esc 還原原本鏡頭、拆除或進入土地模式時自動離開且無殘留
 *  - 測試通過後開園，遊客搭乘雲霄飛車並付票價
 *  - 手機直向／橫向（模擬）：搭乘視角操作列不重疊、不裁切，觸控按鈕可用
 * 用法：node tests/e2e-coasters.mjs [--skip-build]
 */
import { join } from 'node:path';
import { setupE2E } from './e2e-lib.mjs';

const skip = process.argv.includes('--skip-build');
const E = await setupE2E({ build: !skip, port: Number(process.env.E2E_PORT ?? 4342), outDir: process.env.E2E_OUT ?? 'dist-e2e' });
const { check, sleep, T } = E;

const SPOTS = [
  ['family-coaster', 0, 6],
  ['wooden-coaster', 7, 4],
  ['steel-coaster', 17, 2],
  ['launch-coaster', 0, 19],
];

/** 建造道路與指定的雲霄飛車（除錯介面；資金與聲望以測試注入） */
async function buildPark(page, list) {
  return T(
    page,
    (list) => {
      const X = window.__TPT__;
      X.land.setFunds(500000);
      X.ops.setReputation(95, 4);
      const g = X.game;
      const path = X.catalog('stone-path');
      g.buildings.buildPath(path, { x: 15, z: 29 }, { x: 15, z: 12 });
      g.buildings.buildPath(path, { x: 0, z: 12 }, { x: 31, z: 12 });
      g.buildings.buildPath(path, { x: 0, z: 29 }, { x: 31, z: 29 });
      const out = [];
      for (const [id, x, z] of list) {
        const res = g.buildings.place(X.catalog(id), x, z, 0);
        out.push({ id, ok: res.ok, reason: res.ok ? null : res.reason, pid: res.ok ? res.placement.id : null, name: X.catalog(id).name });
      }
      X.guests.simulate(0.1);
      return out;
    },
    list,
  );
}

const ledger = (page) =>
  T(page, () => {
    const X = window.__TPT__;
    const f = X.ops.finance();
    return { count: f.count, net: f.net, money: X.rides.money(), guests: X.guests.count() };
  });

const viewState = (page) => T(page, () => window.__TPT__.rides.viewState());

/**
 * 建造選單「遊樂設施」（新遊戲 Lv.1）：四個分組＋全部、15 張卡片（縮圖、價格、占地、容量、三項評分、解鎖等級）、
 * Lv.1 已解鎖 6 種、其餘 9 種顯示鎖定但可預覽卡片；點鎖定卡片不進入建造；雲霄飛車卡片顯示藍圖名稱與軌道長度
 */
async function checkRideMenu(page, L, coarse) {
  // 鎖定卡片帶 aria-disabled（輔助技術語意），實際仍可點擊並顯示鎖定提示：以 force 模擬真實點擊
  const tap = (sel, force = false) => (coarse ? page.tap(sel, { force }) : page.click(sel, { force }));
  await tap('.dock-btn[data-category="ride"]');
  await sleep(300);
  const all = await T(page, () => {
    const tabs = [...document.querySelectorAll('.build-tray .tray-group')].map((b) => [b.dataset.group, b.textContent.trim(), !!b.getAttribute('aria-label')]);
    const cards = [...document.querySelectorAll('.build-tray .ride-card')].map((c) => ({
      id: c.dataset.facility,
      thumb: !!c.querySelector('.card-thumb'),
      img: !!c.querySelector('.card-thumb img'),
      price: c.querySelector('.item-price')?.textContent ?? '',
      size: c.querySelector('.item-size')?.textContent ?? '',
      cap: c.querySelector('.item-cap')?.textContent ?? '',
      ratings: c.querySelectorAll('.card-ratings span').length,
      lock: c.querySelector('.card-lock')?.textContent ?? '',
      locked: c.classList.contains('locked'),
      aria: c.getAttribute('aria-label') ?? '',
    }));
    return { tabs, cards, level: window.__TPT__.ops.reputation().maxLevel ?? null };
  });
  const tabText = all.tabs.map((t) => t[1]).join('／');
  check(`[${L}] 遊樂設施分組：全部／家庭遊樂設施／休閒觀景設施／刺激遊樂設施／雲霄飛車（含 aria-label）`, tabText === '全部／家庭遊樂設施／休閒觀景設施／刺激遊樂設施／雲霄飛車' && all.tabs.every((t) => t[2]), tabText);
  check(`[${L}] 「全部」顯示 15 張設施卡片，每張有縮圖、價格、占地、容量、三項評分與解鎖等級`, all.cards.length === 15 && all.cards.every((c) => c.thumb && /\$/.test(c.price) && /\d+×\d+/.test(c.size) && /\d+ 人/.test(c.cap) && c.ratings === 3 && /Lv\.\d/.test(c.lock) && c.aria.length > 10), JSON.stringify(all.cards.filter((c) => !(c.thumb && c.ratings === 3 && /Lv\.\d/.test(c.lock))).map((c) => c.id)));
  const open = all.cards.filter((c) => !c.locked).map((c) => c.id).sort();
  const LV1 = ['bumper-cars', 'carousel', 'coffee-cups', 'family-coaster', 'ferris-wheel', 'pirate-ship'];
  check(`[${L}] Lv.1 已解鎖 6 種（原有 3 種＋咖啡杯、碰碰車、家庭雲霄飛車），其餘 9 種鎖定並標示解鎖等級`, JSON.stringify(open) === JSON.stringify(LV1) && all.cards.filter((c) => c.locked).every((c) => /🔒 Lv\.[234] 解鎖/.test(c.lock) && /需要園區 Lv\.[234]/.test(c.aria)), open.join(','));
  // 縮圖在主畫面渲染前逐張產生：稍候再檢查已有圖片（鎖定設施也能預覽外觀）
  let imgs = 0;
  for (let i = 0; i < 40 && imgs < 15; i++) {
    await sleep(500);
    imgs = await T(page, () => [...document.querySelectorAll('.build-tray .ride-card')].filter((c) => c.querySelector('.card-thumb img')).length);
  }
  check(`[${L}] 15 張卡片都有模型縮圖（含鎖定設施）`, imgs === 15, String(imgs));
  // 點鎖定卡片：不進入建造，顯示鎖定提示
  await tap('.build-tray .ride-card[data-facility="steel-coaster"]', true);
  await sleep(250);
  const lockRes = await T(page, () => ({ state: window.__TPT__.build.state(), toast: document.querySelector('.build-toast')?.textContent ?? '' }));
  check(`[${L}] 點鎖定的鋼製雲霄飛車不進入建造並提示解鎖條件`, lockRes.state.kind !== 'facility' && /🔒/.test(lockRes.toast) && /Lv\.3|等級 3|3 級/.test(lockRes.toast), JSON.stringify(lockRes));
  // 雲霄飛車分組
  if (coarse && !(await page.locator('.build-tray .tray-group[data-group="coaster"]').isVisible())) {
    await tap('.dock-btn[data-category="ride"]');
    await sleep(300);
  }
  await tap('.build-tray .tray-group[data-group="coaster"]');
  await sleep(300);
  const co = await T(page, () =>
    [...document.querySelectorAll('.build-tray .ride-card')].map((c) => {
      const t = c.querySelector('.card-track');
      return { id: c.dataset.facility, track: t?.textContent ?? '', fits: t ? t.scrollWidth <= t.clientWidth + 1 : false, inCard: t ? t.getBoundingClientRect().right <= c.getBoundingClientRect().right + 0.5 : false, aria: c.getAttribute('aria-label') ?? '', title: c.title };
    }),
  );
  check(`[${L}] 雲霄飛車分組 4 張卡片，各顯示藍圖名稱與軌道長度（不截斷、不超出卡片，aria-label／提示含路線特色）`, co.length === 4 && co.every((c) => /^.+・\d+ m$/.test(c.track) && c.fits && c.inCard && /軌道「.+」\d+ 公尺/.test(c.aria) && c.title.length > 10), JSON.stringify(co.map((c) => [c.id, c.track, c.fits, c.inCard])));
  await page.screenshot({ path: join(E.SHOTS, `m10-ride-menu-${L}.png`) });
  await E.layoutCheck(page, `${L} 遊樂設施選單`);
  await tap('.build-tray .tray-group[data-group="all"]');
  await sleep(150);
  await page.keyboard.press('Escape');
  await sleep(200);
}

// —— 桌面 ——
{
  const ctx = await E.openPage({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: 1 }, 'desktop');
  const { page } = ctx;
  await checkRideMenu(page, 'desktop', false);
  const placed = await buildPark(page, SPOTS);
  check('四座雲霄飛車都能建造', placed.every((p) => p.ok), JSON.stringify(placed.filter((p) => !p.ok)));
  const ids = Object.fromEntries(placed.map((p) => [p.id, p.pid]));

  const before = await T(page, (ids) => Object.values(ids).map((id) => ({ ...window.__TPT__.rides.coaster(id), status: window.__TPT__.rides.list().find((r) => r.id === id)?.status })), ids);
  check('建造後為「尚未測試」', before.every((c) => c.testState === 'untested' && !c.tested), JSON.stringify(before.map((c) => c.testState)));
  check('未測試的雲霄飛車不接待遊客（狀態未測試）', before.every((c) => c.status === 'untested'), JSON.stringify(before.map((c) => c.status)));

  // 介面：家庭雲霄飛車面板 → 軌道分頁 → 測試運轉
  const fam = ids['family-coaster'];
  await T(page, (id) => window.__TPT__.game.build.inspect(id), fam);
  await sleep(300);
  const tabs = await T(page, () => [...document.querySelectorAll('.ctx-tab')].filter((b) => b.offsetParent).map((b) => b.dataset.tab));
  check('雲霄飛車面板有「軌道」分頁', tabs.includes('track'), tabs.join(','));
  const testBtn = await page.$('[data-action="coaster-test"]');
  check('面板有「測試運轉」按鈕（含 aria-label）', !!testBtn && !!(await testBtn.getAttribute('aria-label')));
  const l0 = await ledger(page);
  await page.click('[data-action="coaster-test"]');
  await sleep(200);
  const testing = await T(page, (id) => window.__TPT__.rides.coaster(id), fam);
  check('按下測試運轉後進入空車測試', testing.testState === 'testing' && testing.phase === 'testing', testing.testState);
  const lock = await T(page, (id) => window.__TPT__.rides.lockReason(id), fam);
  check('測試中不能移動或拆除', typeof lock === 'string' && lock.includes('測試'), String(lock));

  // 測試中進入搭乘視角（介面按鈕）
  const rigBefore = await T(page, () => ({ ...window.__TPT__.game.rig.state }));
  await page.click('[data-action="ride-view"]');
  await sleep(500);
  let vs = await viewState(page);
  check('介面按鈕進入搭乘視角', vs.active && vs.rideId === fam && vs.containerClass, JSON.stringify({ a: vs.active, id: vs.rideId }));
  check('操作列顯示設施名稱與列車資訊', !!vs.bar && vs.bar.title.includes('家庭迷你雲霄飛車') && /時速 \d+ 公里/.test(vs.bar.info), JSON.stringify(vs.bar));
  const hidden = await T(page, () => ['.hud-bottom', '.context-bar'].map((s) => document.querySelector(s)).every((e) => !e || getComputedStyle(e).display === 'none' || !e.offsetParent));
  check('搭乘視角隱藏建造列與情境列', hidden);
  const btns = await T(page, () => [...document.querySelectorAll('.ride-view-bar button')].map((b) => [b.textContent, b.getAttribute('aria-label'), b.getAttribute('aria-pressed')]));
  check('操作列按鈕皆有 aria-label', btns.length === 4 && btns.every((b) => b[1]), JSON.stringify(btns));
  check('預設為第一人稱', vs.mode === 'first' && btns.find((b) => b[0] === '第一人稱')?.[2] === 'true');
  await E.layoutCheck(page, 'desktop 搭乘視角');
  // 列車移動時鏡頭跟著移動
  const cams = [];
  for (let k = 0; k < 4; k++) {
    await T(page, () => window.__TPT__.guests.simulate(2.5));
    await sleep(250);
    cams.push((await viewState(page)).cam);
  }
  // 列車在煞車段或回到車站時會減速停下：要求大部分取樣都在移動、總移動距離足夠
  const steps = cams.slice(1).map((c, i) => Math.hypot(c.x - cams[i].x, c.y - cams[i].y, c.z - cams[i].z));
  const moved = steps.filter((d) => d > 0.3).length >= 2 && steps.reduce((a, b) => a + b, 0) > 3;
  check('鏡頭跟隨列車移動', moved, JSON.stringify(cams.map((c) => [c.x.toFixed(1), c.y.toFixed(1), c.z.toFixed(1)])));
  check('鏡頭數值有效', cams.every((c) => [c.x, c.y, c.z, ...c.q].every(Number.isFinite) && c.y > 0));
  await page.screenshot({ path: join(E.SHOTS, 'm10-rideview-family-first.png') });
  // 第三人稱
  await page.click('.rv-mode [data-mode="third"]');
  await sleep(400);
  vs = await viewState(page);
  check('切換第三人稱', vs.mode === 'third' && (await page.getAttribute('.rv-mode [data-mode="third"]', 'aria-pressed')) === 'true');
  await page.screenshot({ path: join(E.SHOTS, 'm10-rideview-family-third.png') });
  // 減少晃動（保存在設定）
  const r0 = vs.reduce;
  await page.click('.rv-reduce');
  await sleep(200);
  vs = await viewState(page);
  const stored = await T(page, () => JSON.parse(localStorage.getItem('tpt.settings.v1') ?? '{}').reduceMotion);
  check('減少晃動切換並保存到設定', vs.reduce === !r0 && stored === !r0 && (await page.getAttribute('.rv-reduce', 'aria-pressed')) === String(!r0), JSON.stringify({ r0, now: vs.reduce, stored }));
  await page.click('.rv-reduce');
  await page.click('.rv-mode [data-mode="first"]');
  // 離開：還原原本鏡頭
  await page.click('.rv-exit');
  await sleep(300);
  vs = await viewState(page);
  const rigAfter = await T(page, () => ({ ...window.__TPT__.game.rig.state }));
  check('離開搭乘視角', !vs.active && !vs.containerClass && !vs.bar);
  check('離開後還原原本鏡頭', ['targetX', 'targetZ', 'yaw', 'pitch', 'zoom'].every((k) => Math.abs(rigAfter[k] - rigBefore[k]) < 1e-6), JSON.stringify({ rigBefore, rigAfter }));
  const bottomBack = await T(page, () => getComputedStyle(document.querySelector('.hud-bottom')).display !== 'none');
  check('離開後恢復建造列', bottomBack);

  // 其他三座：測試運轉＋搭乘視角（除錯介面，與按鈕同一路徑）
  const shots = { 'wooden-coaster': [0.35], 'steel-coaster': [0.42, 0.6], 'launch-coaster': [0.12, 0.45] };
  for (const [model, fracs] of Object.entries(shots)) {
    const pid = ids[model];
    const res = await T(page, (id) => window.__TPT__.rides.test(id), pid);
    check(`${model} 測試運轉開始`, res.ok, JSON.stringify(res));
    const ok = await T(page, (id) => window.__TPT__.rides.view(id), pid);
    check(`${model} 進入搭乘視角`, ok === true);
    let t = 0;
    for (const f of fracs) {
      const lapT = await T(page, (id) => window.__TPT__.game.guests.rides.get(id).timer, pid);
      const dur = await T(page, (id) => { const r = window.__TPT__.game.guests.rides.get(id); return r.coaster.lap.duration; }, pid);
      void lapT;
      await T(page, (sec) => window.__TPT__.guests.simulate(sec), Math.max(0, dur * f - t));
      t = dur * f;
      await sleep(500);
      const st = await viewState(page);
      check(`${model} ${Math.round(f * 100)}% 鏡頭有效`, st.active && [st.cam.x, st.cam.y, st.cam.z, ...st.cam.q].every(Number.isFinite), JSON.stringify(st.cam));
      if (model === 'steel-coaster' && f === 0.6) {
        // 迴環附近：記錄鏡頭上方向（倒轉時 y 為負）
        const up = await T(page, () => { const c = window.__TPT__.game.rideView.camera; return c.up.clone().applyQuaternion(c.quaternion).y; });
        E.results.push(`ℹ steel-coaster 60% 第一人稱鏡頭上方向 y=${up.toFixed(2)}`);
      }
      await page.screenshot({ path: join(E.SHOTS, `m10-rideview-${model}-${Math.round(f * 100)}.png`) });
    }
    await T(page, () => window.__TPT__.rides.viewMode('third'));
    await sleep(500);
    await page.screenshot({ path: join(E.SHOTS, `m10-rideview-${model}-third.png`) });
    await T(page, () => window.__TPT__.rides.viewMode('first'));
    // Esc 離開
    await page.keyboard.press('Escape');
    await sleep(200);
    check(`${model} Esc 離開搭乘視角`, !(await viewState(page)).active);
  }
  // 測試完成
  await T(page, () => window.__TPT__.guests.simulate(60));
  const done = await T(page, (ids) => Object.values(ids).map((id) => window.__TPT__.rides.coaster(id)), ids);
  check('四座雲霄飛車測試通過', done.every((c) => c.tested && c.testState === 'passed'), JSON.stringify(done.map((c) => [c.blueprintId, c.testState, c.issues])));
  const l1 = await ledger(page);
  check('測試運轉與搭乘視角不產生交易、不改變資金、不增加遊客', l1.count === l0.count && l1.money === l0.money && l1.guests === 0, JSON.stringify({ l0, l1 }));
  for (const c of done) E.results.push(`ℹ ${c.blueprintId}：${c.stats.length} m、最高 ${c.stats.maxHeight} m、最高速 ${c.stats.maxSpeed} km/h、一圈 ${c.stats.lapTime} s、翻轉 ${c.stats.inversions}、評分 ${JSON.stringify(c.ratings)}`);

  // 軌道分頁顯示統計
  await T(page, (id) => window.__TPT__.game.build.inspect(id), ids['steel-coaster']);
  await sleep(200);
  await page.click('.ctx-tab[data-tab="track"]');
  await sleep(200);
  const trackText = await T(page, () => document.querySelector('.context-bar')?.textContent ?? '');
  check('軌道分頁顯示實測統計', ['長度', '最高速', '翻轉', '測試通過'].every((k) => trackText.includes(k)), trackText.slice(0, 200));
  check('測試通過後不再顯示測試運轉按鈕', !(await page.$('[data-action="coaster-test"]')));
  await page.screenshot({ path: join(E.SHOTS, 'm10-coaster-track-tab.png') });
  await T(page, () => window.__TPT__.game.build.cancel());

  // 拆除時自動離開（家庭雲霄飛車閒置中）
  const rig2 = await T(page, () => ({ ...window.__TPT__.game.rig.state }));
  await T(page, (id) => window.__TPT__.rides.view(id), fam);
  await sleep(300);
  const rm = await T(page, (id) => window.__TPT__.game.buildings.remove(id), fam);
  await sleep(400);
  vs = await viewState(page);
  const rig3 = await T(page, () => ({ ...window.__TPT__.game.rig.state }));
  check('拆除設施後自動離開搭乘視角並還原鏡頭', rm.ok && !vs.active && !vs.containerClass && Math.abs(rig3.zoom - rig2.zoom) < 1e-6 && Math.abs(rig3.targetX - rig2.targetX) < 1e-6, JSON.stringify({ rm, active: vs.active }));
  check('拆除後搭乘視角不保留設施參照', vs.rideId === null);
  // 土地模式離開搭乘視角
  await T(page, (id) => window.__TPT__.rides.view(id), ids['wooden-coaster']);
  await T(page, () => window.__TPT__.land.mode(true));
  await sleep(200);
  check('進入土地模式時離開搭乘視角', !(await viewState(page)).active);
  await T(page, () => window.__TPT__.land.mode(false));

  // 開園：遊客搭乘通過測試的雲霄飛車並付票價
  await T(page, () => {
    const X = window.__TPT__;
    X.ops.open();
    X.guests.simulate(240);
  });
  const ops = await T(page, (ids) => ({ today: Object.fromEntries(Object.entries(ids).filter(([k]) => k !== 'family-coaster').map(([k, id]) => [k, window.__TPT__.rides.today(id)])), fare: window.__TPT__.rides.ledger() }), ids);
  const rides = Object.values(ops.today).reduce((a, t) => a + (t?.riders ?? 0), 0);
  check('開園後遊客搭乘雲霄飛車並付票價', rides > 0 && ops.fare.count > 0, JSON.stringify(ops));
  // 有乘客時進入搭乘視角：不增加遊客、交易照常
  const g0 = await T(page, () => window.__TPT__.guests.count());
  await T(page, (id) => window.__TPT__.rides.view(id), ids['steel-coaster']);
  await sleep(1500);
  const g1 = await T(page, () => window.__TPT__.guests.count());
  check('營業中搭乘視角不建立遊客', g1 <= g0 + 4, `${g0} → ${g1}`);
  await page.screenshot({ path: join(E.SHOTS, 'm10-rideview-steel-open.png') });
  await T(page, () => window.__TPT__.rides.exitView());
  await E.finish(ctx);
}

// —— 手機直向／橫向（模擬，不等同真機） ——
for (const [label, vp] of [
  ['mobile-portrait', { width: 390, height: 844 }],
  ['mobile-landscape', { width: 844, height: 390 }],
]) {
  const ctx = await E.openPage({ viewport: vp, deviceScaleFactor: 2, isMobile: true, hasTouch: true }, label);
  const { page } = ctx;
  await checkRideMenu(page, label, true);
  const placed = await buildPark(page, [SPOTS[0]]);
  const pid = placed[0].pid;
  await T(page, (id) => window.__TPT__.game.build.inspect(id), pid);
  await sleep(300);
  await page.tap('[data-action="coaster-test"]');
  await sleep(200);
  await page.tap('[data-action="ride-view"]');
  await sleep(600);
  let vs = await viewState(page);
  check(`[${label}] 觸控進入搭乘視角`, vs.active && !!vs.bar);
  await E.layoutCheck(page, `${label} 搭乘視角`);
  const fit = await T(page, () => {
    const bar = document.querySelector('.ride-view-bar').getBoundingClientRect();
    const top = document.querySelector('.hud-top').getBoundingClientRect();
    const clipped = [...document.querySelectorAll('.ride-view-bar button, .rv-title')].filter((b) => b.scrollWidth > b.clientWidth + 1).map((b) => b.textContent);
    const small = [...document.querySelectorAll('.ride-view-bar button')].filter((b) => b.getBoundingClientRect().height < 30).map((b) => b.textContent);
    return { bar: bar.toJSON(), top: top.toJSON(), overlap: bar.top < top.bottom && top.top < bar.bottom, clipped, small, vw: innerWidth, vh: innerHeight };
  });
  check(`[${label}] 操作列在畫面內且不與狀態列重疊`, !fit.overlap && fit.bar.left >= 0 && fit.bar.right <= fit.vw + 0.5 && fit.bar.bottom <= fit.vh + 0.5, JSON.stringify(fit));
  check(`[${label}] 操作列文字未裁切、按鈕可觸控`, fit.clipped.length === 0 && fit.small.length === 0, JSON.stringify({ c: fit.clipped, s: fit.small }));
  await T(page, () => window.__TPT__.guests.simulate(6));
  await sleep(600);
  await page.screenshot({ path: join(E.SHOTS, `m10-rideview-${label}.png`) });
  await page.tap('.rv-mode [data-mode="third"]');
  await sleep(300);
  check(`[${label}] 觸控切換第三人稱`, (await viewState(page)).mode === 'third');
  await page.tap('.rv-exit');
  await sleep(300);
  vs = await viewState(page);
  check(`[${label}] 觸控離開搭乘視角`, !vs.active && !vs.bar);
  await E.layoutCheck(page, `${label} 離開後`);
  await E.finish(ctx);
}

await E.done();
