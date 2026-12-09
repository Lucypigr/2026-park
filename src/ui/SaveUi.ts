import type { Quality, Settings } from '../state/Settings';
import { el } from './Hud';

/** 對話框選項 */
export interface DialogOptions {
  readonly title: string;
  /** 內文（HTML，呼叫端負責跳脫） */
  readonly body: string;
  readonly confirm: string;
  /** null＝只有確認按鈕 */
  readonly cancel?: string | null;
  readonly tone?: 'primary' | 'danger';
  /** 自動化測試用識別 */
  readonly id?: string;
}

export const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** 存檔時間（本地時間） */
export const fmtSavedAt = (iso: string) => {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '—';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

const fmtMoney = (n: number) => `${n < 0 ? '−' : ''}$${Math.abs(n).toLocaleString('en-US')}`;

export const STORAGE_NOTE = '存檔只保存在此瀏覽器，不會跨裝置同步；清除瀏覽器資料（網站資料）會刪除存檔，建議定期匯出備份。';

/**
 * 置中對話框（模態）：阻擋場景與 HUD 的輸入；Esc／取消回傳 false。
 * 同一時間只顯示一個，後開的覆蓋在上方。
 */
export class DialogLayer {
  private readonly root: HTMLElement;
  private stack = 0;

  constructor(container: HTMLElement) {
    this.root = container;
  }

  get open(): boolean {
    return this.stack > 0;
  }

  show(o: DialogOptions): Promise<boolean> {
    return new Promise((resolve) => {
      const layer = el('div', 'modal-layer');
      const card = el('section', 'dialog-card panel');
      card.setAttribute('role', 'dialog');
      card.setAttribute('aria-modal', 'true');
      card.setAttribute('aria-label', o.title);
      if (o.id) card.dataset.dialog = o.id;
      card.innerHTML = `<h2 class="dialog-title">${escapeHtml(o.title)}</h2><div class="dialog-body">${o.body}</div>`;
      const actions = el('div', 'dialog-actions');
      const done = (v: boolean) => {
        window.removeEventListener('keydown', onKey, true);
        layer.remove();
        this.stack--;
        resolve(v);
      };
      const onKey = (e: KeyboardEvent) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          done(false);
        }
      };
      if (o.cancel !== null) {
        const c = el('button', 'menu-btn secondary', escapeHtml(o.cancel ?? '取消')) as HTMLButtonElement;
        c.type = 'button';
        c.dataset.action = 'dialog-cancel';
        c.setAttribute('aria-label', o.cancel ?? '取消');
        c.addEventListener('click', () => done(false));
        actions.append(c);
      }
      const ok = el('button', `menu-btn ${o.tone === 'danger' ? 'danger' : 'primary'}`, escapeHtml(o.confirm)) as HTMLButtonElement;
      ok.type = 'button';
      ok.dataset.action = 'dialog-confirm';
      ok.setAttribute('aria-label', o.confirm);
      ok.addEventListener('click', () => done(true));
      actions.append(ok);
      card.append(actions);
      layer.append(card);
      this.root.append(layer);
      this.stack++;
      window.addEventListener('keydown', onKey, true);
      ok.focus();
    });
  }
}

/** 主選單顯示的存檔狀態 */
export interface MenuSaveInfo {
  /** 瀏覽器是否允許本機儲存 */
  readonly available: boolean;
  /** 可繼續的存檔（主存檔有效） */
  readonly main: { day: number; phase: string; money: number; savedAt: string } | null;
  /** 主存檔損毀或不支援時的原因 */
  readonly mainError: string | null;
  /** 可用的備份（主存檔損毀時提供還原） */
  readonly backup: { day: number; phase: string; money: number; savedAt: string } | null;
}

export interface MainMenuActions {
  info(): MenuSaveInfo;
  continueGame(): void;
  newGame(): void;
  importFile(file: File): void;
  restoreBackup(): void;
}

const PHASE_SHORT: Record<string, string> = { preparing: '準備中', settlement: '已結算' };

/** 主選單（寫實微縮模型風的置中卡片，背景為園區場景） */
export class MainMenu {
  readonly root: HTMLElement;
  private readonly card: HTMLElement;
  private readonly home: HTMLElement;
  private readonly settingsView: HTMLElement;
  private readonly continueBtn: HTMLButtonElement;
  private readonly continueMeta: HTMLElement;
  private readonly notice: HTMLElement;
  private readonly fileInput: HTMLInputElement;
  private readonly actions: MainMenuActions;

