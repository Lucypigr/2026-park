import type { GridMap } from '../map/GridMap';
import type { Guest } from '../guests/Guest';
import type { NeedKey } from '../guests/needsConfig';
import type { Ride } from '../rides/RideSystem';
import { accessTiles, rotatedSize } from '../build/footprint';

/**
 * M11：熱力圖統計（不依賴 Three.js，只讀模擬資料，不改變遊客行為、時間或財務）。
 *
 * 由 ParkOps 在營業中每 `HEAT_RULES.sampleInterval` 模擬秒取樣一次（固定模擬時間、無亂數），
 * 與影格率、倍速無關；每日開園時歸零。視圖只在 `revision` 改變時更新貼圖，不逐影格重建。
 */
export type HeatLayer = 'density' | 'traffic' | 'queue' | 'clean' | 'needs';

export interface HeatLayerInfo {
  readonly key: HeatLayer;
  readonly name: string;
  /** 一句話說明數值的意義 */
  readonly desc: string;
  /** 圖例兩端的文字 */
  readonly low: string;
  readonly high: string;
  /** 數值格式（圖例上的最大值） */
  readonly unit: (v: number) => string;
}

const n1 = (v: number) => (Math.round(v * 10) / 10).toString();

export const HEAT_LAYERS: readonly HeatLayerInfo[] = [
  { key: 'density', name: '遊客密度', desc: '今日營業中平均每格的遊客人數（每模擬秒取樣）', low: '少', high: '擁擠', unit: (v) => `${n1(v)} 人／格` },
  { key: 'traffic', name: '道路通行量', desc: '今日走過每格道路的遊客累計（人次・秒，每模擬秒取樣）', low: '少', high: '多', unit: (v) => `${Math.round(v)} 人次・秒` },
  { key: 'queue', name: '排隊擁擠度', desc: '今日各設施隊伍人數 ÷ 排隊容量的平均（專用排隊道顯示在排隊道上，簡易排隊顯示在設施上）', low: '空', high: '滿', unit: (v) => `${Math.round(v * 100)}%` },
  { key: 'clean', name: '清潔程度', desc: '目前每格道路上的垃圾數量（越紅越髒）', low: '乾淨', high: '髒亂', unit: (v) => `${Math.round(v)} 件` },
  { key: 'needs', name: '未滿足需求', desc: '今日有飢餓、口渴、如廁或休息需求的遊客所在位置（每模擬秒取樣，平均人數）', low: '少', high: '集中', unit: (v) => `${n1(v)} 人` },
];

export const HEAT_RULES = {
  /** 取樣間隔（模擬秒） */
  sampleInterval: 1,
  /** 需求低於此值視為「有需求」（體力另計） */
  needBelow: 40,
  energyBelow: 55,
} as const;

const NEED_ORDER: readonly NeedKey[] = ['hunger', 'hydration', 'bladder', 'energy'];

/** 取樣時讀取的資料來源 */
export interface HeatSource {
  readonly guests: Iterable<Guest>;
  readonly rides: Iterable<Ride>;
  queueCapacity(r: Ride): number;
  readonly litter: Iterable<{ readonly x: number; readonly z: number }>;
}

export class Heatmap {
  readonly map: GridMap;
  private readonly density: Float32Array;
  private readonly traffic: Float32Array;
  private readonly queue: Float32Array;
  private readonly needs: Float32Array;
  private readonly clean: Float32Array;
  /** 輸出用（依圖層換算後的值） */
  private readonly out: Float32Array;
  private samples = 0;
  private timer = 0;
  private rev = 0;

  constructor(map: GridMap) {
    this.map = map;
    const n = map.width * map.depth;
    this.density = new Float32Array(n);
    this.traffic = new Float32Array(n);
    this.queue = new Float32Array(n);
    this.needs = new Float32Array(n);
    this.clean = new Float32Array(n);
    this.out = new Float32Array(n);
  }

