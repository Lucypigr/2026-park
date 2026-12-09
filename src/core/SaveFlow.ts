import { capturePark, type SaveTarget } from '../save/parkSave';
import { MAX_SAVE_BYTES, newPark, summarize, type ParkSave, type SaveFile } from '../save/saveFormat';
import { browserStorage, SaveStore, type WriteResult } from '../save/SaveStore';
import type { Settings } from '../state/Settings';
import { DialogLayer, escapeHtml, fmtSavedAt, MainMenu, SaveMenu, type MenuSaveInfo, type SaveMenuInfo } from '../ui/SaveUi';
import { GAME_VERSION } from '../version';
import type { GridMap } from '../map/GridMap';
import type { EntranceArea } from '../map/parkLayout';

/** SaveFlow 需要的遊戲介面 */
export interface SaveHost extends SaveTarget {
  readonly park: { readonly map: GridMap; readonly entrance: EntranceArea };
  readonly settings: Settings;
  /** 以已驗證的資料取代遊戲狀態並重設介面 */
  loadPark(park: ParkSave): void;
  announce(text: string, tone: 'ok' | 'info' | 'error'): void;
  /** 存檔狀態顯示（工具列） */
  setSaveIndicator(state: 'saved' | 'unsaved' | 'error' | 'conflict' | 'off'): void;
}

export type SaveReason = 'new-game' | 'before-open' | 'settlement' | 'next-day' | 'auto' | 'manual' | 'leave';

const PHASE_TEXT: Record<string, string> = { preparing: '準備中', settlement: '已結算' };
const fmtMoney = (n: number) => `${n < 0 ? '−' : ''}$${Math.abs(n).toLocaleString('en-US')}`;

/**
 * 存檔流程：主選單、遊戲中的存檔面板、自動存檔檢查點與多分頁衝突處理。
 *  - 只在安全時點（準備中、結算）存檔；營業中的進度不保存，重新整理回到最後的檢查點。
 *  - 自動存檔：新遊戲、開園前（必須成功或由玩家確認）、結算後、進入下一日、準備中／結算時的建造與價格變更（延遲合併）。
 */
export class SaveFlow {
  readonly store: SaveStore;
  readonly menu: MainMenu;
  readonly panel: SaveMenu;
  readonly dialogs: DialogLayer;
  private readonly host: SaveHost;
  /** 遊戲進行中（主選單已關閉） */
  private active = false;
  private loading = false;
  private dirty = false;
  private conflict = false;
  private error: string | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private lastSaved: { at: string; day: number } | null = null;
  readonly debounceMs: number;
  /** 效能紀錄（測試與報告用） */
  readonly perf = { lastBytes: 0, lastWriteMs: 0, lastLoadMs: 0, writes: 0, loads: 0 };
  private readonly cleanup: (() => void)[] = [];

  constructor(host: SaveHost, container: HTMLElement, panelParent: HTMLElement, debounceMs = 800) {
    this.host = host;
    this.debounceMs = debounceMs;
    this.store = new SaveStore(browserStorage(), host.park);
    this.dialogs = new DialogLayer(container);
    this.menu = new MainMenu(
      container,
      host.settings,
      {
        info: () => this.menuInfo(),
        continueGame: () => void this.continueGame(),
        newGame: () => void this.newGame(),
        importFile: (f) => void this.importFile(f),
        restoreBackup: () => void this.restoreBackup(),
      },
      GAME_VERSION,
    );
    this.panel = new SaveMenu(panelParent, {
      info: () => this.panelInfo(),
      save: () => this.manualSave(),
      exportSave: () => this.exportSave(),
      toMenu: () => void this.toMenu(),
      loadLatest: () => void this.loadLatest(),
      overwrite: () => void this.overwrite(),
    });
    // 其他分頁更新存檔：storage 事件；背景分頁可能延後收到事件，回到前景（focus／visibilitychange）時再檢查一次。
    // 寫入前也一定會比對（SaveStore.write），不會覆寫較新的存檔。
    const recheck = () => {
      if (!this.active || this.conflict) {
        if (this.menu.isOpen) this.menu.refresh();
        return;
      }
      if (this.store.conflict()) {
        this.conflict = true;
        this.cancelTimer();
        this.host.announce('另一個分頁已更新存檔：此分頁已停止自動存檔', 'error');
        this.update();
      }
    };
    this.cleanup.push(this.store.watch(recheck));
    const onVisible = () => {
      if (!document.hidden) recheck();
    };
    window.addEventListener('focus', recheck);
    document.addEventListener('visibilitychange', onVisible);
    this.cleanup.push(() => {
      window.removeEventListener('focus', recheck);
      document.removeEventListener('visibilitychange', onVisible);
    });
    // 關閉或離開頁面：準備中／結算時尚未寫入的變更立即保存
    const flush = () => {
      if (this.active && this.dirty && this.host.ops.safeToSave && !this.conflict) this.checkpoint('leave');
    };
    window.addEventListener('pagehide', flush);
    this.cleanup.push(() => window.removeEventListener('pagehide', flush));
  }

