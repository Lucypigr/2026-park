/**
 * Tiny Park Tycoon — M01 瀏覽器驗收測試（Playwright）。
 *
 * 流程：
 *  1. 以 BASE_PATH=/2026-park/ 建置到 dist-e2e/（模擬 GitHub Pages 子路徑）。
 *  2. 啟動只在 /2026-park/ 提供檔案的靜態伺服器（其他路徑一律 404），檢查資源路徑。
 *  3. 桌面、手機直向、手機橫向情境的操作測試，並輸出截圖到 screenshots/。
 *
 * 用法：npm run test:e2e
 * 環境變數：E2E_SKIP_BUILD=1 跳過建置；E2E_HEADED=1 顯示瀏覽器。
 * 注意：此為瀏覽器模擬測試，不等同手機真機測試。
 */
import { chromium, devices } from 'playwright';
import { execSync } from 'node:child_process';
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { existsSync, statSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const OUT = join(ROOT, 'dist-e2e');
const SUB = '/2026-park/';
const SHOTS = join(ROOT, 'screenshots');
const PORT = 4321;

// —— 建置 ——
if (!process.env.E2E_SKIP_BUILD) {
  console.log('▶ build with BASE_PATH=' + SUB);
  execSync(`npx vite build --outDir dist-e2e --emptyOutDir`, {
    cwd: ROOT,
    stdio: 'inherit',
    env: { ...process.env, BASE_PATH: SUB },
  });
}

// —— 子路徑靜態伺服器 ——
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json' };
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (!url.pathname.startsWith(SUB)) {
    res.writeHead(404).end('not under subpath');
    return;
  }
  let rel = normalize(decodeURIComponent(url.pathname.slice(SUB.length)));
  if (rel === '.' || rel === '' || rel.endsWith('/')) rel = join(rel, 'index.html');
  const file = join(OUT, rel);
  if (!file.startsWith(OUT) || !existsSync(file) || statSync(file).isDirectory()) {
    res.writeHead(404).end('not found');
    return;
  }
  res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' });
  res.end(await readFile(file));
});
await new Promise((r) => server.listen(PORT, r));
const URL_BASE = `http://localhost:${PORT}${SUB}`;

await mkdir(SHOTS, { recursive: true });
const browser = await chromium.launch({
  headless: !process.env.E2E_HEADED,
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
});