  /** 取樣次數（今日營業中的模擬秒數） */
  get sampleCount(): number {
    return this.samples;
  }

  /** 資料每次取樣或歸零時遞增 */
  get revision(): number {
    return this.rev;
  }

  /** 每日開園：歸零 */
  reset(): void {
    this.density.fill(0);
    this.traffic.fill(0);
    this.queue.fill(0);
    this.needs.fill(0);
    this.clean.fill(0);
    this.samples = 0;
    this.timer = 0;
    this.rev++;
  }

  /** 營業中的固定步長推進；累積到取樣間隔時取樣一次 */
  step(dt: number, src: HeatSource): void {
    this.timer += dt;
    if (this.timer < HEAT_RULES.sampleInterval - 1e-9) return;
    this.timer -= HEAT_RULES.sampleInterval;
    this.sample(src);
  }

  /** 取樣一次（只讀資料） */
  sample(src: HeatSource): void {
    const { map } = this;
    for (const g of src.guests) {
      const x = Math.floor(g.x);
      const z = Math.floor(g.z);
      if (!map.inBounds(x, z)) continue;
      const i = map.index(x, z);
      this.density[i] += 1;
      if (g.state === 'walking' || g.state === 'leaving' || g.state === 'entering') this.traffic[i] += 1;
      let need = false;
      for (const k of NEED_ORDER) if (g.needs[k] < (k === 'energy' ? HEAT_RULES.energyBelow : HEAT_RULES.needBelow)) need = true;
      if (need) this.needs[i] += 1;
    }
    for (const r of src.rides) {
      const cap = src.queueCapacity(r);
      const fill = cap > 0 ? Math.min(1, r.queue.length / cap) : 0;
      if (fill <= 0) continue;
      for (const i of this.queueCells(r)) this.queue[i] += fill;
    }
    this.clean.fill(0);
    for (const l of src.litter) if (map.inBounds(l.x, l.z)) this.clean[map.index(l.x, l.z)] += 1;
    this.samples++;
    this.rev++;
  }

  /** 排隊擁擠度顯示的格：專用排隊道為排隊道地格，簡易排隊為設施入口外側與占地 */
  private queueCells(r: Ride): number[] {
    const { map } = this;
    const out: number[] = [];
    if (r.queueLine.length) {
      for (const c of r.queueLine) if (map.inBounds(c.x, c.z)) out.push(map.index(c.x, c.z));
      return out;
    }
    const p = r.placement;
    const s = rotatedSize(p.def, p.rot);
    for (let dz = 0; dz < s.d; dz++) for (let dx = 0; dx < s.w; dx++) if (map.inBounds(p.x + dx, p.z + dz)) out.push(map.index(p.x + dx, p.z + dz));
    for (const a of accessTiles(p.def, p.x, p.z, p.rot)) if (a.kind === 'entrance' && map.inBounds(a.tile.x, a.tile.z)) out.push(map.index(a.tile.x, a.tile.z));
    return out;
  }

  /**
   * 圖層數值（共用陣列，呼叫端不得保留）與最大值。
   * density／needs／queue 為取樣平均；traffic 為累計；clean 為目前值。
   */
  values(layer: HeatLayer): { data: Float32Array; max: number } {
    const src = layer === 'density' ? this.density : layer === 'traffic' ? this.traffic : layer === 'queue' ? this.queue : layer === 'needs' ? this.needs : this.clean;
    const avg = layer === 'density' || layer === 'needs' || layer === 'queue';
    const k = avg && this.samples > 0 ? 1 / this.samples : 1;
    let max = 0;
    for (let i = 0; i < src.length; i++) {
      const v = src[i]! * k;
      this.out[i] = v;
      if (v > max) max = v;
    }
    return { data: this.out, max };
  }

  /** 單格數值（測試與點選查詢） */
  valueAt(layer: HeatLayer, x: number, z: number): number {
    if (!this.map.inBounds(x, z)) return 0;
    return this.values(layer).data[this.map.index(x, z)]!;
  }
}