  // —— 狀態 ——

  get menuOpen(): boolean {
    return this.menu.isOpen;
  }

  /** 主選單、對話框或存檔面板阻擋鍵盤操作 */
  get modalOpen(): boolean {
    return this.menu.isOpen || this.dialogs.open;
  }

  get inGame(): boolean {
    return this.active;
  }

  /** 是否有尚未保存的進度（返回主選單時需確認） */
  get unsaved(): boolean {
    if (!this.active) return false;
    const p = this.host.ops.phase;
    return this.dirty || p === 'open' || p === 'closing' || this.error !== null || this.conflict || !this.store.available;
  }

  status() {
    return {
      active: this.active,
      available: this.store.available,
      dirty: this.dirty,
      conflict: this.conflict,
      error: this.error,
      unsaved: this.unsaved,
      lastSaved: this.lastSaved,
      knownSaveId: this.store.knownSaveId,
      pending: this.timer !== null,
      menuOpen: this.menu.isOpen,
      perf: { ...this.perf },
    };
  }

  private menuInfo(): MenuSaveInfo {
    const main = this.store.read('main');
    const backup = this.store.read('backup');
    const sum = (f: SaveFile) => {
      const s = summarize(f);
      return { day: s.day, phase: s.phase, money: s.money, savedAt: s.savedAt };
    };
    return {
      available: this.store.available,
      main: main.status === 'ok' ? sum(main.file) : null,
      mainError: main.status === 'error' && this.store.available ? main.message : null,
      backup: main.status !== 'ok' && backup.status === 'ok' ? sum(backup.file) : null,
    };
  }

  private panelInfo(): SaveMenuInfo {
    const p = this.host.ops.phase;
    return {
      available: this.store.available,
      lastSaved: this.lastSaved?.at ?? null,
      lastDay: this.lastSaved?.day ?? null,
      canSave: this.host.ops.safeToSave,
      running: p === 'open' || p === 'closing',
      dirty: this.dirty,
      conflict: this.conflict,
      error: this.error,
      canExport: this.store.exportText() !== null,
    };
  }

  /** 更新工具列與面板 */
  update(): void {
    const p = this.host.ops.phase;
    const state = !this.active
      ? 'off'
      : this.conflict
        ? 'conflict'
        : this.error || !this.store.available
          ? 'error'
          : this.dirty || p === 'open' || p === 'closing'
            ? 'unsaved'
            : 'saved';
    this.host.setSaveIndicator(state);
    this.panel.refresh();
  }

  // —— 存檔 ——

  /** 立即存檔（只在安全時點）；回傳結果並更新狀態 */
  checkpoint(reason: SaveReason, force = false): WriteResult | null {
    this.cancelTimer();
    if (!this.active || !this.host.ops.safeToSave) return null;
    if (this.conflict && !force) {
      this.update();
      return { ok: false, reason: 'conflict', message: '另一個分頁已更新存檔，此分頁已停止自動存檔' };
    }
    let park: ParkSave;
    try {
      park = capturePark(this.host);
    } catch (e) {
      this.error = (e as Error).message;
      this.update();
      return { ok: false, reason: 'invalid', message: this.error };
    }
    const r = this.store.write(park, { force });
    if (r.ok) {
      this.dirty = false;
      this.error = null;
      this.conflict = false;
      this.lastSaved = { at: r.file.savedAt, day: r.file.park.ops.day };
      this.perf.lastBytes = r.bytes;
      this.perf.lastWriteMs = r.ms;
      this.perf.writes++;
    } else if (r.reason === 'conflict') {
      this.conflict = true;
    } else {
      this.error = r.message;
      if (reason !== 'auto' && reason !== 'leave') this.host.announce(`存檔失敗：${r.message}`, 'error');
    }
    this.update();
    return r;
  }