let failures = 0;
let passes = 0;
const results = [];
function check(name, cond, detail = '') {
  if (cond) passes++;
  else failures++;
  results.push(`${cond ? '✔' : '✘'} ${name}${detail ? ` — ${detail}` : ''}`);
  console.log(results[results.length - 1]);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function openPage(contextOpts, label) {
  const context = await browser.newContext(contextOpts);
  const page = await context.newPage();
  const errors = [];
  const bad = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('response', (r) => {
    if (r.status() >= 400) bad.push(`${r.status()} ${r.url()}`);
  });
  page.on('requestfailed', (r) => bad.push(`FAILED ${r.url()}`));
  await page.goto(URL_BASE);
  await page.waitForFunction(() => window.__TPT__?.ready === true, null, { timeout: 30000 });
  await sleep(1500);
  return { context, page, errors, bad, label };
}

const T = (page, fn, arg) => page.evaluate(fn, arg);
const cam = (page) => T(page, () => window.__TPT__.camera());
const selected = (page) => T(page, () => window.__TPT__.selected());
const tileScreen = (page, x, z) => T(page, ([x, z]) => window.__TPT__.tileToScreen(x, z), [x, z]);
/** 該點是否落在畫布上（未被 UI 遮擋） */
const onCanvas = (page, p) =>
  T(page, (p) => document.elementFromPoint(p.x, p.y)?.classList.contains('game-canvas') ?? false, p);

async function layoutCheck(page, label) {
  const info = await T(page, () => {
    const vw = innerWidth;
    const vh = innerHeight;
    // 操作說明為置中對話框，允許覆蓋其他面板，只檢查是否超出畫面
    const all = [...document.querySelectorAll('.hud .panel')];
    const rects = all
      .filter((e) => !e.classList.contains('help-card'))
      .filter((e) => !e.hidden && getComputedStyle(e).display !== 'none')
      .map((e) => ({ cls: e.className, r: e.getBoundingClientRect().toJSON() }));
    const modal = all.filter((e) => e.classList.contains('help-card') && !e.hidden).map((e) => ({ cls: e.className, r: e.getBoundingClientRect().toJSON() }));
    const overflow = [...rects, ...modal].filter(({ r }) => r.left < -0.5 || r.top < -0.5 || r.right > vw + 0.5 || r.bottom > vh + 0.5);
    const overlaps = [];
    for (let i = 0; i < rects.length; i++)
      for (let j = i + 1; j < rects.length; j++) {
        const a = rects[i].r;
        const b = rects[j].r;
        if (a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom) overlaps.push(`${rects[i].cls} × ${rects[j].cls}`);
      }
    // 文字溢出（按鈕、統計）
    const clipped = [...document.querySelectorAll('.hud .stat-value, .hud .tool-btn, .hud .brand-name, .hud .tile-info')]
      .filter((e) => e.offsetParent && e.scrollWidth > e.clientWidth + 1)
      .map((e) => e.className);
    return { overflow, overlaps, clipped, scroll: [scrollX, scrollY], vw, vh };
  });
  check(`[${label}] HUD 面板未超出畫面`, info.overflow.length === 0, JSON.stringify(info.overflow));
  check(`[${label}] HUD 面板互不重疊`, info.overlaps.length === 0, info.overlaps.join(', '));
  check(`[${label}] HUD 文字未被裁切`, info.clipped.length === 0, info.clipped.join(', '));
  check(`[${label}] 頁面未捲動`, info.scroll[0] === 0 && info.scroll[1] === 0, String(info.scroll));
}

async function finish(ctx) {
  check(`[${ctx.label}] 無未處理的執行錯誤`, ctx.errors.length === 0, ctx.errors.join(' | '));
  check(`[${ctx.label}] 無 404／載入失敗資源`, ctx.bad.length === 0, ctx.bad.join(' | '));
  await ctx.context.close();
}

// ═══════════════ 桌面 ═══════════════
{
  const ctx = await openPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 }, '桌面');
  const { page } = ctx;
  const hudText = await page.locator('.hud-top').innerText();
  check('[桌面] 狀態列顯示名稱/資金/日期/遊客/閉園', ['Tiny Park Tycoon', '$50,000', 'Day 1', '0 人', '閉園'].every((s) => hudText.includes(s)), hudText.replace(/\n/g, ' '));
  const mapInfo = await T(page, () => {
    const g = window.__TPT__.game;
    const m = g.park.map;
    let entrance = 0;
    m.forEach((t) => (entrance += t.kind === 'entrance' ? 1 : 0));
    return { w: m.width, d: m.depth, entrance, grid: g.world.grid.visible };
  });
  check('[桌面] 地圖 32×32、入口地格存在、格線預設開啟', mapInfo.w === 32 && mapInfo.d === 32 && mapInfo.entrance > 0 && mapInfo.grid, JSON.stringify(mapInfo));
  await page.screenshot({ path: join(SHOTS, 'desktop-default.png') });

  // 游標預覽
  let p = await tileScreen(page, 5, 5);
  await page.mouse.move(p.x, p.y);
  await sleep(250);
  let hov = await T(page, () => window.__TPT__.hovered());
  check('[桌面] 游標高亮預覽地格 (5,5)', hov?.x === 5 && hov?.z === 5, JSON.stringify(hov));

  // 左鍵點擊選取
  p = await tileScreen(page, 10, 12);
  await page.mouse.click(p.x, p.y);
  let sel = await selected(page);
  const info = await page.locator('.tile-info').innerText();
  check('[桌面] 左鍵選取 (10,12) 並顯示座標', sel?.x === 10 && sel?.z === 12 && info.includes('(10, 12)'), info.replace(/\n/g, ' '));

  p = await tileScreen(page, 15, 31);
  await page.mouse.click(p.x, p.y);
  const info2 = await page.locator('.tile-info').innerText();
  check('[桌面] 入口地格顯示「園區入口／不可建造」', info2.includes('園區入口') && info2.includes('不可建造'), info2.replace(/\n/g, ' '));

  // 地圖外不可選取
  const outside = await T(page, () => {
    const s = window.__TPT__.game.rig.worldToScreen(-20, 0, -12);
    const r = window.__TPT__.game.render.canvas.getBoundingClientRect();
    return { x: s.x + r.left, y: s.y + r.top };
  });
  await page.mouse.click(outside.x, outside.y);
  check('[桌面] 地圖範圍外點擊不選取', (await selected(page)) === null);
  await page.mouse.move(outside.x, outside.y);
  await sleep(200);
  check('[桌面] 地圖範圍外無游標高亮', (await T(page, () => window.__TPT__.hovered())) === null);

  // 選取一格作為後續「拖曳不應改變選取」的基準
  p = await tileScreen(page, 8, 8);
  await page.mouse.click(p.x, p.y);

  // 滾輪縮放
  const z0 = (await cam(page)).zoom;
  await page.mouse.move(640, 420);
  await page.mouse.wheel(0, -400);
  await sleep(200);
  const z1 = (await cam(page)).zoom;
  check('[桌面] 滾輪放大', z1 > z0, `${z0.toFixed(2)} → ${z1.toFixed(2)}`);
  for (let i = 0; i < 25; i++) await page.mouse.wheel(0, -500);
  await sleep(200);
  const zMax = (await cam(page)).zoom;
  for (let i = 0; i < 40; i++) await page.mouse.wheel(0, 500);
  await sleep(200);
  const zMin = (await cam(page)).zoom;
  check('[桌面] 縮放範圍限制', Math.abs(zMax - 6) < 1e-6 && Math.abs(zMin - 0.7) < 1e-6, `max ${zMax} min ${zMin}`);
  await page.mouse.wheel(0, -300);

  // 右鍵拖曳旋轉
  let c0 = await cam(page);
  await page.mouse.move(600, 400);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(760, 430, { steps: 8 });
  await page.mouse.up({ button: 'right' });
  let c1 = await cam(page);
  check('[桌面] 右鍵拖曳旋轉（偏航與俯角）', Math.abs(c1.yaw - c0.yaw) > 0.3 && Math.abs(c1.pitch - c0.pitch) > 0.05, `yaw ${c0.yaw.toFixed(2)}→${c1.yaw.toFixed(2)} pitch ${c0.pitch.toFixed(2)}→${c1.pitch.toFixed(2)}`);
  sel = await selected(page);
  check('[桌面] 旋轉拖曳不觸發選取', sel?.x === 8 && sel?.z === 8, JSON.stringify(sel));
  // 俯角限制
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(600, 1400, { steps: 6 });
  await page.mouse.up({ button: 'right' });
  const pMax = (await cam(page)).pitch;
  await page.mouse.move(600, 700);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(600, -800, { steps: 6 });
  await page.mouse.up({ button: 'right' });
  const pMin = (await cam(page)).pitch;
  check('[桌面] 俯角限制 28°–78°', Math.abs((pMax * 180) / Math.PI - 78) < 0.01 && Math.abs((pMin * 180) / Math.PI - 28) < 0.01, `${((pMin * 180) / Math.PI).toFixed(1)}° – ${((pMax * 180) / Math.PI).toFixed(1)}°`);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(600, 820, { steps: 4 });
  await page.mouse.up({ button: 'right' });

  // 中鍵拖曳平移（抓取點跟隨游標）
  c0 = await cam(page);
  const grabBefore = await T(page, () => {
    const g = window.__TPT__.game;
    const r = g.render.canvas.getBoundingClientRect();
    const v = g.rig.groundAt(g.rig.toNdc(500, 400, r));
    return { x: v.x, z: v.z };
  });
  await page.mouse.move(500, 400);
  await page.mouse.down({ button: 'middle' });
  await page.mouse.move(620, 470, { steps: 6 });
  await page.mouse.up({ button: 'middle' });
  c1 = await cam(page);
  const grabAfter = await T(page, () => {
    const g = window.__TPT__.game;
    const r = g.render.canvas.getBoundingClientRect();
    const v = g.rig.groundAt(g.rig.toNdc(620, 470, r));
    return { x: v.x, z: v.z };
  });
  check('[桌面] 中鍵拖曳平移', Math.hypot(c1.targetX - c0.targetX, c1.targetZ - c0.targetZ) > 1, `Δ=${Math.hypot(c1.targetX - c0.targetX, c1.targetZ - c0.targetZ).toFixed(2)}`);
  check('[桌面] 平移時地面點跟隨游標', Math.hypot(grabAfter.x - grabBefore.x, grabAfter.z - grabBefore.z) < 0.05, JSON.stringify({ grabBefore, grabAfter }));
  // 左鍵拖曳亦平移，且不選取
  c0 = await cam(page);
  await page.mouse.move(700, 450);
  await page.mouse.down();
  await page.mouse.move(640, 400, { steps: 6 });
  await page.mouse.up();
  c1 = await cam(page);
  sel = await selected(page);
  check('[桌面] 左鍵拖曳平移且不觸發選取', Math.hypot(c1.targetX - c0.targetX, c1.targetZ - c0.targetZ) > 0.5 && sel?.x === 8 && sel?.z === 8, JSON.stringify(sel));

  // WASD
  c0 = await cam(page);
  await page.keyboard.down('KeyD');
  await sleep(500);
  await page.keyboard.up('KeyD');
  c1 = await cam(page);
  check('[桌面] WASD 平移', Math.hypot(c1.targetX - c0.targetX, c1.targetZ - c0.targetZ) > 0.5);
  // 失焦時按鍵狀態清除（不會持續平移）
  await page.keyboard.down('KeyW');
  await sleep(100);
  await T(page, () => window.dispatchEvent(new Event('blur')));
  c0 = await cam(page);
  await sleep(400);
  c1 = await cam(page);
  await page.keyboard.up('KeyW');
  check('[桌面] 視窗失焦後停止鍵盤平移', Math.hypot(c1.targetX - c0.targetX, c1.targetZ - c0.targetZ) < 1e-6);
  // 拖曳中失焦
  await page.mouse.move(600, 400);
  await page.mouse.down({ button: 'middle' });
  await page.mouse.move(640, 420, { steps: 3 });
  await T(page, () => window.dispatchEvent(new Event('blur')));
  const modeAfterBlur = await T(page, () => window.__TPT__.inputMode());
  await page.mouse.up({ button: 'middle' });
  check('[桌面] 拖曳中失焦會重設操作狀態', modeAfterBlur === 'idle', modeAfterBlur);

  // 鏡頭變換後的選取準確度
  await page.screenshot({ path: join(SHOTS, 'desktop-rotated.png') });
  let accurate = 0;
  let tested = 0;
  const misses = [];
  for (const [x, z] of [[3, 4], [16, 16], [28, 6], [20, 25], [1, 30], [31, 0], [12, 19]]) {
    const s = await tileScreen(page, x, z);
    if (s.x < 0 || s.y < 0 || s.x > 1280 || s.y > 800 || !(await onCanvas(page, s))) continue;
    tested++;
    await page.mouse.click(s.x, s.y);
    const got = await selected(page);
    if (got?.x === x && got?.z === z) accurate++;
    else misses.push(`(${x},${z})→${JSON.stringify(got)}`);
  }
  check(`[桌面] 旋轉/縮放/平移後點選準確（${accurate}/${tested}）`, tested >= 3 && accurate === tested, misses.join(' '));
  // 地格角落附近也正確（距中心 0.4 格）
  const corner = await T(page, () => {
    const g = window.__TPT__.game;
    const c = g.park.map.tileCenter(14, 9);
    const s = g.rig.worldToScreen(c.x + 0.4, 0, c.z - 0.4);
    const r = g.render.canvas.getBoundingClientRect();
    return { x: s.x + r.left, y: s.y + r.top };
  });
  if (await onCanvas(page, corner)) {
    await page.mouse.click(corner.x, corner.y);
    sel = await selected(page);
    check('[桌面] 地格邊角點擊仍落在正確地格', sel?.x === 14 && sel?.z === 9, JSON.stringify(sel));
  }

  // 重置視角
  await page.getByRole('button', { name: /重置視角/ }).click();
  await sleep(200);
  await page.waitForFunction(() => !window.__TPT__.game.rig.animating, null, { timeout: 20000 }).catch(() => {});
  c1 = await cam(page);
  const def = await T(page, () => window.__TPT__.game.rig.defaultPose);
  check('[桌面] 重置視角', Math.abs(c1.zoom - def.zoom) < 1e-3 && Math.abs(c1.pitch - def.pitch) < 1e-3 && Math.abs(c1.targetX - def.targetX) < 1e-3 && Math.abs(Math.sin(c1.yaw - def.yaw)) < 1e-3, JSON.stringify(c1));

  // UI 不穿透：點擊格線按鈕不改變選取
  p = await tileScreen(page, 6, 6);
  await page.mouse.click(p.x, p.y);
  const gridBtn = page.getByRole('button', { name: /格線/ });
  await gridBtn.click();
  sel = await selected(page);
  const gridOff = await T(page, () => window.__TPT__.game.world.grid.visible);
  check('[桌面] 點擊 UI 不誤觸地圖（格線按鈕）', sel?.x === 6 && sel?.z === 6 && gridOff === false, JSON.stringify(sel));
  await page.screenshot({ path: join(SHOTS, 'desktop-grid-off.png') });
  // 關閉格線後仍可選取
  p = await tileScreen(page, 22, 14);
  await page.mouse.click(p.x, p.y);
  sel = await selected(page);
  check('[桌面] 關閉格線不影響選取', sel?.x === 22 && sel?.z === 14, JSON.stringify(sel));
  // UI 上滾輪不縮放
  const zb = (await cam(page)).zoom;
  const tb = await page.locator('.toolbar').boundingBox();
  await page.mouse.move(tb.x + 20, tb.y + tb.height / 2);
  await page.mouse.wheel(0, -400);
  await sleep(150);
  check('[桌面] 在 UI 上捲動滾輪不縮放場景', (await cam(page)).zoom === zb);
  await gridBtn.click();

  // 畫質切換
  await page.getByRole('button', { name: '低畫質' }).click();
  await sleep(300);
  const qLow = await T(page, () => window.__TPT__.quality());
  await page.getByRole('button', { name: '高畫質' }).click();
  await sleep(300);
  const qHigh = await T(page, () => window.__TPT__.quality());
  check('[桌面] 畫質切換：低（PR 1、陰影 1024）／高（PR 2、陰影 2048）', qLow.pixelRatio === 1 && qLow.shadow === 1024 && qHigh.pixelRatio === 2 && qHigh.shadow === 2048, JSON.stringify({ qLow, qHigh }));

  // 效能資訊
  await page.getByRole('button', { name: /效能/ }).click();
  await page.waitForFunction(() => window.__TPT__.perf().fps > 0 && /Triangles/.test(document.querySelector('.perf-panel').innerText), null, { timeout: 15000 }).catch(() => {});
  await sleep(1500);
  const perfText = await page.locator('.perf-panel').innerText();
  const perf = await T(page, () => window.__TPT__.perf());
  check('[桌面] 效能面板顯示 FPS／Draw Calls／Triangles', /FPS/.test(perfText) && /Draw Calls/.test(perfText) && /Triangles/.test(perfText) && perf.drawCalls > 0 && perf.triangles > 0, `FPS ${perf.fps.toFixed(1)}, calls ${perf.drawCalls}, tris ${perf.triangles}`);
  results.push(`ℹ 桌面高畫質 1280×800@2x：FPS ${perf.fps.toFixed(1)}，Draw Calls ${perf.drawCalls}，Triangles ${perf.triangles}`);
  await page.getByRole('button', { name: '低畫質' }).click();
  await sleep(1500);
  const perfLow = await T(page, () => window.__TPT__.perf());
  results.push(`ℹ 桌面低畫質 1280×800@1x：FPS ${perfLow.fps.toFixed(1)}，Draw Calls ${perfLow.drawCalls}，Triangles ${perfLow.triangles}`);
  await page.getByRole('button', { name: '高畫質' }).click();
  await page.screenshot({ path: join(SHOTS, 'desktop-perf.png') });
  await page.getByRole('button', { name: /效能/ }).click();

  // 操作說明
  await page.getByRole('button', { name: /說明/ }).click();
  const helpVisible = await page.locator('.help-card').isVisible();
  await page.screenshot({ path: join(SHOTS, 'desktop-help.png') });
  await page.getByRole('button', { name: '關閉說明' }).click();
  check('[桌面] 操作說明開關', helpVisible && !(await page.locator('.help-card').isVisible()));

  // 頁面隱藏時停止渲染
  const frames = await T(page, async () => {
    const info = window.__TPT__.game.render.renderer.info;
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
    const f0 = info.render.frame;
    await new Promise((r) => setTimeout(r, 600));
    const f1 = info.render.frame;
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    document.dispatchEvent(new Event('visibilitychange'));
    await new Promise((r) => setTimeout(r, 600));
    const f2 = info.render.frame;
    return { f0, f1, f2 };
  });
  check('[桌面] 頁面隱藏時停止渲染、恢復後繼續', frames.f1 === frames.f0 && frames.f2 > frames.f1, JSON.stringify(frames));

  await layoutCheck(page, '桌面');
  await finish(ctx);
}

