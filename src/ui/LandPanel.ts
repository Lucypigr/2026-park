import type { LandChunkInfo, LandSummary } from '../economy/ParkOps';
import { el } from './Hud';

/** 土地管理面板資料來源（由 Game 實作；條件檢查與扣款都在 ParkOps） */
export interface LandPanelSource {
  summary(): LandSummary | null;
  info(id: number): LandChunkInfo | null;
  /** 目前選取的地塊（null＝未選取） */
  selected(): number | null;
  select(id: number | null): void;
  /** 購買（expectPurchased：確認時看到的已購買塊數，防止重複扣款） */
  buy(id: number, expectPurchased: number): void;
  /** 離開土地管理模式 */
  close(): void;
}

const money = (n: number) => `${n < 0 ? '−' : ''}$${Math.abs(n).toLocaleString('en-US')}`;
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const STATUS_TEXT: Record<LandChunkInfo['status'], string> = { owned: '已擁有', buyable: '可購買', locked: '未開放' };

/**
 * M08-C 土地管理面板（非對話框，地圖仍可操作）：擁有／最大面積、已購買塊數、下一塊價格與等級門檻、
 * 選取地塊的資訊與購買確認（顯示位置、面積、費用、需要等級與購買後資金）。
 * 內容以 key 判斷是否重建；按鈕以事件委派處理，定期刷新不會吃掉點擊。
 */
export class LandPanel {
  readonly root: HTMLElement;
  private readonly src: LandPanelSource;
  private readonly body: HTMLElement;
  private key = '';
  /** 待確認的購買：地塊與確認時看到的已購買塊數 */
  private pending: { id: number; purchased: number } | null = null;

  constructor(parent: HTMLElement, src: LandPanelSource) {
    this.src = src;
    this.root = el('section', 'land-card panel');
    this.root.setAttribute('role', 'region');
    this.root.setAttribute('aria-label', '土地管理');
    this.root.hidden = true;
    const head = el('div', 'land-head');
    head.append(el('h2', '', '土地管理'));
    const close = el('button', 'land-close', '✕') as HTMLButtonElement;
    close.type = 'button';
    close.dataset.act = 'close';
    close.setAttribute('aria-label', '關閉土地管理');
    close.title = '離開土地管理（Esc）';
    head.append(close);
    this.body = el('div', 'land-body');
    this.root.append(head, this.body);
    parent.append(this.root);
    this.root.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest('button');
      if (!b || b.disabled) return;
      const act = b.dataset.act;
      if (act === 'close') this.src.close();
      else if (act === 'buy') {
        const id = this.src.selected();
        const s = this.src.summary();
        if (id !== null && s) this.pending = { id, purchased: s.purchased };
        this.render(true);
      } else if (act === 'confirm') {
        const p = this.pending;
        // 先清除待確認狀態再扣款：重複點擊只會執行一次
        this.pending = null;
        if (p) this.src.buy(p.id, p.purchased);
        this.render(true);
      } else if (act === 'cancel') {
        this.pending = null;
        this.render(true);
      } else if (act === 'deselect') {
        this.pending = null;
        this.src.select(null);
      }
    });
  }

  get isOpen(): boolean {
    return !this.root.hidden;
  }

  get confirming(): boolean {
    return this.pending !== null;
  }

  show(): void {
    this.root.hidden = false;
    this.pending = null;
    this.render(true);
  }

  hide(): void {
    this.root.hidden = true;
    this.pending = null;
  }

  /** 選取的地塊改變時取消待確認的購買 */
  selectionChanged(): void {
    if (this.pending && this.pending.id !== this.src.selected()) this.pending = null;
    this.render();
  }

  render(force = false): void {
    if (this.root.hidden) return;
    const s = this.src.summary();
    const id = this.src.selected();
    const info = id !== null ? this.src.info(id) : null;
    const key = JSON.stringify([s, info, this.pending]);
    if (!force && key === this.key) return;
    this.key = key;
    if (!s) {
      this.body.innerHTML = '<p class="land-hint">土地系統未啟用</p>';
      return;
    }
    const lvWarn = (lv: number | null) => (s.level < (lv ?? 0) ? '<span class="land-warn">（未達）</span>' : '');
    const next =
      s.nextPrice === null
        ? s.zones.length
          ? '原有 64×64 範圍已買完'
          : '<b>已達最大地圖範圍</b>'
        : `<b>${money(s.nextPrice)}</b> · 需要 Lv.${s.nextLevel}${lvWarn(s.nextLevel)}`;
    const zones = s.zones
      .map((z) => `<div><dt>${esc(z.name)}</dt><dd><b>${money(z.price)}</b>／塊 · Lv.${z.minLevel}${lvWarn(z.minLevel)} · ${z.owned}/${z.total} 塊</dd></div>`)
      .join('');
    const side = Math.round(Math.sqrt(s.maxArea));
    let html = `
      <dl class="land-stats">
        <div><dt>已擁有面積</dt><dd><b>${s.ownedArea.toLocaleString('en-US')}</b> / ${s.maxArea.toLocaleString('en-US')} 格（最大 ${side}×${side}）</dd></div>
        <div><dt>已購買地塊</dt><dd><b>${s.purchased}</b> / ${s.purchasable} 塊・剩餘 ${s.remaining} 塊</dd></div>
        <div><dt>${s.zones.length ? '原有範圍下一塊' : '下一塊'}</dt><dd>${next}</dd></div>
        ${zones}
        <div><dt>園區等級</dt><dd>Lv.${s.level}</dd></div>
        <div><dt>累計土地支出</dt><dd>${money(s.spent)}</dd></div>
      </dl>
      <ul class="land-legend" aria-label="圖例">
        <li><i class="lg-owned"></i>已擁有</li><li><i class="lg-buyable"></i>可購買</li><li><i class="lg-blocked"></i>條件不足</li><li><i class="lg-locked"></i>未開放</li>
      </ul>`;
    if (!s.phaseOk) html += '<p class="land-hint land-warn">營業中只能查看；準備中或結算時才能購買土地</p>';
    if (!info) {
      html += '<p class="land-hint">點選地圖上的地塊，查看價格與購買條件（只能購買與園區相鄰、共用一條邊的地塊）</p>';
    } else {
      const head = `<div class="land-sel-head"><span class="land-tag land-${info.status === 'buyable' && info.reason ? 'blocked' : info.status}">${STATUS_TEXT[info.status]}</span><b>地塊 ${esc(info.label)}</b><span class="land-dir">${esc(info.direction)}</span></div>`;
      const rows = [
        ['位置', `x ${info.x0}～${info.x1}、z ${info.z0}～${info.z1}`],
        ['面積', `${info.area} 格（16×16）`],
      ];
      if (info.zone) rows.push(['區域', esc(info.zone)]);
      if (info.status !== 'owned') {
        rows.push(['費用', info.price ? money(info.price) : '—']);
        rows.push(['解鎖條件', info.minLevel ? `園區 Lv.${info.minLevel}（目前 Lv.${info.level}）・與園區共用一條邊` : '—']);
        rows.push(['購買後資金', info.price ? `${money(info.money)} → <b class="${info.moneyAfter < 0 ? 'land-warn' : ''}">${money(info.moneyAfter)}</b>` : '—']);
      }
      html += `<div class="land-sel">${head}<dl class="land-rows">${rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>`;
      if (info.status === 'owned') html += '<p class="land-hint">此地塊已是園區土地，可以建造設施、道路與景觀。</p>';
      else if (info.reason) html += `<p class="land-reason" role="status">✗ ${esc(info.reason)}</p>`;
      if (this.pending && this.pending.id === info.id && !info.reason) {
        html += `<div class="land-confirm" role="alertdialog" aria-label="確認購買土地">
            <p>確定以 <b>${money(info.price)}</b> 購買地塊 <b>${esc(info.label)}</b>（${esc(info.direction)}，${info.area} 格）？<br>購買後資金 ${money(info.moneyAfter)}。土地購買後永久擁有，不能出售。</p>
            <div class="land-actions">
              <button type="button" class="land-btn primary" data-act="confirm" aria-label="確認購買地塊 ${esc(info.label)}">確認購買 ${money(info.price)}</button>
              <button type="button" class="land-btn" data-act="cancel" aria-label="取消購買">取消</button>
            </div>
          </div>`;
      } else {
        html += '<div class="land-actions">';
        if (info.status !== 'owned')
          html += `<button type="button" class="land-btn primary" data-act="buy" ${info.reason ? 'disabled' : ''} aria-label="購買地塊 ${esc(info.label)}">購買此地塊${info.price ? ` ${money(info.price)}` : ''}</button>`;
        html += '<button type="button" class="land-btn" data-act="deselect" aria-label="取消選取地塊">取消選取</button></div>';
      }
      html += '</div>';
    }
    this.body.innerHTML = html;
  }
}