  /** 建造、移動、拆除、價格或營運設定變更：安全時點延遲合併後自動存檔；營業中標記為未保存 */
  changed(): void {
    if (!this.active || this.loading) return;
    this.dirty = true;
    if (this.host.ops.safeToSave && !this.conflict && this.store.available) {
      this.cancelTimer();
      this.timer = setTimeout(() => {
        this.timer = null;
        this.checkpoint('auto');
      }, this.debounceMs);
    }
    this.update();
  }

  private cancelTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** 開園前的檢查點：成功才開園；失敗時明確告知，由玩家決定是否仍要開園（今日進度無法保存） */
  async beforeOpen(): Promise<boolean> {
    if (!this.active) return true;
    const r = this.checkpoint('before-open');
    if (r?.ok) return true;
    const why = r ? r.message : '目前無法存檔';
    return this.dialogs.show({
      id: 'open-without-save',
      title: '開園前存檔失敗',
      body: `<p>${escapeHtml(why)}</p><p>仍要開始營業嗎？若之後關閉或重新整理頁面，<b>將無法回到今日開園前的狀態</b>${this.conflict ? '，並可能遺失此分頁的進度' : ''}。</p>`,
      confirm: '仍要開始營業',
      cancel: '取消',
      tone: 'danger',
    });
  }

  manualSave(): void {
    const r = this.checkpoint('manual', false);
    if (!r) this.host.announce('營業中無法存檔：結算完成後會自動存檔', 'info');
    else if (r.ok) this.host.announce(`已存檔（Day ${r.file.park.ops.day}）`, 'ok');
    else if (r.reason === 'conflict') this.host.announce('存檔衝突：另一個分頁已更新存檔', 'error');
  }

  // —— 讀檔、新遊戲 ——

  private enter(park: ParkSave, saved: SaveFile | null): void {
    this.cancelTimer();
    const t0 = performance.now();
    this.loading = true;
    try {
      this.host.loadPark(park);
    } finally {
      this.loading = false;
    }
    this.perf.lastLoadMs = performance.now() - t0;
    this.perf.loads++;
    this.active = true;
    this.dirty = false;
    this.error = null;
    this.conflict = false;
    this.lastSaved = saved ? { at: saved.savedAt, day: saved.park.ops.day } : null;
    this.menu.hide();
    this.panel.close();
    this.update();
  }

  /** 讀取主存檔並繼續 */
  async continueGame(): Promise<boolean> {
    const main = this.store.read('main');
    if (main.status !== 'ok') {
      this.menu.refresh();
      await this.dialogs.show({ title: '無法繼續遊戲', body: `<p>${escapeHtml(main.status === 'error' ? main.message : '沒有存檔')}</p>`, confirm: '確定', cancel: null });
      return false;
    }
    const t0 = performance.now();
    this.store.adopt(main.file.saveId);
    this.enter(main.file.park, main.file);
    this.perf.lastLoadMs = performance.now() - t0;
    const s = summarize(main.file);
    this.host.announce(`已載入存檔：Day ${s.day}（${PHASE_TEXT[s.phase]}）・${fmtMoney(s.money)}`, 'ok');
    return true;
  }

