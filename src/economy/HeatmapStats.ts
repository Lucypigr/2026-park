/**
 * M11 熱區統計（純資料，不依賴 Three.js）。
 *
 * 每 SAMPLE_INTERVAL 模擬秒取樣一次（由主迴圈依模擬時間呼叫，暫停時不取樣；與渲染影格無關），
 * 只讀取遊戲資料，不改變遊客行為、時間或資金，也不使用亂數；開關熱區只切換顯示，統計持續累積。
 *
 * 模式：
 *  - density：遊客密度（取樣時每格遊客數）
 *  - traffic：道路通行量（今日在道路上行走的遊客取樣累計，人次）
 *  - queue：排隊擁擠度（各設施隊伍人數 ÷ 排隊容量，畫在排隊道路或設施入口）
 *  - clean：清潔度（每格地面垃圾件數；越多越髒）
 *  - needs：未滿足需求（取樣時有迫切需求或明顯不適的遊客數）
 */
export const HEATMAP_MODES = ['density', 'traffic', 'queue', 'clean', 'needs'] as const;
export type HeatmapMode = (typeof HEATMAP_MODES)[number];

export const HEATMAP_META: Record<HeatmapMode, { label: string; unit: string; hint: string }> = {
  density: { label: '遊客密度', unit: '人／格', hint: '目前每格的遊客人數' },
  traffic: { label: '道路通行', unit: '人次（今日）', hint: '今日在道路上經過每格的遊客取樣累計' },
  queue: { label: '排隊擁擠', unit: '% 容量', hint: '隊伍人數 ÷ 排隊容量（專用排隊道路或設施入口）' },
  clean: { label: '清潔度', unit: '件垃圾／格', hint: '每格地面垃圾件數，越深越髒' },
  needs: { label: '未滿足需求', unit: '人／格', hint: '有迫切需求或明顯不適的遊客位置' },
};

/** 取樣間隔（模擬秒） */
export const SAMPLE_INTERVAL = 2;

export interface HeatGuest {
  readonly x: number;
  readonly z: number;
  /** 在道路上行走（計入通行量） */
  readonly walking: boolean;
  /** 有迫切需求或明顯不適 */
  readonly unmet: boolean;
}

export interface HeatQueue {
  /** 隊伍占用的地格與擁擠度（0–1） */
  readonly tiles: readonly { x: number; z: number }[];
  readonly ratio: number;
}

export interface HeatInput {
  readonly guests: Iterable<HeatGuest>;
  readonly queues: Iterable<HeatQueue>;
  /** 地格索引 → 垃圾件數 */
  readonly litter: Iterable<[number, number]>;
}

export interface HeatGrid {
  readonly x0: number;
  readonly z0: number;
  readonly width: number;
  readonly depth: number;
}

export class HeatmapStats {
  readonly grid: HeatGrid;
  private readonly layers: Record<HeatmapMode, Float32Array>;
  private readonly maxes: Record<HeatmapMode, number> = { density: 0, traffic: 0, queue: 1, clean: 0, needs: 0 };
  private lastSlot = -1;
  /** 每次取樣遞增（視圖據此更新貼圖，不逐影格重建） */
  revision = 0;
  samples = 0;

  constructor(grid: HeatGrid) {
    this.grid = grid;
    const n = grid.width * grid.depth;
    this.layers = { density: new Float32Array(n), traffic: new Float32Array(n), queue: new Float32Array(n), clean: new Float32Array(n), needs: new Float32Array(n) };
  }

  private idx(x: number, z: number): number {
    const gx = Math.floor(x) - this.grid.x0;
    const gz = Math.floor(z) - this.grid.z0;
    if (gx < 0 || gz < 0 || gx >= this.grid.width || gz >= this.grid.depth) return -1;
    return gz * this.grid.width + gx;
  }

  /** 依模擬時間取樣：同一個取樣區間只取樣一次（回傳是否取樣） */
  tick(simTime: number, input: () => HeatInput): boolean {
    const slot = Math.floor(simTime / SAMPLE_INTERVAL);
    if (slot === this.lastSlot) return false;
    this.lastSlot = slot;
    this.sample(input());
    return true;
  }

  /** 取樣一次（只讀輸入資料） */
  sample(input: HeatInput): void {
    const { density, traffic, queue, clean, needs } = this.layers;
    density.fill(0);
    queue.fill(0);
    clean.fill(0);
    needs.fill(0);
    for (const g of input.guests) {
      const i = this.idx(g.x, g.z);
      if (i < 0) continue;
      density[i]!++;
      if (g.walking) traffic[i]!++;
      if (g.unmet) needs[i]!++;
    }
    for (const q of input.queues) {
      for (const t of q.tiles) {
        const i = this.idx(t.x, t.z);
        if (i >= 0) queue[i] = Math.max(queue[i]!, Math.min(1, Math.max(0, q.ratio)));
      }
    }
    for (const [i, n] of input.litter) if (i >= 0 && i < clean.length) clean[i] = n;
    for (const m of ['density', 'traffic', 'clean', 'needs'] as const) {
      let mx = 0;
      for (const v of this.layers[m]) if (v > mx) mx = v;
      this.maxes[m] = mx;
    }
    this.samples++;
    this.revision++;
  }

  /** 新的營業日：通行量歸零（其他模式為即時取樣） */
  resetDay(): void {
    this.layers.traffic.fill(0);
    this.maxes.traffic = 0;
    this.revision++;
  }

  /** 讀檔／新遊戲：全部清除 */
  clear(): void {
    for (const m of HEATMAP_MODES) this.layers[m].fill(0);
    this.maxes.density = this.maxes.traffic = this.maxes.clean = this.maxes.needs = 0;
    this.lastSlot = -1;
    this.revision++;
  }

  layer(mode: HeatmapMode): Float32Array {
    return this.layers[mode];
  }

  /** 圖例上限：排隊為 1（100%），其他為目前最大值（至少 1） */
  scaleMax(mode: HeatmapMode): number {
    return mode === 'queue' ? 1 : Math.max(1, this.maxes[mode]);
  }

  /** 目前最大值（圖例顯示） */
  max(mode: HeatmapMode): number {
    return this.maxes[mode];
  }

  /** 地格的值（測試／點選） */
  valueAt(mode: HeatmapMode, x: number, z: number): number {
    const i = this.idx(x, z);
    return i < 0 ? 0 : this.layers[mode][i]!;
  }
}