  constructor(container: HTMLElement, settings: Settings, actions: MainMenuActions, version: string) {
    this.actions = actions;
    this.root = el('div', 'menu-layer');
    this.root.hidden = true;
    this.card = el('section', 'menu-card panel');
    this.card.setAttribute('role', 'dialog');
    this.card.setAttribute('aria-modal', 'true');
    this.card.setAttribute('aria-label', '主選單');

    const head = el(
      'header',
      'menu-head',
      `<div class="menu-mark" aria-hidden="true"><svg viewBox="0 0 48 48"><circle cx="24" cy="19" r="13" fill="none" stroke="currentColor" stroke-width="2.4"/><path d="M24 6v26M11 19h26M14.8 9.8l18.4 18.4M33.2 9.8 14.8 28.2" stroke="currentColor" stroke-width="1.6"/><circle cx="24" cy="19" r="3" fill="currentColor"/><path d="M17 43l7-11 7 11" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linejoin="round"/></svg></div>
       <div><h1 class="menu-title">Tiny Park Tycoon</h1><p class="menu-sub">微縮模型遊樂園經營</p></div>`,
    );

    // —— 首頁：繼續、新遊戲、匯入、設定 ——
    this.home = el('div', 'menu-home');
    const btn = (cls: string, action: string, label: string, aria: string) => {
      const b = el('button', `menu-btn ${cls}`, label) as HTMLButtonElement;
      b.type = 'button';
      b.dataset.action = action;
      b.setAttribute('aria-label', aria);
      return b;
    };
    this.continueBtn = btn('primary menu-continue', 'menu-continue', '<span class="menu-btn-label">繼續遊戲</span>', '繼續遊戲');
    this.continueMeta = el('span', 'menu-btn-meta');
    this.continueBtn.append(this.continueMeta);
    this.continueBtn.addEventListener('click', () => actions.continueGame());
    const newBtn = btn('secondary', 'menu-new', '開始新遊戲', '開始新遊戲');
    newBtn.addEventListener('click', () => actions.newGame());
    const importBtn = btn('secondary', 'menu-import', '匯入存檔', '匯入存檔（JSON 檔案）');
    this.fileInput = el('input', 'menu-file') as HTMLInputElement;
    this.fileInput.type = 'file';
    this.fileInput.accept = 'application/json,.json';
    this.fileInput.hidden = true;
    this.fileInput.setAttribute('aria-label', '選擇存檔檔案');
    importBtn.addEventListener('click', () => this.fileInput.click());
    this.fileInput.addEventListener('change', () => {
      const f = this.fileInput.files?.[0];
      this.fileInput.value = '';
      if (f) actions.importFile(f);
    });
    const settingsBtn = btn('secondary', 'menu-settings', '遊戲設定', '遊戲設定');
    settingsBtn.addEventListener('click', () => this.showSettings(true));
    this.notice = el('div', 'menu-notice');
    this.notice.setAttribute('role', 'status');
    const note = el('p', 'menu-note', STORAGE_NOTE);
    this.home.append(this.continueBtn, newBtn, importBtn, settingsBtn, this.fileInput, this.notice, note);

    // —— 設定 ——
    this.settingsView = el('div', 'menu-settings-view');
    this.settingsView.hidden = true;
    this.settingsView.innerHTML = `<h2 class="menu-h2">遊戲設定</h2>`;
    const row = (label: string, opts: { v: string; label: string }[], get: () => string, set: (v: string) => void, name: string) => {
      const r = el('div', 'menu-setting');
      r.append(el('span', 'menu-setting-label', label));
      const seg = el('div', 'segmented');
      seg.setAttribute('role', 'group');
      seg.setAttribute('aria-label', label);
      const bs = opts.map((o) => {
        const b = el('button', 'seg-btn', o.label) as HTMLButtonElement;
        b.type = 'button';
        b.dataset.setting = `${name}:${o.v}`;
        b.setAttribute('aria-label', `${label}：${o.label}`);
        b.addEventListener('click', () => set(o.v));
        seg.append(b);
        return { b, v: o.v };
      });
      r.append(seg);
      this.settingsView.append(r);
      return () => bs.forEach(({ b, v }) => b.setAttribute('aria-pressed', String(get() === v)));
    };
    const syncQ = row('畫質', [{ v: 'high', label: '高' }, { v: 'low', label: '低' }], () => settings.value.quality, (v) => settings.set('quality', v as Quality), 'quality');
    const syncG = row('建造格線', [{ v: 'on', label: '顯示' }, { v: 'off', label: '隱藏' }], () => (settings.value.showGrid ? 'on' : 'off'), (v) => settings.set('showGrid', v === 'on'), 'grid');
    settings.subscribe(() => {
      syncQ();
      syncG();
    });
    this.settingsView.append(el('p', 'menu-note', '畫質設定另外保存在此瀏覽器，不影響遊戲存檔。'));
    const back = btn('secondary', 'menu-settings-back', '返回', '返回主選單');
    back.addEventListener('click', () => this.showSettings(false));
    this.settingsView.append(back);

    const foot = el('footer', 'menu-foot', `v${escapeHtml(version)}・單機遊戲，無帳號與雲端存檔`);
    this.card.append(head, this.home, this.settingsView, foot);
    this.root.append(this.card);
    container.append(this.root);
  }