  /** 新遊戲（已有存檔時先確認；取消則保留存檔） */
  async newGame(): Promise<boolean> {
    const main = this.store.read('main');
    const backup = this.store.read('backup');
    const existing = main.status === 'ok' ? main.file : backup.status === 'ok' ? backup.file : null;
    if (this.store.available && (existing || main.status === 'error')) {
      const desc = existing ? `目前的存檔（Day ${existing.park.ops.day}・${fmtMoney(existing.park.money)}・${fmtSavedAt(existing.savedAt)}）` : '目前的存檔';
      const ok = await this.dialogs.show({
        id: 'confirm-new-game',
        title: '開始新遊戲？',
        body: `<p>新遊戲會從 $50,000 與空地開始，並<b>取代${escapeHtml(desc)}</b>。</p><p>原存檔會保留為備份，直到下一次存檔為止。建議先匯出存檔。</p>`,
        confirm: '開始新遊戲',
        cancel: '取消',
        tone: 'danger',
      });
      if (!ok) return false;
    }
    // 玩家已確認取代目前的存檔
    this.store.adopt(main.status === 'ok' ? main.file.saveId : null);
    const seed = crypto.getRandomValues(new Uint32Array(1))[0]! || 1;
    this.enter(newPark(this.host.park, seed), null);
    this.dirty = true;
    const r = this.checkpoint('new-game');
    this.host.announce(r?.ok ? 'Day 1 準備中：建造道路與設施，設定價格後開始營業（已自動存檔）' : 'Day 1 準備中（無法存檔）', r?.ok ? 'ok' : 'info');
    return true;
  }

  /** 主存檔損毀：玩家確認後以備份取代 */
  async restoreBackup(): Promise<boolean> {
    const b = this.store.read('backup');
    if (b.status !== 'ok') return false;
    const ok = await this.dialogs.show({
      id: 'confirm-restore-backup',
      title: '從備份還原？',
      body: `<p>將以備份存檔（Day ${b.file.park.ops.day}・${fmtMoney(b.file.park.money)}・${fmtSavedAt(b.file.savedAt)}）取代無法讀取的主存檔。</p>`,
      confirm: '還原並繼續',
      cancel: '取消',
    });
    if (!ok) return false;
    const r = this.store.restoreBackup();
    if (!r.ok) {
      await this.dialogs.show({ title: '還原失敗', body: `<p>${escapeHtml(r.message)}</p>`, confirm: '確定', cancel: null });
      this.menu.refresh();
      return false;
    }
    this.enter(r.file.park, r.file);
    this.host.announce(`已從備份還原：Day ${r.file.park.ops.day}`, 'ok');
    return true;
  }

  /** 匯入 JSON：檢查大小與格式 → 驗證 → 預覽 → 確認後取代（原存檔成為備份）。失敗不影響目前遊戲與存檔。 */
  async importFile(file: File): Promise<boolean> {
    const fail = async (msg: string) => {
      await this.dialogs.show({ id: 'import-error', title: '無法匯入存檔', body: `<p>${escapeHtml(msg)}</p><p>目前的遊戲與存檔沒有任何變更。</p>`, confirm: '確定', cancel: null });
      return false;
    };
    if (file.size > MAX_SAVE_BYTES) return fail(`檔案過大（${Math.ceil(file.size / 1024)} KB，上限 ${MAX_SAVE_BYTES / 1024} KB）`);
    let text: string;
    try {
      text = await file.text();
    } catch {
      return fail('無法讀取檔案');
    }
    const parsed = this.store.parse(text);
    if (parsed.status !== 'ok') return fail(parsed.status === 'error' ? parsed.message : '檔案是空的');
    const s = summarize(parsed.file);
    const ok = await this.dialogs.show({
      id: 'confirm-import',
      title: '匯入此存檔？',
      body:
        `<dl class="dialog-dl"><dt>營業日</dt><dd>Day ${s.day}（${PHASE_TEXT[s.phase]}）</dd><dt>資金</dt><dd>${fmtMoney(s.money)}</dd>` +
        `<dt>設施／道路</dt><dd>${s.facilities} 座／${s.roads} 格</dd><dt>存檔時間</dt><dd>${fmtSavedAt(s.savedAt)}</dd>` +
        `<dt>版本</dt><dd>遊戲 v${escapeHtml(s.gameVersion)}・存檔格式 ${s.version}</dd></dl>` +
        `<p>匯入後將取代目前的存檔並載入此遊戲；目前的存檔會保留為備份。${this.unsaved ? '<b>目前未保存的進度將會遺失。</b>' : ''}</p>`,
      confirm: '匯入並載入',
      cancel: '取消',
    });
    if (!ok) return false;
    const r = this.store.importFile(parsed.file);
    if (!r.ok) return fail(r.message);
    this.enter(r.file.park, r.file);
    this.host.announce(`已匯入存檔：Day ${s.day}・${fmtMoney(s.money)}`, 'ok');
    return true;
  }

