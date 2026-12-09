import { GAME_VERSION } from '../version';
import { MAX_SAVE_BYTES, parseSave, SAVE_FORMAT, SAVE_VERSION, SaveError, type ParkSave, type SaveEnv, type SaveFile } from './saveFormat';

/** 專案專屬的 localStorage key（GitHub Pages 同網域的其他專案共用 localStorage，避免衝突） */
export const SAVE_KEYS = {
  main: 'tiny-park-tycoon/2026-park:save:main',
  backup: 'tiny-park-tycoon/2026-park:save:backup',
} as const;

export type SlotName = keyof typeof SAVE_KEYS;

export type SlotRead =
  | { readonly status: 'empty' }
  | { readonly status: 'ok'; readonly file: SaveFile; readonly raw: string }
  | { readonly status: 'error'; readonly code: SaveError['code']; readonly message: string };

export type WriteFailure = 'unavailable' | 'conflict' | 'quota' | 'verify' | 'invalid';

export type WriteResult =
  | { readonly ok: true; readonly file: SaveFile; readonly bytes: number; readonly ms: number }
  | { readonly ok: false; readonly reason: WriteFailure; readonly message: string };

/** 最小的 Storage 介面（測試以記憶體實作注入） */
export type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** 取得 localStorage；隱私模式或瀏覽器限制時回傳 null */
export function browserStorage(): StorageLike | null {
  try {
    const s = window.localStorage;
    const probe = 'tiny-park-tycoon/2026-park:probe';
    s.setItem(probe, '1');
    s.removeItem(probe);
    return s;
  } catch {
    return null;
  }
}

const isQuota = (e: unknown) => e instanceof DOMException && (e.name === 'QuotaExceededError' || e.name === 'NS_ERROR_DOM_QUOTA_REACHED' || e.code === 22 || e.code === 1014);

const randomId = () => {
  const a = new Uint32Array(2);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) crypto.getRandomValues(a);
  else for (let i = 0; i < 2; i++) a[i] = Math.floor(Math.random() * 0xffffffff);
  return `${a[0]!.toString(36)}${a[1]!.toString(36)}`;
};

/**
 * 本機存檔：最新有效存檔（main）＋上一份有效備份（backup）。
 *  - 寫入前先在記憶體完整驗證新存檔；將目前有效的 main 複製到 backup 後才寫入 main，寫入後讀回比對。
 *    任何一步失敗都不會破壞既有的有效存檔。
 *  - 多分頁：記錄本分頁最後讀取／寫入的 saveId；main 已被其他分頁更新時拒絕自動覆寫（conflict）。
 */
export class SaveStore {
  private readonly storage: StorageLike | null;
  private readonly env: SaveEnv;
  /** 本分頁所知的最新存檔（讀檔或寫入後）；null＝本分頁尚未接觸任何存檔 */
  private known: string | null = null;
  private readonly now: () => Date;

  constructor(storage: StorageLike | null, env: SaveEnv, now: () => Date = () => new Date()) {
    this.storage = storage;
    this.env = env;
    this.now = now;
  }

  get available(): boolean {
    return this.storage !== null;
  }

  get knownSaveId(): string | null {
    return this.known;
  }

  /** 讀取並驗證一個存檔位置 */
  read(slot: SlotName): SlotRead {
    if (!this.storage) return { status: 'error', code: 'corrupt', message: '瀏覽器限制本機儲存空間，無法讀取存檔' };
    let raw: string | null;
    try {
      raw = this.storage.getItem(SAVE_KEYS[slot]);
    } catch {
      return { status: 'error', code: 'corrupt', message: '瀏覽器限制本機儲存空間，無法讀取存檔' };
    }
    if (raw === null) return { status: 'empty' };
    return this.parse(raw);
  }

  /** 解析文字（匯入或讀取）；不寫入 */
  parse(raw: string): SlotRead {
    if (raw.length > MAX_SAVE_BYTES) return { status: 'error', code: 'invalid', message: `存檔過大（上限 ${Math.round(MAX_SAVE_BYTES / 1024)} KB）` };
    try {
      return { status: 'ok', file: parseSave(raw, this.env), raw };
    } catch (e) {
      if (e instanceof SaveError) return { status: 'error', code: e.code, message: e.message };
      return { status: 'error', code: 'invalid', message: `存檔內容不正確：${(e as Error).message}` };
    }
  }

  /** 本分頁讀檔或確認覆寫後呼叫：之後的存檔以此為基準偵測其他分頁的更新 */
  adopt(saveId: string | null): void {
    this.known = saveId;
  }