// ═══════════════ 手機（觸控模擬） ═══════════════
async function touch(cdp, type, points) {
  await cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], i) => ({ x, y, id: i, radiusX: 2, radiusY: 2, force: 1 })) });
}
async function touchPath(cdp, from, to, steps = 8) {
  for (let s = 1; s <= steps; s++) {
    const t = s / steps;
    await touch(cdp, 'touchMove', from.map((f, i) => [f[0] + (to[i][0] - f[0]) * t, f[1] + (to[i][1] - f[1]) * t]));
    await sleep(16);
  }
}

for (const [label, device, viewport] of [
  ['手機直向', devices['iPhone 13'], null],
  ['手機橫向', devices['iPhone 13 landscape'], null],
  ['Android 直向', devices['Pixel 7'], null],
]) {
  const ctx = await openPage({ ...device, ...(viewport ? { viewport } : {}) }, label);
  const { page } = ctx;
  const cdp = await ctx.context.newCDPSession(page);
  const vp = page.viewportSize();
  const cx = vp.width / 2;
  const cy = vp.height / 2;
  await page.screenshot({ path: join(SHOTS, `${label === '手機直向' ? 'mobile-portrait' : label === '手機橫向' ? 'mobile-landscape' : 'android-portrait'}.png`) });

  const q = await T(page, () => window.__TPT__.quality());
  check(`[${label}] 觸控裝置預設低畫質`, q.quality === 'low' && q.pixelRatio === 1, JSON.stringify(q));

  // 單指點擊
  let p = await tileScreen(page, 16, 16);
  await touch(cdp, 'touchStart', [[p.x, p.y]]);
  await sleep(40);
  await touch(cdp, 'touchEnd', []);
  await sleep(100);
  let sel = await selected(page);
  check(`[${label}] 單指點擊選取 (16,16)`, sel?.x === 16 && sel?.z === 16, JSON.stringify(sel));
  const ti = await page.locator('.tile-info').innerText();
  check(`[${label}] 顯示選取座標`, ti.includes('(16, 16)'), ti.replace(/\n/g, ' '));

  // 單指拖曳平移
  let c0 = await cam(page);
  await touch(cdp, 'touchStart', [[cx, cy]]);
  await touchPath(cdp, [[cx, cy]], [[cx - 80, cy + 60]]);
  await touch(cdp, 'touchEnd', []);
  await sleep(100);
  let c1 = await cam(page);
  sel = await selected(page);
  check(`[${label}] 單指拖曳平移且不選取`, Math.hypot(c1.targetX - c0.targetX, c1.targetZ - c0.targetZ) > 0.5 && sel?.x === 16 && sel?.z === 16, `Δ=${Math.hypot(c1.targetX - c0.targetX, c1.targetZ - c0.targetZ).toFixed(2)} sel=${JSON.stringify(sel)}`);

  // 雙指捏合縮放
  c0 = await cam(page);
  const a0 = [[cx - 40, cy], [cx + 40, cy]];
  const a1 = [[cx - 120, cy], [cx + 120, cy]];
  await touch(cdp, 'touchStart', [a0[0]]);
  await touch(cdp, 'touchStart', a0);
  await touchPath(cdp, a0, a1);
  await touch(cdp, 'touchEnd', [a1[1]]);
  await sleep(30);
  await touch(cdp, 'touchEnd', []);
  await sleep(100);
  c1 = await cam(page);
  sel = await selected(page);
  check(`[${label}] 雙指捏合放大`, c1.zoom > c0.zoom * 2, `${c0.zoom.toFixed(2)} → ${c1.zoom.toFixed(2)}`);
  check(`[${label}] 雙指操作結束後不誤觸地格`, sel?.x === 16 && sel?.z === 16, JSON.stringify(sel));

  // 雙指旋轉（順時針），中點下方地面點應保持不動
  c0 = await cam(page);
  const midGround0 = await T(page, ([x, y]) => {
    const g = window.__TPT__.game;
    const v = g.rig.groundAt(g.rig.toNdc(x, y, g.render.canvas.getBoundingClientRect()));
    return { x: v.x, z: v.z };
  }, [cx, cy]);
  const probe0 = await T(page, ([x, y]) => {
    const g = window.__TPT__.game;
    const v = g.rig.groundAt(g.rig.toNdc(x, y, g.render.canvas.getBoundingClientRect()));
    return { x: v.x, z: v.z };
  }, [cx + 60, cy]);
  const r = 70;
  const rot = (ang) => [[cx - Math.cos(ang) * r, cy - Math.sin(ang) * r], [cx + Math.cos(ang) * r, cy + Math.sin(ang) * r]];
  await touch(cdp, 'touchStart', [rot(0)[0]]);
  await touch(cdp, 'touchStart', rot(0));
  for (let s = 1; s <= 10; s++) {
    await touch(cdp, 'touchMove', rot((s / 10) * (Math.PI / 3)));
    await sleep(16);
  }
  await touch(cdp, 'touchEnd', []);
  await sleep(100);
  c1 = await cam(page);
  const midGround1 = await T(page, ([x, y]) => {
    const g = window.__TPT__.game;
    const v = g.rig.groundAt(g.rig.toNdc(x, y, g.render.canvas.getBoundingClientRect()));
    return { x: v.x, z: v.z };
  }, [cx, cy]);
  let dyaw = c1.yaw - c0.yaw;
  dyaw = Math.atan2(Math.sin(dyaw), Math.cos(dyaw));
  check(`[${label}] 雙指旋轉 60°`, Math.abs(Math.abs(dyaw) - Math.PI / 3) < 0.05, `Δyaw=${((dyaw * 180) / Math.PI).toFixed(1)}°`);
  check(`[${label}] 雙指旋轉以手指中點為軸`, Math.hypot(midGround1.x - midGround0.x, midGround1.z - midGround0.z) < 0.05);
  // 旋轉方向：手指順時針轉 → 畫面內容跟著順時針轉。中點右方的地面點旋轉後應往下移動。
  const probe1 = await T(page, (w) => {
    const g = window.__TPT__.game;
    const s = g.rig.worldToScreen(w.x, 0, w.z);
    const r = g.render.canvas.getBoundingClientRect();
    return { x: s.x + r.left, y: s.y + r.top };
  }, probe0);
  check(`[${label}] 雙指旋轉方向跟隨手指（順時針）`, probe1.y > cy + 20, `probe y ${cy} → ${probe1.y.toFixed(0)}`);
  sel = await selected(page);
  check(`[${label}] 雙指旋轉後不誤觸地格`, sel?.x === 16 && sel?.z === 16);

  // 雙指同時輕點（不移動）不應選取
  await touch(cdp, 'touchStart', [[cx - 30, cy], [cx + 30, cy]]);
  await sleep(40);
  await touch(cdp, 'touchEnd', []);
  await sleep(80);
  sel = await selected(page);
  check(`[${label}] 雙指輕點不選取`, sel?.x === 16 && sel?.z === 16);

  // 雙指放開一指後剩餘手指平移，且放開時不選取
  await touch(cdp, 'touchStart', [[cx - 50, cy]]);
  await touch(cdp, 'touchStart', [[cx - 50, cy], [cx + 50, cy]]);
  await touchPath(cdp, [[cx - 50, cy], [cx + 50, cy]], [[cx - 60, cy], [cx + 60, cy]], 3);
  await touch(cdp, 'touchEnd', [[cx - 60, cy]]);
  c0 = await cam(page);
  await touchPath(cdp, [[cx - 60, cy]], [[cx - 20, cy + 40]], 4);
  await touch(cdp, 'touchEnd', []);
  await sleep(80);
  c1 = await cam(page);
  sel = await selected(page);
  check(`[${label}] 雙指轉單指可繼續平移、不選取`, Math.hypot(c1.targetX - c0.targetX, c1.targetZ - c0.targetZ) > 0.05 && sel?.x === 16 && sel?.z === 16);

  // 觸控取消
  p = await tileScreen(page, 18, 10);
  await touch(cdp, 'touchStart', [[p.x, p.y]]);
  await touch(cdp, 'touchCancel', []);
  await sleep(80);
  const modeAfterCancel = await T(page, () => window.__TPT__.inputMode());
  sel = await selected(page);
  check(`[${label}] 觸控取消不選取且重設狀態`, modeAfterCancel === 'idle' && sel?.x === 16 && sel?.z === 16, modeAfterCancel);

  // 縮放／旋轉後點選仍準確
  let ok = 0;
  let n = 0;
  // 由畫面上數個位置找出目前可見的地格，再點擊其中心
  const visibleTiles = await T(page, ([w, h]) => {
    const g = window.__TPT__.game;
    const r = g.render.canvas.getBoundingClientRect();
    const out = [];
    for (const [fx, fy] of [[0.3, 0.4], [0.7, 0.45], [0.5, 0.6], [0.35, 0.65], [0.65, 0.35]]) {
      const t = g.pick(g.rig.toNdc(w * fx, h * fy, r));
      if (t) out.push([t.x, t.z]);
    }
    return out;
  }, [vp.width, vp.height]);
  for (const [x, z] of visibleTiles) {
    const s = await tileScreen(page, x, z);
    if (s.x < 0 || s.y < 0 || s.x > vp.width || s.y > vp.height || !(await onCanvas(page, s))) continue;
    n++;
    await touch(cdp, 'touchStart', [[s.x, s.y]]);
    await touch(cdp, 'touchEnd', []);
    await sleep(60);
    const got = await selected(page);
    if (got?.x === x && got?.z === z) ok++;
  }
  check(`[${label}] 觸控縮放旋轉後點選準確（${ok}/${n}）`, n >= 2 && ok === n);

  // 點 UI 按鈕不觸發場景
  const before = await selected(page);
  const btn = page.getByRole('button', { name: /格線/ });
  const bb = await btn.boundingBox();
  await touch(cdp, 'touchStart', [[bb.x + bb.width / 2, bb.y + bb.height / 2]]);
  await touch(cdp, 'touchEnd', []);
  await sleep(150);
  const after = await selected(page);
  const gridVisible = await T(page, () => window.__TPT__.game.world.grid.visible);
  check(`[${label}] 觸控 UI 按鈕不誤觸地格`, JSON.stringify(before) === JSON.stringify(after) && gridVisible === false);
  await btn.tap();
  await page.getByRole('button', { name: /重置視角/ }).tap();
  await sleep(900);
  await page.screenshot({ path: join(SHOTS, `${label === '手機直向' ? 'mobile-portrait' : label === '手機橫向' ? 'mobile-landscape' : 'android-portrait'}-selected.png`) });
  await layoutCheck(page, label);
  // 效能面板（手機）
  await page.getByRole('button', { name: /效能/ }).tap();
  await sleep(1500);
  const perf = await T(page, () => window.__TPT__.perf());
  results.push(`ℹ ${label} ${vp.width}×${vp.height}（低畫質 @${perf.pixelRatio}x）：FPS ${perf.fps.toFixed(1)}，Draw Calls ${perf.drawCalls}，Triangles ${perf.triangles}`);
  await layoutCheck(page, `${label}+效能面板`);
  await page.getByRole('button', { name: /說明/ }).tap();
  await layoutCheck(page, `${label}+說明`);
  await page.getByRole('button', { name: '關閉說明' }).tap();

  if (label === '手機直向') {
    // 方向變更：直向 → 橫向
    await page.setViewportSize({ width: vp.height, height: vp.width });
    await T(page, () => window.dispatchEvent(new Event('orientationchange')));
    await sleep(500);
    const size = await T(page, () => {
      const c = window.__TPT__.game.render.canvas;
      return { cw: c.clientWidth, ch: c.clientHeight, w: innerWidth, h: innerHeight };
    });
    check(`[${label}] 方向變更後畫布尺寸更新`, size.cw === size.w && size.ch === size.h, JSON.stringify(size));
    await layoutCheck(page, `${label}→橫向`);
  }
  await finish(ctx);
}