  get isOpen(): boolean {
    return !this.root.hidden;
  }

  show(): void {
    this.root.hidden = false;
    this.showSettings(false);
    this.refresh();
  }

  hide(): void {
    this.root.hidden = true;
  }

  private showSettings(on: boolean): void {
    this.home.hidden = on;
    this.settingsView.hidden = !on;
  }

  /** 依存檔狀態更新「繼續遊戲」與提示 */
  refresh(): void {
    const info = this.actions.info();
    const m = info.main;
    this.continueBtn.disabled = !m;
    this.continueMeta.textContent = m ? `Day ${m.day}・${PHASE_SHORT[m.phase] ?? m.phase}・${fmtMoney(m.money)}・${fmtSavedAt(m.savedAt)}` : '沒有可繼續的存檔';
    this.continueBtn.setAttribute('aria-label', m ? `繼續遊戲：Day ${m.day}，${PHASE_SHORT[m.phase] ?? m.phase}，資金 ${fmtMoney(m.money)}，最後存檔 ${fmtSavedAt(m.savedAt)}` : '繼續遊戲（沒有可繼續的存檔）');
    this.notice.innerHTML = '';
    this.notice.className = 'menu-notice';
    if (!info.available) {
      this.notice.classList.add('warn');
      this.notice.textContent = '此瀏覽器限制本機儲存（例如私密瀏覽或停用網站資料），無法存檔；遊戲進度在關閉頁面後會遺失。';
    } else if (info.mainError) {
      this.notice.classList.add('warn');
      this.notice.append(el('p', '', `存檔無法讀取：${escapeHtml(info.mainError)}`));
      if (info.backup) {
        const b = info.backup;
        const rb = el('button', 'menu-btn secondary small', `從備份還原（Day ${b.day}・${fmtMoney(b.money)}・${fmtSavedAt(b.savedAt)}）`) as HTMLButtonElement;
        rb.type = 'button';
        rb.dataset.action = 'menu-restore-backup';
        rb.setAttribute('aria-label', `從備份還原存檔：Day ${b.day}`);
        rb.addEventListener('click', () => this.actions.restoreBackup());
        this.notice.append(rb);
      } else this.notice.append(el('p', '', '沒有可用的備份存檔。'));
    }
    this.notice.hidden = this.notice.childNodes.length === 0;
    if (!this.continueBtn.disabled) this.continueBtn.focus({ preventScroll: true });
  }
}

/** 遊戲中的存檔面板資訊 */
export interface SaveMenuInfo {
  readonly available: boolean;
  /** 本分頁最後一次成功存檔（或讀取的存檔）時間 */
  readonly lastSaved: string | null;
  readonly lastDay: number | null;
  /** 目前可立即存檔（準備中或結算） */
  readonly canSave: boolean;
  /** 營業中或閉園清場（進度不會保存） */
  readonly running: boolean;
  /** 有尚未保存的變更 */
  readonly dirty: boolean;
  readonly conflict: boolean;
  readonly error: string | null;
  readonly canExport: boolean;
}

export interface SaveMenuActions {
  info(): SaveMenuInfo;
  save(): void;
  exportSave(): void;
  toMenu(): void;
  loadLatest(): void;
  overwrite(): void;
}

/** 遊戲中的存檔面板（手動存檔、最後存檔時間、未存檔提示、匯出、返回主選單） */
export class SaveMenu {
  readonly root: HTMLElement;
  private readonly status: HTMLElement;
  private readonly saveBtn: HTMLButtonElement;
  private readonly exportBtn: HTMLButtonElement;
  private readonly conflictBox: HTMLElement;
  private readonly actions: SaveMenuActions;
  private key = '';
  onToggle: (open: boolean) => void = () => {};

