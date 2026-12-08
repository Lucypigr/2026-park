import type { Tile } from '../map/GridMap';
import type { PerfSnapshot } from '../render/PerfMonitor';
import type { ParkStatus } from '../state/GameState';
import type { Quality, Settings } from '../state/Settings';

const ICONS = {
  logo: `<svg viewBox="0 0 32 32" aria-hidden="true"><circle cx="16" cy="13" r="9" fill="none" stroke="currentColor" stroke-width="2"/><path d="M16 4v18M7 13h18M9.6 6.6l12.8 12.8M22.4 6.6 9.6 19.4" stroke="currentColor" stroke-width="1.4"/><path d="M11 29l5-7 5 7" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>`,
  grid: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4h16v16H4zM4 9.33h16M4 14.67h16M9.33 4v16M14.67 4v16" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>`,
  reset: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><path d="M4 4v4.5h4.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><circle cx="12" cy="12" r="2" fill="currentColor"/></svg>`,
  perf: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 20h18M6 16v-4M10.5 16V8M15 16v-6M19.5 16V5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>`,
  help: `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.4 2.3c-.6.3-.9.8-.9 1.5v.4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><circle cx="12" cy="16.8" r="1" fill="currentColor"/></svg>`,
  quality: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l2.6 5.6 6 .7-4.5 4.1 1.2 6L12 16.4 6.7 19.4l1.2-6L3.4 9.3l6-.7z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>`,
};

const TILE_KIND_LABEL: Record<Tile['kind'], string> = { grass: '草地', entrance: '園區入口' };

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, html?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html !== undefined) e.innerHTML = html;
  return e;
}

export interface HudActions {
  resetView(): void;
}

/** 繁體中文 HUD：狀態列、地格資訊、工具列、效能面板與操作說明 */
export class Hud {
  readonly root: HTMLElement;
  private readonly moneyEl: HTMLElement;
  private readonly dayEl: HTMLElement;
  private readonly guestsEl: HTMLElement;
  private readonly statusEl: HTMLElement;
  private readonly tileInfo: HTMLElement;
  private readonly perfPanel: HTMLElement;
  private readonly helpCard: HTMLElement;
  private readonly gridBtn: HTMLButtonElement;
  private readonly perfBtn: HTMLButtonElement;
  private readonly helpBtn: HTMLButtonElement;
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

    // —— 地格資訊 ——
    this.tileInfo = el('div', 'tile-info panel');
    this.tileInfo.setAttribute('aria-live', 'polite');
    this.setSelectedTile(null);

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
           <li><b>左鍵</b> 選取地格</li>
           <li><b>中鍵拖曳</b>、<b>左鍵拖曳</b> 或 <b>WASD／方向鍵</b> 平移</li>
           <li><b>右鍵拖曳</b> 旋轉與調整俯角（Q／E 旋轉）</li>
           <li><b>滾輪</b> 縮放</li></ul></div>
         <div><h3>手機／平板</h3><ul>
           <li><b>單指點擊</b> 選取地格</li>
           <li><b>單指拖曳</b> 平移</li>
           <li><b>雙指捏合</b> 縮放、<b>雙指轉動</b> 旋轉</li></ul></div>
       </div>`,
    );
    this.helpCard.hidden = true;
    this.helpCard.querySelector('.help-close')!.addEventListener('click', () => this.toggleHelp(false));

    this.root.append(top, this.perfPanel, this.tileInfo, bar, this.helpCard);
    container.append(this.root);

    settings.subscribe((s) => {
      this.gridBtn.setAttribute('aria-pressed', String(s.showGrid));
      this.perfBtn.setAttribute('aria-pressed', String(s.showPerf));
      this.perfPanel.hidden = !s.showPerf;
      for (const q of ['low', 'high'] as Quality[]) this.qualityBtns[q].setAttribute('aria-pressed', String(s.quality === q));
    });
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

  setSelectedTile(tile: Tile | null): void {
    if (!tile) {
      this.tileInfo.classList.add('empty');
      this.tileInfo.innerHTML = `<span class="tile-hint">點選地格查看座標</span>`;
      return;
    }
    this.tileInfo.classList.remove('empty');
    this.tileInfo.innerHTML =
      `<span class="tile-title">地格</span>` +
      `<span class="tile-coord" data-x="${tile.x}" data-z="${tile.z}">(${tile.x}, ${tile.z})</span>` +
      `<span class="tile-kind">${TILE_KIND_LABEL[tile.kind]}</span>` +
      `<span class="tile-build ${tile.buildable ? 'ok' : 'no'}">${tile.buildable ? '可建造' : '不可建造'}</span>`;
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
