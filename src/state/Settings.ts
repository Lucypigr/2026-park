export type Quality = 'low' | 'high';

export interface SettingsData {
  quality: Quality;
  showGrid: boolean;
  showPerf: boolean;
  /** M10：搭乘視角減少晃動（預設依系統「減少動態效果」） */
  reduceMotion: boolean;
}

type Listener = (s: Readonly<SettingsData>, changed: keyof SettingsData | null) => void;

const STORAGE_KEY = 'tpt.settings.v1';

function defaultQuality(): Quality {
  // 觸控為主的裝置預設低畫質，桌面預設高畫質。
  const coarse = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
  return coarse ? 'low' : 'high';
}

/** 使用者介面設定（非遊戲存檔），僅保存畫質偏好。 */
export class Settings {
  private data: SettingsData;
  private readonly listeners = new Set<Listener>();

  constructor() {
    const prefersReduce = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.data = { quality: defaultQuality(), showGrid: true, showPerf: false, reduceMotion: prefersReduce };
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const saved = JSON.parse(raw) as Partial<SettingsData>;
        if (saved.quality === 'low' || saved.quality === 'high') this.data.quality = saved.quality;
        if (typeof saved.reduceMotion === 'boolean') this.data.reduceMotion = saved.reduceMotion;
      }
    } catch {
      /* 私密瀏覽等情況下 localStorage 不可用，使用預設值 */
    }
  }

  get value(): Readonly<SettingsData> {
    return this.data;
  }

  set<K extends keyof SettingsData>(key: K, v: SettingsData[K]): void {
    if (this.data[key] === v) return;
    this.data = { ...this.data, [key]: v };
    if (key === 'quality' || key === 'reduceMotion') {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify({ quality: this.data.quality, reduceMotion: this.data.reduceMotion }));
      } catch {
        /* ignore */
      }
    }
    for (const l of this.listeners) l(this.data, key);
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    fn(this.data, null);
    return () => this.listeners.delete(fn);
  }
}