  constructor(container: HTMLElement, actions: SaveMenuActions) {
    this.actions = actions;
    this.root = el('section', 'save-card panel');
    this.root.setAttribute('role', 'dialog');
    this.root.setAttribute('aria-label', '存檔與選單');
    this.root.hidden = true;
    const head = el('div', 'save-head', '<h2 class="save-title">存檔</h2>');
    const close = el('button', 'help-close save-close', '✕') as HTMLButtonElement;
    close.type = 'button';
    close.setAttribute('aria-label', '關閉存檔面板');
    close.addEventListener('click', () => this.close());
    head.append(close);
    this.status = el('div', 'save-status');
    this.status.setAttribute('role', 'status');
    this.conflictBox = el('div', 'save-conflict');
    this.conflictBox.hidden = true;
    this.conflictBox.innerHTML = '<p>另一個分頁或視窗已更新此遊戲的存檔。為避免覆蓋較新的進度，此分頁已停止自動存檔。</p>';
    const cb = el('div', 'save-actions');
    const mk = (cls: string, action: string, label: string, aria: string, fn: () => void) => {
      const b = el('button', `menu-btn ${cls}`, label) as HTMLButtonElement;
      b.type = 'button';
      b.dataset.action = action;
      b.setAttribute('aria-label', aria);
      b.addEventListener('click', fn);
      return b;
    };
    cb.append(
      mk('primary small', 'save-load-latest', '載入最新存檔', '載入其他分頁的最新存檔', () => actions.loadLatest()),
      mk('danger small', 'save-overwrite', '以此分頁覆寫', '以此分頁的進度覆寫存檔', () => actions.overwrite()),
    );
    this.conflictBox.append(cb);
    const row = el('div', 'save-actions');
    this.saveBtn = mk('primary', 'save-now', '立即存檔', '立即存檔', () => actions.save());
    this.exportBtn = mk('secondary', 'save-export', '匯出存檔', '匯出存檔（下載 JSON 檔案）', () => actions.exportSave());
    const menuBtn = mk('secondary', 'save-to-menu', '返回主選單', '返回主選單', () => actions.toMenu());
    row.append(this.saveBtn, this.exportBtn, menuBtn);
    const note = el('p', 'menu-note', STORAGE_NOTE);
    this.root.append(head, this.status, this.conflictBox, row, note);
    container.append(this.root);
  }

  get isOpen(): boolean {
    return !this.root.hidden;
  }

  toggle(): void {
    if (this.isOpen) this.close();
    else this.show();
  }

  show(): void {
    this.root.hidden = false;
    this.key = '';
    this.refresh();
    this.onToggle(true);
  }

  close(): void {
    if (this.root.hidden) return;
    this.root.hidden = true;
    this.onToggle(false);
  }

  /** 內容不變時不更新 DOM */
  refresh(): void {
    if (this.root.hidden) return;
    const i = this.actions.info();
    const key = JSON.stringify(i);
    if (key === this.key) return;
    this.key = key;
    const last = i.lastSaved ? `最後存檔：${fmtSavedAt(i.lastSaved)}${i.lastDay !== null ? `（Day ${i.lastDay}）` : ''}` : '尚未存檔';
    let hint: string;
    let tone = 'ok';
    if (!i.available) {
      hint = '此瀏覽器限制本機儲存，無法存檔。';
      tone = 'warn';
    } else if (i.conflict) {
      hint = '存檔衝突：已停止自動存檔。';
      tone = 'warn';
    } else if (i.error) {
      hint = `上次存檔失敗：${escapeHtml(i.error)}`;
      tone = 'warn';
    } else if (i.running) {
      hint = '營業中的進度不會保存：結算完成後自動存檔。若現在關閉或重新整理頁面，將回到今日開園前的存檔。';
      tone = 'info';
    } else if (i.dirty) {
      hint = '有尚未保存的變更（即將自動存檔）。';
      tone = 'info';
    } else hint = '進度已保存。準備中與結算時的建造、價格變更會自動存檔。';
    this.status.innerHTML = `<p class="save-last">${last}</p><p class="save-hint ${tone}">${hint}</p>`;
    this.root.dataset.state = i.conflict ? 'conflict' : i.running || i.dirty ? 'unsaved' : i.error ? 'error' : 'saved';
    this.conflictBox.hidden = !i.conflict;
    this.saveBtn.disabled = !i.canSave || !i.available;
    this.saveBtn.title = i.canSave ? '' : '只能在準備中或結算時存檔';
    this.saveBtn.setAttribute('aria-label', i.canSave ? '立即存檔' : '立即存檔（營業中無法存檔）');
    this.exportBtn.disabled = !i.canExport;
  }
}
