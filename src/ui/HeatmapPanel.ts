import { HEATMAP_META, HEATMAP_MODES, type HeatmapMode } from '../economy/HeatmapStats';
import { HEAT_RAMP } from '../world/HeatmapView';
import { el } from './Hud';

/** 熱區面板資料來源（由 Game 實作；只切換顯示，不改變模擬） */
export interface HeatmapSource {
  mode(): HeatmapMode | null;
  setMode(mode: HeatmapMode | null): void;
  /** 圖例上限與目前最大值 */
  scale(mode: HeatmapMode): { max: number; scaleMax: number; samples: number };
}

const fmt = (mode: HeatmapMode, v: number) => (mode === 'queue' ? `${Math.round(v * 100)}%` : v >= 10 ? Math.round(v).toString() : (Math.round(v * 10) / 10).toString());

/**
 * M11 熱區面板：模式切換（遊客密度／道路通行／排隊擁擠／清潔度／未滿足需求）與圖例。
 * 統計以固定模擬時間取樣（HeatmapStats），開關與切換只影響顯示。
 */
export class HeatmapPanel {
  readonly root: HTMLElement;
  private readonly src: HeatmapSource;
  private readonly btns = new Map<HeatmapMode, HTMLButtonElement>();
  private readonly legend: HTMLElement;
  private key = '';

  constructor(parent: HTMLElement, src: HeatmapSource) {
    this.src = src;
    this.root = el('section', 'heat-card panel');
    this.root.setAttribute('role', 'region');
    this.root.setAttribute('aria-label', '熱區圖');
    this.root.hidden = true;
    const head = el('div', 'heat-head');
    head.append(el('h2', '', '熱區圖'));
    const close = el('button', 'heat-close', '✕') as HTMLButtonElement;
    close.type = 'button';
    close.setAttribute('aria-label', '關閉熱區圖');
    close.addEventListener('click', () => this.src.setMode(null));
    head.append(close);
    const seg = el('div', 'heat-modes');
    seg.setAttribute('role', 'group');
    seg.setAttribute('aria-label', '熱區模式');
    for (const m of HEATMAP_MODES) {
      const b = el('button', 'heat-mode', HEATMAP_META[m].label) as HTMLButtonElement;
      b.type = 'button';
      b.dataset.mode = m;
      b.title = HEATMAP_META[m].hint;
      b.setAttribute('aria-label', `熱區模式：${HEATMAP_META[m].label}`);
      b.addEventListener('click', () => this.src.setMode(m));
      this.btns.set(m, b);
      seg.append(b);
    }
    this.legend = el('div', 'heat-legend');
    this.root.append(head, seg, this.legend);
    parent.append(this.root);
  }

  get isOpen(): boolean {
    return !this.root.hidden;
  }

  /** 依目前模式更新（內容 key 不變時不重建 DOM） */
  render(): void {
    const mode = this.src.mode();
    this.root.hidden = mode === null;
    if (mode === null) return;
    const s = this.src.scale(mode);
    const key = `${mode}|${fmt(mode, s.scaleMax)}|${fmt(mode, s.max)}|${s.samples > 0}`;
    if (key === this.key) return;
    this.key = key;
    for (const [m, b] of this.btns) b.setAttribute('aria-pressed', String(m === mode));
    const meta = HEATMAP_META[mode];
    const grad = `linear-gradient(90deg, ${HEAT_RAMP.map((c, i) => `${c} ${Math.round((i / (HEAT_RAMP.length - 1)) * 100)}%`).join(', ')})`;
    const label = `${meta.label}圖例：0 到 ${fmt(mode, s.scaleMax)} ${meta.unit}，目前最高 ${fmt(mode, s.max)}`;
    this.legend.innerHTML =
      `<div class="heat-bar" role="img" aria-label="${label}" style="background:${grad}"></div>` +
      `<div class="heat-ticks"><span>0</span><span>${fmt(mode, s.scaleMax / 2)}</span><span>${fmt(mode, s.scaleMax)}</span></div>` +
      `<p class="heat-unit">單位：${meta.unit}・目前最高 <b>${fmt(mode, s.max)}</b></p>` +
      `<p class="heat-hint">${s.samples > 0 ? meta.hint : '尚無取樣：營業中每 2 模擬秒更新一次'}</p>`;
  }
}