/**
 * 土地管理模式的地塊標籤（HTML，覆蓋在場景上方、不接收任何指標事件）：地塊代號與價格／等級／狀態。
 * 只在土地管理模式中每影格更新位置。
 */
export class LandLabels {
  readonly root: HTMLElement;
  private readonly items: HTMLElement[] = [];
  private key = '';

  constructor(parent: HTMLElement, count: number) {
    this.root = el('div', 'land-labels');
    this.root.setAttribute('aria-hidden', 'true');
    this.root.hidden = true;
    for (let i = 0; i < count; i++) {
      const it = el('div', 'land-label');
      this.items.push(it);
      this.root.append(it);
    }
    parent.append(this.root);
  }

  set visible(on: boolean) {
    this.root.hidden = !on;
  }

  /** 標籤內容（只在內容改變時重寫） */
  setContent(list: readonly { status: string; title: string; detail: string; selected: boolean }[]): void {
    const key = JSON.stringify(list);
    if (key === this.key) return;
    this.key = key;
    list.forEach((c, i) => {
      const it = this.items[i];
      if (!it) return;
      it.className = `land-label ll-${c.status}${c.selected ? ' ll-selected' : ''}`;
      it.innerHTML = `<b>${esc(c.title)}</b>${c.detail ? `<span>${esc(c.detail)}</span>` : ''}`;
    });
  }

  /** 螢幕位置（null＝畫面外隱藏） */
  setPositions(pos: readonly ({ x: number; y: number } | null)[]): void {
    pos.forEach((p, i) => {
      const it = this.items[i];
      if (!it) return;
      if (!p) {
        it.style.display = 'none';
        return;
      }
      it.style.display = '';
      it.style.transform = `translate(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px) translate(-50%, -50%)`;
    });
  }
}
