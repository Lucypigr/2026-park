/**
 * M11 熱力圖與經營分析畫面檢查（桌面、手機直向／橫向）。
 * 執行：node tests/shot-m11-heat.mjs [--skip-build]（輸出 screenshots/m11-heat-*.png、m11-analysis-*.png）
 */
import { setupE2E } from './e2e-lib.mjs';

const { SHOTS, check, sleep, openPage, T, finish, done } = await setupE2E({ build: !process.argv.includes('--skip-build'), port: 4348 });

async function setup(page) {
  return T(page, () => {
    const X = window.__TPT__;
    X.land.setFunds(200000);
    const g = X.game;
    const path = X.catalog('stone-path');
    g.buildings.buildPath(path, { x: 15, z: 29 }, { x: 15, z: 18 });
    g.buildings.buildPath(path, { x: 8, z: 18 }, { x: 24, z: 18 });
    g.buildings.buildPath(path, { x: 15, z: 22 }, { x: 22, z: 22 });
    for (const [id, x, z] of [['carousel', 16, 14], ['ferris-wheel', 8, 15], ['pirate-ship', 20, 15]]) g.buildings.place(X.catalog(id), x, z, 0);
    X.ops.open();
    X.ops.simulateUntil('settlement', 4000);
    X.ops.nextDay();
    X.ops.open();
    X.guests.simulate(180);
    return X.ops.state?.() ?? null;
  });
}

for (const [label, vp] of [
  ['desktop', { viewport: { width: 1440, height: 900 } }],
  ['portrait', { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 }],
  ['landscape', { viewport: { width: 844, height: 390 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 }],
]) {
  const ctx = await openPage(vp, `m11-heat-${label}`);
  const { page } = ctx;
  await setup(page);
  await page.locator('.toolbar [data-action="toggle-heat"]').click();
  await sleep(700);
  const st = await T(page, () => window.__TPT__.rides.heat());
  check(`[${label}] 熱力圖開啟並更新貼圖`, st.on && st.updates >= 1 && st.samples > 0, JSON.stringify(st));
  await page.selectOption('.heat-select', 'traffic');
  await sleep(700);
  const st2 = await T(page, () => window.__TPT__.rides.heat());
  check(`[${label}] 切換圖層「道路通行量」`, st2.layer === 'traffic', JSON.stringify(st2));
  // 不逐影格重建：暫停時資料版本不變，貼圖不更新
  await T(page, () => window.__TPT__.ops.setSpeed(0));
  // 暫停前最後一次資料變更最多延遲 0.5 秒才套用
  await sleep(900);
  const u0 = (await T(page, () => window.__TPT__.rides.heat())).updates;
  await sleep(1500);
  const u1 = (await T(page, () => window.__TPT__.rides.heat())).updates;
  check(`[${label}] 暫停時熱力圖不重建`, u1 === u0, `${u0} → ${u1}`);
  const box = await page.locator('.heat-card').boundingBox();
  const vpw = vp.viewport.width;
  check(`[${label}] 熱力圖面板在畫面內`, box && box.x >= 0 && box.x + box.width <= vpw + 0.5 && box.y >= 0, JSON.stringify(box));
  await page.screenshot({ path: `${SHOTS}/m11-heat-${label}.png` });
  await page.locator('.heat-close').click();
  await sleep(200);
  check(`[${label}] 關閉熱力圖`, (await T(page, () => window.__TPT__.rides.heat())).on === false);
  await T(page, () => window.__TPT__.game.opsPanel.show('analysis'));
  await sleep(400);
  const text = await page.locator('.ops-analysis').innerText();
  check(`[${label}] 經營分析顯示客源、收益與回收期`, /潛在遊客/.test(text) && /投資回收期/.test(text) && /建議/.test(text), text.replace(/\s+/g, ' ').slice(0, 200));
  await page.screenshot({ path: `${SHOTS}/m11-analysis-${label}.png` });
  await finish(ctx);
}
done();
