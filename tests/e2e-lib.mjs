/**
 * 瀏覽器驗收測試共用設定：子路徑建置、只服務 /2026-park/ 的靜態伺服器、瀏覽器啟動、檢查與排版工具。
 * 由 tests/e2e.mjs（M01）與 tests/e2e-build.mjs（M02 建造）共用。
 */
import { chromium } from 'playwright';
import { execSync } from 'node:child_process';
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { existsSync, statSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';

export const ROOT = resolve(import.meta.dirname, '..');
export const OUT_DEFAULT = join(ROOT, 'dist-e2e');
export const SUB = '/2026-park/';
export const SHOTS = join(ROOT, 'screenshots');

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json' };

export async function setupE2E({ build = true, port = 4321, outDir = 'dist-e2e', env = {} } = {}) {
  const OUT = join(ROOT, outDir);
  // —— 建置 ——
  if (build) {
    console.log('▶ build with BASE_PATH=' + SUB);
    execSync(`npx vite build --outDir ${outDir} --emptyOutDir`, {
      cwd: ROOT,
      stdio: 'inherit',
      env: { ...process.env, ...env, BASE_PATH: SUB },
    });
  } else if (!existsSync(join(OUT, 'index.html'))) {
    throw new Error(`${outDir}/ 不存在，請先執行不含 --skip-build 的測試`);
  }

  // —— 子路徑靜態伺服器 ——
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
  await new Promise((r) => server.listen(port, r));
  const URL_BASE = `http://localhost:${port}${SUB}`;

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

  /**
   * 開啟新的瀏覽器環境（獨立的 localStorage）。M06-B 起遊戲先顯示主選單：
   * menu＝'new'（預設）點選「開始新遊戲」進入遊戲；'keep' 停留在主選單。
   */
  async function openPage(contextOpts, label, { menu = 'new' } = {}) {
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
    if (menu === 'new') {
      await page.click('[data-action="menu-new"]');
      await page.waitForFunction(() => window.__TPT__.save.menuOpen() === false, null, { timeout: 10000 });
      await sleep(300);
    }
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
      // 操作說明與營運面板為置中對話框，允許覆蓋其他面板，只檢查是否超出畫面
      const all = [...document.querySelectorAll('.hud .panel')];
      const isModal = (e) => e.classList.contains('help-card') || e.classList.contains('ops-card') || e.classList.contains('staff-card') || e.classList.contains('save-card');
      const rects = all
        .filter((e) => !isModal(e))
        .filter((e) => !e.hidden && getComputedStyle(e).display !== 'none')
        .map((e) => ({ cls: e.className, r: e.getBoundingClientRect().toJSON() }));
      const modal = all.filter((e) => isModal(e) && !e.hidden).map((e) => ({ cls: e.className, r: e.getBoundingClientRect().toJSON() }));
      const overflow = [...rects, ...modal].filter(({ r }) => r.left < -0.5 || r.top < -0.5 || r.right > vw + 0.5 || r.bottom > vh + 0.5);
      const overlaps = [];
      for (let i = 0; i < rects.length; i++)
        for (let j = i + 1; j < rects.length; j++) {
          const a = rects[i].r;
          const b = rects[j].r;
          if (a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom) overlaps.push(`${rects[i].cls} × ${rects[j].cls}`);
        }
      // 文字溢出（按鈕、統計）
      const clipped = [...document.querySelectorAll('.hud .stat-value, .hud .stat-label, .hud .tool-btn, .hud .brand-name, .hud .tile-info, .hud .ctx-btn, .hud .tray-item, .hud .dock-btn, .hud .time-main, .hud .speed-btn, .hud .ops-tab, .hud .ps-label')]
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

  // —— 觸控（CDP） ——
  // 事件時間戳記採「虛擬時鐘」：每次觸控序列開始時取目前時間，之後每個事件 +30ms。
  // 軟體渲染（SwiftShader）下一個影格可能長達數百毫秒，若用實際送達時間，點擊會被誤判為長按；
  // 指定 timestamp 讓事件時間等同真實裝置上的手勢節奏。
  let touchClock = 0;
  let activeTouches = 0;
  async function touch(cdp, type, points) {
    touchClock = activeTouches === 0 && type === 'touchStart' ? Math.max(Date.now() / 1000, touchClock + 0.03) : touchClock + 0.03;
    activeTouches = type === 'touchCancel' ? 0 : points.length;
    await cdp.send('Input.dispatchTouchEvent', {
      type,
      timestamp: touchClock,
      touchPoints: points.map(([x, y], i) => ({ x, y, id: i, radiusX: 2, radiusY: 2, force: 1 })),
    });
  }
  async function touchPath(cdp, from, to, steps = 8) {
    for (let s = 1; s <= steps; s++) {
      const t = s / steps;
      await touch(cdp, 'touchMove', from.map((f, i) => [f[0] + (to[i][0] - f[0]) * t, f[1] + (to[i][1] - f[1]) * t]));
      await sleep(16);
    }
  }

  async function done() {
    await browser.close();
    server.close();
    console.log('\n' + results.filter((r) => r.startsWith('ℹ')).join('\n'));
    console.log(`\n${passes} passed, ${failures} failed`);
    process.exit(failures ? 1 : 0);
  }

  return { OUT, SUB, SHOTS, URL_BASE, browser, check, results, sleep, openPage, T, cam, selected, tileScreen, onCanvas, layoutCheck, finish, touch, touchPath, done };
}
