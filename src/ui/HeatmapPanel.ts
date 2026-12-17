import { HEAT_LAYERS, type HeatLayer } from '../analysis/heatmap';
import { HEAT_STOPS } from '../world/HeatmapView';
import { el } from './Hud';

/** 熱力圖面板資料來源（由 Game 實作） */
export interface HeatmapPanelSource {
  layer(): HeatLayer;
  setLayer(layer: HeatLayer): void;
  /** 圖例：目前色階上限（以圖層單位）、今日取樣秒數 */
  legend(): { scale: number; samples: number };
  close(): void;
}

/**
 * M11 熱力圖面板（非對話框，地圖仍可操作）：圖層選擇、色階圖例與數值說明。
 * 定期刷新只更新文字，不重建按鈕。
 */
export class HeatmapPanel {
  readonly root: HTMLElement;
  private readonly src: HeatmapPanelSource;
  private readonly select: HTMLSelectElement;
  private readonly desc: HTMLElement;
  private readonly max: HTMLElement;
  private readonly note: HTMLElement;
  private key = '';

  constructor(parent: HTMLElement, src: HeatmapPanelSource) {
    this.src = src;
    this.root = el('section', 'heat-card panel');
    this.root.setAttribute('role', 'region');
    this.root.setAttribute('aria-label', '熱力圖');
    this.root.hidden = true;
    const head = el('div', 'heat-head');
    head.append(el('h2', '', '熱力圖'));
    this.select = el('select', 'heat-select') as HTMLSelectElement;
    this.select.setAttribute('aria-label', '熱力圖圖層');
    for (const l of HEAT_LAYERS) {
      const o = document.createElement('option');
      o.value = l.key;
      o.textContent = l.name;
      this.select.append(o);
    }
    this.select.addEventListener('change', () => this.src.setLayer(this.select.value as HeatLayer));
    const close = el('button', 'land-close heat-close', '✕') as HTMLButtonElement;
    close.type = 'button';
    close.setAttribute('aria-label', '關閉熱力圖');
    close.title = '關閉熱力圖';
    close.addEventListener('click', () => this.src.close());
    head.append(this.select, close);
    const legend = el('div', 'heat-legend');
    const bar = el('div', 'heat-bar');
    bar.style.background = `linear-gradient(90deg, ${HEAT_STOPS.map((c, i) => `rgb(${c.join(',')}) ${Math.round((i / (HEAT_STOPS.length - 1)) * 100)}%`).join(', ')})`;
    bar.setAttribute('aria-hidden', 'true');
    const ends = el('div', 'heat-ends');
    this.max = el('span', 'heat-max');
    ends.append(el('span', 'heat-min', '0'), this.max);
    legend.append(bar, ends);
    this.desc = el('p', 'heat-desc');
    this.note = el('p', 'heat-note');
    this.root.append(head, legend, this.desc, this.note);
    parent.append(this.root);
  }

  show(): void {
    this.root.hidden = false;
    this.key = '';
    this.refresh();
  }

  hide(): void {
    this.root.hidden = true;
  }

  get open(): boolean {
    return !this.root.hidden;
  }

  refresh(): void {
    if (this.root.hidden) return;
    const layer = this.src.layer();
    const info = HEAT_LAYERS.find((l) => l.key === layer)!;
    const { scale, samples } = this.src.legend();
    const key = `${layer}|${info.unit(scale)}|${samples > 0}`;
    if (key === this.key) return;
    this.key = key;
    if (this.select.value !== layer) this.select.value = layer;
    this.max.textContent = `${info.unit(scale)}（${info.high}）`;
    this.desc.textContent = info.desc;
    this.note.textContent =
      layer === 'clean'
        ? '目前狀態；透明＝沒有垃圾。只顯示資料，不影響遊客、時間或財務'
        : samples > 0
          ? `今日營業中統計（固定模擬時間取樣）；透明＝0、${info.low}。只顯示資料，不影響遊客、時間或財務`
          : '今日尚未營業：開始營業後每模擬秒取樣（每日開園時歸零）';
  }
}
