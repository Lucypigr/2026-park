import type { PerfSnapshot } from '../render/PerfMonitor';
import type { ParkStatus } from '../state/GameState';
import { fmtClock, type Speed } from '../economy/economyConfig';
import { PHASE_LABELS, type ParkPhase } from '../economy/ParkOps';
import type { Quality, Settings } from '../state/Settings';

const ICONS = {
  logo: `<svg viewBox="0 0 32 32" aria-hidden="true"><circle cx="16" cy="13" r="9" fill="none" stroke="currentColor" stroke-width="2"/><path d="M16 4v18M7 13h18M9.6 6.6l12.8 12.8M22.4 6.6 9.6 19.4" stroke="currentColor" stroke-width="1.4"/><path d="M11 29l5-7 5 7" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>`,
  grid: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4h16v16H4zM4 9.33h16M4 14.67h16M9.33 4v16M14.67 4v16" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>`,
  reset: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><path d="M4 4v4.5h4.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><circle cx="12" cy="12" r="2" fill="currentColor"/></svg>`,
  perf: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 20h18M6 16v-4M10.5 16V8M15 16v-6M19.5 16V5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>`,
  help: `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.4 2.3c-.6.3-.9.8-.9 1.5v.4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><circle cx="12" cy="16.8" r="1" fill="currentColor"/></svg>`,
  ops: `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="5" width="17" height="14" rx="2" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M7 15l3-3.5 2.5 2 4.5-5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  staff: `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="7.5" r="3" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M3.5 19c.6-3.4 2.8-5.3 5.5-5.3s4.9 1.9 5.5 5.3" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><path d="M19.5 4.5 16 15.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><path d="M14 15.5h4.5l-1 4h-4.2z" fill="currentColor"/></svg>`,
  land: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3.5 7.5 9 5l6 2.5L20.5 5v11.5L15 19l-6-2.5L3.5 19z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M9 5v11.5M15 7.5V19" stroke="currentColor" stroke-width="1.4" stroke-dasharray="2 2"/></svg>`,
  pause: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13M16 5.5v13" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/></svg>`,
  guests: `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="6.5" r="2.6" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M4.5 20v-5.2a4.5 4.5 0 0 1 9 0V20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><circle cx="16.8" cy="8.5" r="2.1" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M15.6 13.2a3.7 3.7 0 0 1 4.9 3.5V20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>`,
  save: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 4h11l3 3v12a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M8 4v5h7V4M8 20v-6h8v6" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>`,
  heat: `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="3.5" width="17" height="17" rx="2" fill="none" stroke="currentColor" stroke-width="1.6"/><rect x="7" y="7" width="4" height="4" fill="currentColor" opacity=".35"/><rect x="13" y="7" width="4" height="4" fill="currentColor" opacity=".7"/><rect x="7" y="13" width="4" height="4" fill="currentColor"/><rect x="13" y="13" width="4" height="4" fill="currentColor" opacity=".5"/></svg>`,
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
  /** 開啟營運面板（門票、今日收支、財務紀錄、報表） */
  openOps(): void;
  /** 開始營業 */
  startDay(): void;
  /** 時間倍率（0＝暫停） */
  setSpeed(speed: Speed): void;
  /** 查看結算報表 */
  showReport(): void;
  /** 存檔面板（手動存檔、匯出、返回主選單） */
  openSave(): void;
  /** M07-A：員工管理面板 */
  openStaff(): void;
  /** M08-C：進入／離開土地管理模式 */
  toggleLand(): void;
  /** M11：開啟／關閉熱區圖 */
  toggleHeatmap(): void;
}

/** 頂部狀態列的時間資訊 */
export interface ClockView {
  readonly day: number;
  readonly minute: number;
  readonly phase: ParkPhase;
  readonly speed: Speed;
  /** 今日營業利潤 */
  readonly profit: number;
}

const SHORT_PHASE: Record<ParkPhase, string> = { preparing: '準備', open: '營業', closing: '清場', settlement: '結算' };

export const fmtSigned = (n: number) => `${n < 0 ? '−' : n > 0 ? '+' : ''}$${Math.abs(n).toLocaleString('en-US')}`;

/** 繁體中文 HUD：狀態列、地格資訊、工具列、效能面板與操作說明 */
export class Hud {
  readonly root: HTMLElement;
  private readonly moneyEl: HTMLElement;
  private readonly dayLabel: HTMLElement;
  private readonly dayEl: HTMLElement;
  private readonly profitEl: HTMLElement;
  private readonly timeCtl: HTMLElement;
  private readonly startBtn: HTMLButtonElement;
  private readonly reportBtn: HTMLButtonElement;
  private readonly speedGroup: HTMLElement;
  private readonly speedBtns = new Map<Speed, HTMLButtonElement>();
  private clockKey = '';
  private repKey = '';
  private readonly repEl: HTMLElement;
  private readonly repLabel: HTMLElement;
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
  private readonly opsBtn: HTMLButtonElement;
  private readonly staffBtn: HTMLButtonElement;
  private readonly landBtn: HTMLButtonElement;
  private readonly heatBtn: HTMLButtonElement;
  private readonly saveBtn: HTMLButtonElement;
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
    this.dayEl = stat('Day 1', 'stat-day');
    this.dayLabel = this.dayEl.previousElementSibling as HTMLElement;
    this.guestsEl = stat('遊客');
    this.profitEl = stat('今日損益', 'stat-profit');
    // M08-A：園區聲望與等級（標籤顯示已解鎖等級，數值為目前聲望）
    this.repEl = stat('聲望 Lv.1', 'stat-rep');
    this.repLabel = this.repEl.previousElementSibling as HTMLElement;
    this.statusEl = stat('狀態', 'stat-status');

