import type { PerfSnapshot } from '../render/PerfMonitor';
import type { ParkStatus } from '../state/GameState';
import type { Quality, Settings } from '../state/Settings';

const ICONS = {
  logo: `<svg viewBox="0 0 32 32" aria-hidden="true"><circle cx="16" cy="13" r="9" fill="none" stroke="currentColor" stroke-width="2"/><path d="M16 4v18M7 13h18M9.6 6.6l12.8 12.8M22.4 6.6 9.6 19.4" stroke="currentColor" stroke-width="1.4"/><path d="M11 29l5-7 5 7" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>`,
  grid: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4h16v16H4zM4 9.33h16M4 14.67h16M9.33 4v16M14.67 4v16" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>`,
  reset: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><path d="M4 4v4.5h4.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><circle cx="12" cy="12" r="2" fill="currentColor"/></svg>`,
  perf: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 20h18M6 16v-4M10.5 16V8M15 16v-6M19.5 16V5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>`,
  help: `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.4 2.3c-.6.3-.9.8-.9 1.5v.4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><circle cx="12" cy="16.8" r="1" fill="currentColor"/></svg>`,
  guests: `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="6.5" r="2.6" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M4.5 20v-5.2a4.5 4.5 0 0 1 9 0V20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><circle cx="16.8" cy="8.5" r="2.1" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M15.6 13.2a3.7 3.7 0 0 1 4.9 3.5V20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>`,
  quality: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l2.6 5.6 6 .7-4.5 4.1 1.2 6L12 16.4 6.7 19.4l1.2-6L3.4 9.3l6-.7z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>`,
};

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, html?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html !== undefined) e.innerHTML = html;
  return e;
}

export interface HudActions {
  resetView(): void;
  /** 切換遊客測試模式（M03；正式營運於 M05 實作） */
  toggleGuestTest(): void;
}

/** 繁體中文 HUD：狀態列、地格資訊、工具列、效能面板與操作說明 */
export class Hud {
  readonly root: HTMLElement;
  private readonly moneyEl: HTMLElement;
  private readonly dayEl: HTMLElement;
  private readonly guestsEl: HTMLElement;
  private readonly statusEl: HTMLElement;
  /** 底部區域：情境列、建造清單與工具列（以 flex 排版避免重疊） */
  readonly bottom: HTMLElement;
  readonly bottomRow: HTMLElement;
  private readonly perfPanel: HTMLElement;
  private readonly helpCard: HTMLElement;
  private readonly gridBtn: HTMLButtonElement;
  private readonly perfBtn: HTMLButtonElement;
  private readonly helpBtn: HTMLButtonElement;
  private readonly guestBtn: HTMLButtonElement;
  private readonly qualityBtns: Record<Quality, HTMLButtonElement>;