// ═══════════════ WebGL 不可用 ═══════════════
{
  const context = await browser.newContext({ viewport: { width: 800, height: 600 } });
  await context.addInitScript(() => {
    const orig = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
      if (String(type).startsWith('webgl')) return null;
      return orig.call(this, type, ...rest);
    };
  });
  const page = await context.newPage();
  await page.goto(URL_BASE);
  await page.waitForSelector('.fatal-error', { timeout: 10000 });
  const text = await page.locator('.fatal-error').innerText();
  check('[WebGL 不可用] 顯示明確提示', text.includes('無法啟動 3D 畫面') && text.includes('WebGL'));
  await page.screenshot({ path: join(SHOTS, 'webgl-unavailable.png') });
  await context.close();
}

// 子路徑以外的根目錄資源不應被請求（上方 404 檢查已涵蓋）；確認建置產物使用子路徑
const html = await readFile(join(OUT, 'index.html'), 'utf8');
check('[部署] index.html 資源路徑使用子路徑', html.includes(`src="${SUB}assets/`) && html.includes(`href="${SUB}favicon.svg"`) && !/(src|href)="\/(?!2026-park\/)/.test(html));

await browser.close();
server.close();
console.log('\n' + results.filter((r) => r.startsWith('ℹ')).join('\n'));
console.log(`\n${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