  /** 匯出最新的有效存檔（下載 JSON） */
  exportSave(): boolean {
    const ex = this.store.exportText();
    if (!ex) {
      this.host.announce('沒有可匯出的存檔', 'error');
      return false;
    }
    const d = new Date(ex.file.savedAt);
    const p = (n: number) => String(n).padStart(2, '0');
    const name = `tiny-park-tycoon-day${ex.file.park.ops.day}-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}.json`;
    const url = URL.createObjectURL(new Blob([ex.text], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.hidden = true;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    this.host.announce(`已匯出存檔（Day ${ex.file.park.ops.day}）${this.unsaved ? '：匯出的是最後一次存檔，不含尚未保存的進度' : ''}`, 'ok');
    return true;
  }

  /** 返回主選單：有未保存的進度時確認 */
  async toMenu(): Promise<boolean> {
    if (this.active && this.dirty && this.host.ops.safeToSave && !this.conflict) this.checkpoint('leave');
    if (this.unsaved) {
      const running = this.host.ops.phase === 'open' || this.host.ops.phase === 'closing';
      const ok = await this.dialogs.show({
        id: 'confirm-to-menu',
        title: '返回主選單？',
        body: `<p>${running ? '營業中的進度不會保存。' : '目前有尚未保存的進度。'}返回主選單後，「繼續遊戲」會從最後一次存檔${this.lastSaved ? `（${fmtSavedAt(this.lastSaved.at)}，Day ${this.lastSaved.day}）` : ''}開始。</p>`,
        confirm: '放棄進度並返回',
        cancel: '繼續遊戲',
        tone: 'danger',
      });
      if (!ok) return false;
    }
    this.cancelTimer();
    this.active = false;
    this.dirty = false;
    this.panel.close();
    this.menu.show();
    this.update();
    return true;
  }

  /** 顯示主選單（啟動時） */
  showMenu(): void {
    this.menu.show();
    this.update();
  }

  /** 衝突：載入其他分頁的最新存檔 */
  async loadLatest(): Promise<boolean> {
    const main = this.store.read('main');
    if (main.status !== 'ok') return false;
    if (this.host.ops.phase === 'open' || this.host.ops.phase === 'closing' || this.dirty) {
      const ok = await this.dialogs.show({ title: '載入最新存檔？', body: '<p>此分頁尚未保存的進度將會遺失。</p>', confirm: '載入最新存檔', cancel: '取消', tone: 'danger' });
      if (!ok) return false;
    }
    this.store.adopt(main.file.saveId);
    this.enter(main.file.park, main.file);
    this.host.announce(`已載入最新存檔：Day ${main.file.park.ops.day}`, 'ok');
    return true;
  }

  /** 衝突：玩家確認以此分頁覆寫 */
  async overwrite(): Promise<boolean> {
    if (!this.host.ops.safeToSave) {
      await this.dialogs.show({ title: '目前無法存檔', body: '<p>營業中無法存檔，請在結算後再覆寫。</p>', confirm: '確定', cancel: null });
      return false;
    }
    const ok = await this.dialogs.show({
      id: 'confirm-overwrite',
      title: '以此分頁覆寫存檔？',
      body: '<p>另一個分頁保存的較新進度將被取代（會保留為備份，直到下一次存檔）。</p>',
      confirm: '覆寫存檔',
      cancel: '取消',
      tone: 'danger',
    });
    if (!ok) return false;
    const r = this.checkpoint('manual', true);
    if (r?.ok) this.host.announce('已以此分頁的進度覆寫存檔', 'ok');
    return !!r?.ok;
  }

  dispose(): void {
    this.cancelTimer();
    for (const c of this.cleanup) c();
  }
}