  constructor(container: HTMLElement, settings: Settings, actions: HudActions) {
    this.root = el('div', 'hud');

    // —— 頂部狀態列 ——
    const top = el('header', 'hud-top panel');
    const brand = el('div', 'brand', `<span class="brand-logo">${ICONS.logo}</span><span class="brand-name">Tiny Park Tycoon</span>`);
    const stats = el('div', 'stats');
    const stat = (label: string, cls = '') => {
      const s = el('div', `stat ${cls}`.trim());
      s.append(el('span', 'stat-label', label));
      const v = el('span', 'stat-value');
      s.append(v);
      stats.append(s);
      return v;
    };
    this.moneyEl = stat('資金', 'stat-money');
    this.dayEl = stat('日期');
    this.guestsEl = stat('遊客');
    this.statusEl = stat('狀態', 'stat-status');
    top.append(brand, stats);

    // —— 工具列 ——
    const bar = el('nav', 'toolbar panel');
    bar.setAttribute('aria-label', '工具列');
    const btn = (icon: string, label: string, title: string, pressed?: boolean) => {
      const b = el('button', 'tool-btn', `${icon}<span class="tool-label">${label}</span>`) as HTMLButtonElement;
      b.type = 'button';
      b.title = title;
      b.setAttribute('aria-label', label);
      if (pressed !== undefined) b.setAttribute('aria-pressed', String(pressed));
      bar.append(b);
      return b;
    };
    this.gridBtn = btn(ICONS.grid, '格線', '顯示／隱藏建造格線', settings.value.showGrid);
    const resetBtn = btn(ICONS.reset, '重置視角', '回到預設視角');
    this.guestBtn = btn(ICONS.guests, '遊客測試', '遊客測試模式：自動生成遊客（不產生收入，正式營運於後續版本）', false);
    this.guestBtn.classList.add('guest-test-btn');
    const qualityGroup = el('div', 'quality-group');
    qualityGroup.setAttribute('role', 'group');
    qualityGroup.setAttribute('aria-label', '畫質');
    qualityGroup.append(el('span', 'quality-icon', ICONS.quality), el('span', 'tool-label quality-title', '畫質'));
    const seg = el('div', 'segmented');
    const qb = (q: Quality, label: string) => {
      const b = el('button', 'seg-btn', label) as HTMLButtonElement;
      b.type = 'button';
      b.dataset.quality = q;
      b.setAttribute('aria-label', `${label}畫質`);
      b.title = q === 'low' ? '低畫質：較低解析度與陰影，省電' : '高畫質：高解析度與柔和陰影';
      b.addEventListener('click', () => settings.set('quality', q));
      seg.append(b);
      return b;
    };
    this.qualityBtns = { low: qb('low', '低'), high: qb('high', '高') };
    qualityGroup.append(seg);
    bar.append(qualityGroup);
    this.perfBtn = btn(ICONS.perf, '效能', '顯示／隱藏效能資訊（開發用）', settings.value.showPerf);
    this.helpBtn = btn(ICONS.help, '說明', '操作說明', false);

    this.gridBtn.addEventListener('click', () => settings.set('showGrid', !settings.value.showGrid));
    this.perfBtn.addEventListener('click', () => settings.set('showPerf', !settings.value.showPerf));
    resetBtn.addEventListener('click', () => actions.resetView());
    this.guestBtn.addEventListener('click', () => actions.toggleGuestTest());
    this.helpBtn.addEventListener('click', () => this.toggleHelp());

    // —— 效能面板 ——
    this.perfPanel = el('aside', 'perf-panel panel');
    this.perfPanel.setAttribute('aria-label', '效能資訊');
    this.perfPanel.hidden = true;

    // —— 操作說明 ——
    this.helpCard = el(
      'section',
      'help-card panel',
      `<div class="help-head"><h2>操作說明</h2><button type="button" class="help-close" aria-label="關閉說明">✕</button></div>
       <div class="help-cols">
         <div><h3>電腦</h3><ul>
           <li><b>左鍵</b> 選取地格／設施</li>
           <li><b>中鍵拖曳</b>、<b>左鍵拖曳</b> 或 <b>WASD／方向鍵</b> 平移</li>
           <li><b>右鍵拖曳</b> 旋轉與調整俯角（Q／E 旋轉）</li>
           <li><b>滾輪</b> 縮放</li></ul></div>
         <div><h3>手機／平板</h3><ul>
           <li><b>單指點擊</b> 選取地格／設施</li>
           <li><b>單指拖曳</b> 平移</li>
           <li><b>雙指捏合</b> 縮放、<b>雙指轉動</b> 旋轉</li></ul></div>
         <div><h3>建造（電腦）</h3><ul>
           <li>從下方 <b>建造選單</b> 選擇項目，游標預覽、<b>左鍵</b> 放置</li>
           <li><b>R</b> 旋轉、<b>Enter</b> 確認、<b>Esc</b> 取消</li>
           <li>道路：<b>按住左鍵拖曳</b> 連續鋪設</li></ul></div>
         <div><h3>建造（手機）</h3><ul>
           <li>選擇項目後 <b>點選地面</b> 移動預覽，按 <b>確認</b> 建造</li>
           <li>道路：點選 <b>起點</b> 與 <b>終點</b> 後確認</li>
           <li>點選已建造的設施可 <b>移動</b> 或 <b>拆除</b>（拆除需再次確認）</li></ul></div>
         <div><h3>遊客（測試模式）</h3><ul>
           <li>按工具列的 <b>遊客測試</b> 開始自動生成遊客（需以道路連接入口與設施）</li>
           <li><b>點選遊客</b> 查看編號、行為、目標與已參觀數量</li>
           <li>關閉後停止生成，園內遊客會陸續離園；不產生任何收入</li></ul></div>
       </div>
       <p class="help-note">綠色預覽＝可建造、紅色＝不可建造；藍色箭頭為設施入口，需以道路連接到園區入口。拆除退還 50% 建造費。</p>`,
    );
    this.helpCard.hidden = true;
    this.helpCard.querySelector('.help-close')!.addEventListener('click', () => this.toggleHelp(false));

    this.bottom = el('div', 'hud-bottom');
    this.bottomRow = el('div', 'bottom-row');
    this.bottomRow.append(bar);
    this.bottom.append(this.bottomRow);
    this.root.append(top, this.perfPanel, this.bottom, this.helpCard);
    container.append(this.root);

    settings.subscribe((s) => {
      this.gridBtn.setAttribute('aria-pressed', String(s.showGrid));
      this.perfBtn.setAttribute('aria-pressed', String(s.showPerf));
      this.perfPanel.hidden = !s.showPerf;
      for (const q of ['low', 'high'] as Quality[]) this.qualityBtns[q].setAttribute('aria-pressed', String(s.quality === q));
    });
  }

