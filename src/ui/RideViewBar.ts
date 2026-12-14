import type { RideViewMode } from '../rides/coaster/rideViewPose';
import { el } from './Hud';

/** 搭乘視角操作列的資料來源（由 Game 實作） */
export interface RideViewBarSource {
  setMode(mode: RideViewMode): void;
  setReduceMotion(on: boolean): void;
  exit(): void;
}

/**
 * M10 搭乘視角操作列：設施名稱、列車狀態／速度／高度、第一人稱／第三人稱切換、減少晃動與離開。
 * 只是鏡頭控制，不會建立遊客或交易。
 */
export class RideViewBar {
  readonly root: HTMLElement;
  private readonly title: HTMLElement;
  private readonly info: HTMLElement;
  private readonly modeBtns: Record<RideViewMode, HTMLButtonElement>;
  private readonly reduceBtn: HTMLButtonElement;
  private infoText = '';

  constructor(parent: HTMLElement, src: RideViewBarSource) {
    this.root = el('section', 'ride-view-bar panel');
    this.root.setAttribute('role', 'region');
    this.root.setAttribute('aria-label', '搭乘視角');
    this.root.hidden = true;
    const text = el('div', 'rv-text');
    this.title = el('h2', 'rv-title');
    this.info = el('p', 'rv-info');
    this.info.setAttribute('aria-live', 'off');
    text.append(this.title, this.info);
    const ctl = el('div', 'rv-ctl');
    const seg = el('div', 'segmented rv-mode');
    seg.setAttribute('role', 'group');
    seg.setAttribute('aria-label', '視角');
    const mk = (cls: string, label: string, aria: string, fn: () => void) => {
      const b = el('button', cls, label) as HTMLButtonElement;
      b.type = 'button';
      b.setAttribute('aria-label', aria);
      b.addEventListener('click', fn);
      return b;
    };
    this.modeBtns = {
      first: mk('seg-btn', '第一人稱', '第一人稱搭乘視角', () => src.setMode('first')),
      third: mk('seg-btn', '第三人稱', '第三人稱追蹤視角', () => src.setMode('third')),
    };
    this.modeBtns.first.dataset.mode = 'first';
    this.modeBtns.third.dataset.mode = 'third';
    seg.append(this.modeBtns.first, this.modeBtns.third);
    this.reduceBtn = mk('rv-btn rv-reduce', '減少晃動', '減少晃動（降低傾斜與視野）', () => src.setReduceMotion(this.reduceBtn.getAttribute('aria-pressed') !== 'true'));
    const exit = mk('rv-btn rv-exit', '離開', '離開搭乘視角', () => src.exit());
    ctl.append(seg, this.reduceBtn, exit);
    this.root.append(text, ctl);
    parent.append(this.root);
  }

  show(name: string): void {
    this.title.textContent = `搭乘視角・${name}`;
    this.root.hidden = false;
  }

  hide(): void {
    this.root.hidden = true;
    this.infoText = '';
    this.info.textContent = '';
  }

  setState(mode: RideViewMode, reduce: boolean): void {
    for (const m of ['first', 'third'] as RideViewMode[]) this.modeBtns[m].setAttribute('aria-pressed', String(m === mode));
    this.reduceBtn.setAttribute('aria-pressed', String(reduce));
  }

  setInfo(text: string): void {
    if (text === this.infoText) return;
    this.infoText = text;
    this.info.textContent = text;
  }
}