    // —— 時間控制：準備中顯示「開始營業」；營業／清場顯示暫停與倍速；結算顯示「查看結算」 ——
    this.timeCtl = el('div', 'time-ctl');
    this.timeCtl.setAttribute('role', 'group');
    this.timeCtl.setAttribute('aria-label', '營業與時間控制');
    this.startBtn = el('button', 'time-main', '開始營業') as HTMLButtonElement;
    this.startBtn.type = 'button';
    this.startBtn.dataset.action = 'start-day';
    this.startBtn.setAttribute('aria-label', '開始營業');
    this.startBtn.addEventListener('click', () => actions.startDay());
    this.reportBtn = el('button', 'time-main', '查看結算') as HTMLButtonElement;
    this.reportBtn.type = 'button';
    this.reportBtn.dataset.action = 'show-report';
    this.reportBtn.setAttribute('aria-label', '查看今日結算報表');
    this.reportBtn.addEventListener('click', () => actions.showReport());
    this.speedGroup = el('div', 'segmented speed-group');
    for (const sp of [0, 1, 2, 4] as Speed[]) {
      const b = el('button', 'seg-btn speed-btn', sp === 0 ? ICONS.pause : `${sp}×`) as HTMLButtonElement;
      b.type = 'button';
      b.dataset.speed = String(sp);
      b.setAttribute('aria-label', sp === 0 ? '暫停' : `${sp} 倍速`);
      b.title = sp === 0 ? '暫停（仍可建造與調整價格）' : `${sp} 倍速`;
      b.addEventListener('click', () => actions.setSpeed(sp));
      this.speedBtns.set(sp, b);
      this.speedGroup.append(b);
    }
    this.timeCtl.append(this.startBtn, this.speedGroup, this.reportBtn);
    top.append(brand, stats, this.timeCtl);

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
    resetBtn.classList.add('compact-label');
    this.opsBtn = btn(ICONS.ops, '營運', '營運面板：門票、今日收支、財務紀錄與每日報表');
    this.opsBtn.dataset.action = 'open-ops';
    this.opsBtn.classList.add('ops-btn');
    this.staffBtn = btn(ICONS.staff, '員工', '員工管理：聘僱、解僱與分配清潔人員');
    this.staffBtn.classList.add('staff-btn');
    this.staffBtn.setAttribute('aria-label', '員工管理');
    this.staffBtn.dataset.action = 'open-staff';
    this.landBtn = btn(ICONS.land, '土地', '土地管理：查看與購買相鄰地塊，擴建園區', false);
    this.landBtn.classList.add('land-btn-tool');
    this.landBtn.setAttribute('aria-label', '土地管理');
    this.landBtn.dataset.action = 'open-land';
    this.heatBtn = btn(ICONS.heat, '熱區', '熱區圖：遊客密度、道路通行、排隊擁擠、清潔度、未滿足需求', false);
    this.heatBtn.classList.add('heat-btn-tool', 'compact-label');
    this.heatBtn.setAttribute('aria-label', '熱區圖');
    this.heatBtn.dataset.action = 'open-heatmap';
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
    this.helpBtn.classList.add('compact-label');
    this.perfBtn.classList.add('compact-label');
    this.saveBtn = btn(ICONS.save, '存檔', '存檔與選單：手動存檔、匯出存檔、返回主選單', false);
    this.saveBtn.classList.add('save-btn');
    this.saveBtn.setAttribute('aria-label', '存檔與選單');
    this.saveBtn.dataset.action = 'open-save';
    this.saveBtn.addEventListener('click', () => actions.openSave());