  setGuestTest(on: boolean): void {
    this.guestBtn.setAttribute('aria-pressed', String(on));
  }

  toggleHelp(force?: boolean): void {
    const show = force ?? this.helpCard.hidden;
    this.helpCard.hidden = !show;
    this.helpBtn.setAttribute('aria-pressed', String(show));
  }

  setStatus(s: ParkStatus): void {
    this.moneyEl.textContent = `$${s.money.toLocaleString('en-US')}`;
    this.dayEl.textContent = `Day ${s.day}`;
    this.guestsEl.textContent = `${s.guests.toLocaleString('en-US')} 人`;
    this.statusEl.innerHTML = `<span class="status-dot ${s.isOpen ? 'open' : 'closed'}"></span>${s.isOpen ? '營業中' : '閉園'}`;
  }

  setPerf(p: PerfSnapshot, quality: Quality): void {
    if (this.perfPanel.hidden) return;
    const fmt = (n: number) => n.toLocaleString('en-US');
    this.perfPanel.innerHTML =
      `<dl>` +
      `<dt>FPS</dt><dd data-perf="fps">${p.fps.toFixed(0)}</dd>` +
      `<dt>Frame</dt><dd>${p.frameMs.toFixed(1)} ms</dd>` +
      `<dt>Draw Calls</dt><dd data-perf="calls">${fmt(p.drawCalls)}</dd>` +
      `<dt>Triangles</dt><dd data-perf="tris">${fmt(p.triangles)}</dd>` +
      `<dt>Geometries</dt><dd>${fmt(p.geometries)}</dd>` +
      `<dt>Textures</dt><dd>${fmt(p.textures)}</dd>` +
      `<dt>Resolution</dt><dd>${p.width}×${p.height} @${p.pixelRatio.toFixed(2)}x</dd>` +
      `<dt>畫質</dt><dd>${quality === 'high' ? '高' : '低'}</dd>` +
      `</dl>`;
  }
}

/** WebGL 無法使用或初始化失敗時的提示 */
export function showFatalError(container: HTMLElement, title: string, detail: string): void {
  const box = el(
    'div',
    'fatal-error',
    `<div class="fatal-card panel"><h1>${title}</h1><p>${detail}</p>
     <ul><li>請使用最新版 Chrome、Edge、Firefox 或 Safari。</li>
     <li>確認瀏覽器已啟用硬體加速（WebGL）。</li>
     <li>iOS 請更新至 iOS 15 以上版本。</li></ul>
     <button type="button" class="fatal-reload">重新載入</button></div>`,
  );
  box.querySelector('.fatal-reload')!.addEventListener('click', () => location.reload());
  container.append(box);
}
