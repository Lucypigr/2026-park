import { el } from './Hud';

export interface PriceStepperOptions {
  /** 顯示名稱（例如「門票」「票價」） */
  readonly label: string;
  /** 無障礙名稱（例如「入園門票」） */
  readonly aria: string;
  readonly min: number;
  readonly max: number;
  /** 套用新價格，回傳實際套用的值（已限制範圍） */
  onChange(value: number): number | null;
}

/** 價格調整：－／輸入框／＋（整數，限制範圍）。輸入中不會被外部刷新覆蓋。 */
export class PriceStepper {
  readonly root: HTMLElement;
  private readonly input: HTMLInputElement;
  private readonly opts: PriceStepperOptions;
  private value = 0;

  constructor(opts: PriceStepperOptions) {
    this.opts = opts;
    this.root = el('div', 'price-stepper');
    this.root.setAttribute('role', 'group');
    this.root.setAttribute('aria-label', `${opts.aria}設定`);
    const label = el('span', 'ps-label', opts.label);
    const minus = el('button', 'ps-btn', '−') as HTMLButtonElement;
    const plus = el('button', 'ps-btn', '+') as HTMLButtonElement;
    minus.type = plus.type = 'button';
    minus.dataset.step = '-1';
    plus.dataset.step = '1';
    minus.setAttribute('aria-label', `${opts.aria}降低 $1`);
    plus.setAttribute('aria-label', `${opts.aria}提高 $1`);
    const box = el('label', 'ps-box');
    box.append(el('span', 'ps-cur', '$'));
    this.input = el('input', 'ps-input') as HTMLInputElement;
    this.input.type = 'number';
    this.input.inputMode = 'numeric';
    this.input.min = String(opts.min);
    this.input.max = String(opts.max);
    this.input.step = '1';
    this.input.setAttribute('aria-label', `${opts.aria}（$${opts.min}–${opts.max}）`);
    box.append(this.input);
    this.root.append(label, minus, box, plus);
    minus.addEventListener('click', () => this.apply(this.value - 1));
    plus.addEventListener('click', () => this.apply(this.value + 1));
    this.input.addEventListener('change', () => this.apply(Number(this.input.value)));
    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.input.blur();
      }
      e.stopPropagation();
    });
    this.input.addEventListener('blur', () => this.show());
  }

  /** 外部刷新顯示的價格（輸入中不覆蓋） */
  set(value: number): void {
    this.value = value;
    if (document.activeElement !== this.input) this.show();
  }

  private show(): void {
    this.input.value = String(this.value);
  }

  private apply(v: number): void {
    const applied = this.opts.onChange(Number.isFinite(v) ? v : this.value);
    if (applied !== null) this.value = applied;
    this.show();
  }
}