    this.gridBtn.addEventListener('click', () => settings.set('showGrid', !settings.value.showGrid));
    this.perfBtn.addEventListener('click', () => settings.set('showPerf', !settings.value.showPerf));
    resetBtn.addEventListener('click', () => actions.resetView());
    this.opsBtn.addEventListener('click', () => actions.openOps());
    this.staffBtn.addEventListener('click', () => actions.openStaff());
    this.landBtn.addEventListener('click', () => actions.toggleLand());
    this.heatBtn.addEventListener('click', () => actions.toggleHeatmap());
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
         <div><h3>每日營運</h3><ul>
           <li>準備中可建造與定價，按上方 <b>開始營業</b> 開園（09:00–18:00，1 倍速約 6 分鐘）</li>
           <li><b>暫停／1×／2×／4×</b> 調整時間；暫停時仍可建造與調整價格</li>
           <li>18:00 閉園清場，遊客全部離園後結算，按 <b>下一日</b> 繼續</li>
           <li>點選 <b>園區入口</b> 或工具列 <b>營運</b> 設定門票、查看收支與報表</li></ul></div>
         <div><h3>遊客與設施</h3><ul>
           <li>遊客入園時付門票，登乘遊樂設施時付票價；價格過高時遊客不入園或改選其他設施</li>
           <li>點選設施可設定票價、開放／停止營運，查看今日收支與載客率</li>
           <li><b>點選遊客</b> 查看行為、目標與剩餘金錢</li></ul></div>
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

  /** 更新日期、時間、階段、速度與今日損益（內容不變時不更新 DOM） */
  setClock(c: ClockView): void {
    const key = `${c.day}|${fmtClock(c.minute)}|${c.phase}|${c.speed}|${c.profit}`;
    if (key === this.clockKey) return;
    this.clockKey = key;
    this.dayLabel.textContent = `Day ${c.day}`;
    this.dayEl.textContent = fmtClock(c.minute);
    this.profitEl.textContent = fmtSigned(c.profit);
    this.profitEl.parentElement!.classList.toggle('neg', c.profit < 0);
    this.profitEl.parentElement!.classList.toggle('pos', c.profit > 0);
    const dot = c.phase === 'open' ? 'open' : c.phase === 'closing' ? 'closing' : 'closed';
    this.statusEl.innerHTML = `<span class="status-dot ${dot}"></span><span class="phase-long">${PHASE_LABELS[c.phase]}</span><span class="phase-short">${SHORT_PHASE[c.phase]}</span>`;
    this.statusEl.dataset.phase = c.phase;
    this.startBtn.hidden = c.phase !== 'preparing';
    this.reportBtn.hidden = c.phase !== 'settlement';
    this.speedGroup.hidden = c.phase !== 'open' && c.phase !== 'closing';
    for (const [sp, b] of this.speedBtns) b.setAttribute('aria-pressed', String(sp === c.speed));
    this.root.dataset.phase = c.phase;
    this.root.classList.toggle('paused', c.speed === 0 && (c.phase === 'open' || c.phase === 'closing'));
  }

  /** M08-A：園區聲望（0–100）與已解鎖等級 */
  setReputation(r: { value: number; level: number; name: string }): void {
    const v = (Math.round(r.value * 10) / 10).toFixed(1);
    const key = `${v}|${r.level}`;
    if (key === this.repKey) return;
    this.repKey = key;
    this.repLabel.textContent = `聲望 Lv.${r.level}`;
    this.repEl.textContent = v;
    const box = this.repEl.parentElement!;
    box.dataset.lv = String(r.level);
    box.title = `園區等級 Lv.${r.level} ${r.name}・聲望 ${v}／100`;
    box.setAttribute('aria-label', `園區等級 Lv.${r.level} ${r.name}，聲望 ${v}`);
  }

  /** 存檔狀態（工具列存檔按鈕的標記：未保存、失敗、衝突） */
  setSaveState(state: 'saved' | 'unsaved' | 'error' | 'conflict' | 'off', panelOpen: boolean): void {
    this.saveBtn.dataset.save = state;
    this.saveBtn.setAttribute('aria-pressed', String(panelOpen));
    const label = { saved: '已存檔', unsaved: '有未保存的進度', error: '存檔失敗', conflict: '存檔衝突', off: '' }[state];
    this.saveBtn.setAttribute('aria-label', label ? `存檔與選單（${label}）` : '存檔與選單');
    this.saveBtn.title = label ? `存檔與選單：${label}` : '存檔與選單';
  }

  toggleHelp(force?: boolean): void {
    const show = force ?? this.helpCard.hidden;
    this.helpCard.hidden = !show;
    this.helpBtn.setAttribute('aria-pressed', String(show));
  }

  /** M11：熱區圖按鈕狀態 */
  setHeatmap(on: boolean): void {
    this.heatBtn.setAttribute('aria-pressed', String(on));
  }

  /** M08-C：土地管理模式按鈕狀態 */
  setLandMode(on: boolean): void {
    this.landBtn.setAttribute('aria-pressed', String(on));
  }

  setStatus(s: ParkStatus): void {
    this.moneyEl.textContent = `${s.money < 0 ? '−' : ''}$${Math.abs(s.money).toLocaleString('en-US')}`;
    const neg = s.money < 0;
    this.moneyEl.parentElement!.classList.toggle('neg', neg);
    this.moneyEl.parentElement!.title = neg ? '資金為負數：無法建造，請提高收入或減少營運成本' : '';
    this.guestsEl.textContent = `${s.guests.toLocaleString('en-US')} 人`;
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