  /** main 是否已被其他分頁更新（本分頁所知的存檔不再是最新） */
  conflict(): SaveFile | null {
    const main = this.read('main');
    if (main.status !== 'ok') return null;
    return main.file.saveId !== this.known ? main.file : null;
  }

  /**
   * 寫入新存檔。force＝玩家明確確認以本分頁覆寫（多分頁衝突時）。
   */
  write(park: ParkSave, opts: { force?: boolean } = {}): WriteResult {
    const t0 = performance.now();
    if (!this.storage) return { ok: false, reason: 'unavailable', message: '瀏覽器限制本機儲存空間（例如私密瀏覽），無法存檔' };
    const main = this.read('main');
    const backup = this.read('backup');
    if (!opts.force && main.status === 'ok' && main.file.saveId !== this.known) {
      return { ok: false, reason: 'conflict', message: '另一個分頁已更新存檔，為避免覆蓋較新的進度，此分頁已停止自動存檔' };
    }
    const rev = Math.max(main.status === 'ok' ? main.file.revision : 0, backup.status === 'ok' ? backup.file.revision : 0) + 1;
    const file: SaveFile = { format: SAVE_FORMAT, version: SAVE_VERSION, gameVersion: GAME_VERSION, savedAt: this.now().toISOString(), revision: rev, saveId: randomId(), park };
    const text = JSON.stringify(file);
    // 寫入前驗證（防止程式錯誤寫出無法讀取的存檔）
    const check = this.parse(text);
    if (check.status !== 'ok') return { ok: false, reason: 'invalid', message: `存檔資料驗證失敗：${check.status === 'error' ? check.message : ''}` };
    try {
      // 目前的有效存檔成為備份（main 損毀時保留原有備份）
      if (main.status === 'ok' && (backup.status !== 'ok' || backup.raw !== main.raw)) this.storage.setItem(SAVE_KEYS.backup, main.raw);
      this.storage.setItem(SAVE_KEYS.main, text);
    } catch (e) {
      return { ok: false, reason: isQuota(e) ? 'quota' : 'unavailable', message: isQuota(e) ? '瀏覽器儲存空間不足，存檔失敗（原有存檔未受影響）' : '瀏覽器限制本機儲存空間，存檔失敗（原有存檔未受影響）' };
    }
    let back: string | null = null;
    try {
      back = this.storage.getItem(SAVE_KEYS.main);
    } catch {
      /* 讀回失敗視為驗證失敗 */
    }
    if (back !== text) {
      // 讀回不一致：還原上一份有效存檔
      try {
        if (main.status === 'ok') this.storage.setItem(SAVE_KEYS.main, main.raw);
      } catch {
        /* ignore */
      }
      return { ok: false, reason: 'verify', message: '存檔寫入後驗證失敗（原有存檔未受影響）' };
    }
    this.known = file.saveId;
    return { ok: true, file, bytes: text.length, ms: performance.now() - t0 };
  }

  /** 以備份取代損毀的 main（玩家確認後） */
  restoreBackup(): WriteResult {
    if (!this.storage) return { ok: false, reason: 'unavailable', message: '瀏覽器限制本機儲存空間' };
    const b = this.read('backup');
    if (b.status !== 'ok') return { ok: false, reason: 'invalid', message: '沒有可用的備份存檔' };
    try {
      this.storage.setItem(SAVE_KEYS.main, b.raw);
    } catch (e) {
      return { ok: false, reason: isQuota(e) ? 'quota' : 'unavailable', message: '無法寫入存檔' };
    }
    this.known = b.file.saveId;
    return { ok: true, file: b.file, bytes: b.raw.length, ms: 0 };
  }

  /**
   * 匯入：已驗證的檔案寫入為新的 main（目前有效的 main 成為備份）。
   * 匯入的資料重新編號修訂與識別，並更新存檔時間。
   */
  importFile(file: SaveFile): WriteResult {
    return this.write(file.park, { force: true });
  }

  /** 匯出最新的有效存檔（main 無效時使用備份） */
  exportText(): { text: string; file: SaveFile } | null {
    const main = this.read('main');
    if (main.status === 'ok') return { text: JSON.stringify(main.file, null, 1), file: main.file };
    const b = this.read('backup');
    return b.status === 'ok' ? { text: JSON.stringify(b.file, null, 1), file: b.file } : null;
  }

  /** 其他分頁變更存檔時通知（storage 事件） */
  watch(fn: () => void): () => void {
    if (typeof window === 'undefined') return () => {};
    const on = (e: StorageEvent) => {
      if (e.key === SAVE_KEYS.main || e.key === null) fn();
    };
    window.addEventListener('storage', on);
    return () => window.removeEventListener('storage', on);
  }
}
