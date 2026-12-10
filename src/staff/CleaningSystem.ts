import { accessTiles } from '../build/footprint';
import type { ParkBuildings, Placement } from '../build/ParkBuildings';
import { CLEANING_RULES, type CleaningRules } from './staffConfig';

/** 道路垃圾（每一單位為獨立資料；同一格的多個垃圾由視圖合併顯示） */
export interface Litter {
  readonly id: number;
  /** 所在道路格索引與座標 */
  readonly tile: number;
  readonly x: number;
  readonly z: number;
}

/** 垃圾桶（填充量隨存檔保存） */
export interface Bin {
  readonly id: number;
  readonly placement: Placement;
  fill: number;
  /** 投放／清空的道路格（入口外側相鄰格）索引；不在地圖內為 -1 */
  roadTile: number;
  /** 入口道路是否與園區入口連通 */
  connected: boolean;
}

/** CleaningSystem 需要的道路資料（由 GuestManager 提供，與遊客尋路共用） */
export interface CleaningHost {
  readonly width: number;
  readonly depth: number;
  isWalkableIndex(i: number): boolean;
  /** 設施入口道路是否與園區入口連通 */
  isConnected(p: Placement): boolean;
  /** 可行走的道路格數（園區清潔度的規模基準） */
  walkableCount(): number;
}

/** 清潔度計算用的廁所資料 */
export interface RestroomClean {
  readonly clean: number;
}

/**
 * 垃圾、垃圾桶與園區清潔度（不依賴 Three.js；資料只在模擬步或建造變更時改變）。
 *  - 道路垃圾只能存在於可行走的道路格；道路拆除後該格的垃圾一併移除（不留下無效引用）。
 *  - 垃圾桶只接受到容量上限；投放必須經由入口外側的道路格（不得隔著建築或斷路）。
 *  - `revision` 在任何變更後遞增，供視圖判斷是否需要重建。
 */
export class CleaningSystem {
  readonly rules: CleaningRules;
  private readonly host: CleaningHost;
  private readonly litterMap = new Map<number, Litter>();
  private readonly byTile = new Map<number, number[]>();
  private readonly bins = new Map<number, Bin>();
  /** 道路格 → 由此投放的垃圾桶 */
  private readonly binByRoad = new Map<number, Bin[]>();
  private nextId = 1;
  private rev = 0;

  constructor(host: CleaningHost, rules: CleaningRules = CLEANING_RULES) {
    this.host = host;
    this.rules = rules;
  }

  /** 垃圾桶容量 */
  get capacity(): number {
    return this.rules.binCapacity;
  }

  get revision(): number {
    return this.rev;
  }

  get litterCount(): number {
    return this.litterMap.size;
  }

  get litter(): IterableIterator<Litter> {
    return this.litterMap.values();
  }

  get allBins(): IterableIterator<Bin> {
    return this.bins.values();
  }

  get nextLitterId(): number {
    return this.nextId;
  }

  getLitter(id: number): Litter | undefined {
    return this.litterMap.get(id);
  }

  bin(id: number): Bin | undefined {
    return this.bins.get(id);
  }

  isFull(b: Bin): boolean {
    return b.fill >= this.rules.binCapacity;
  }

  get fullBins(): number {
    let n = 0;
    for (const b of this.bins.values()) if (this.isFull(b)) n++;
    return n;
  }

  // —— 資料同步 ——

  /** 讀檔／新遊戲：清除所有垃圾與垃圾桶紀錄 */
  clear(nextLitterId = 1): void {
    this.litterMap.clear();
    this.byTile.clear();
    this.bins.clear();
    this.binByRoad.clear();
    this.nextId = nextLitterId;
    this.rev++;
  }

  /** 讀檔：還原道路垃圾（呼叫前已驗證位於可行走道路上、編號唯一） */
  restoreLitter(list: readonly { id: number; x: number; z: number }[], nextId: number): void {
    this.litterMap.clear();
    this.byTile.clear();
    for (const l of list) this.add({ id: l.id, x: l.x, z: l.z, tile: l.z * this.host.width + l.x });
    this.nextId = nextId;
    this.rev++;
  }

  /** 建造資料或道路變更：新增／移除垃圾桶紀錄、更新投放道路與連通；移除已不在道路上的垃圾 */
  sync(buildings: ParkBuildings): number {
    const seen = new Set<number>();
    for (const p of buildings.all) {
      if (p.def.role !== 'trash-bin') continue;
      seen.add(p.id);
      let b = this.bins.get(p.id);
      if (!b) {
        b = { id: p.id, placement: p, fill: 0, roadTile: -1, connected: false };
        this.bins.set(p.id, b);
      }
      const a = accessTiles(p.def, p.x, p.z, p.rot).find((t) => t.kind === 'entrance');
      const inMap = !!a && a.tile.x >= 0 && a.tile.z >= 0 && a.tile.x < this.host.width && a.tile.z < this.host.depth;
      b.roadTile = inMap ? a!.tile.z * this.host.width + a!.tile.x : -1;
      b.connected = this.host.isConnected(p);
    }
    for (const id of [...this.bins.keys()]) if (!seen.has(id)) this.bins.delete(id);
    this.binByRoad.clear();
    for (const b of this.bins.values()) {
      if (b.roadTile < 0) continue;
      const list = this.binByRoad.get(b.roadTile) ?? [];
      list.push(b);
      this.binByRoad.set(b.roadTile, list);
    }
    // 道路拆除：該格垃圾一併清除
    let removed = 0;
    for (const [tile, ids] of [...this.byTile]) {
      if (this.host.isWalkableIndex(tile)) continue;
      for (const id of ids) this.litterMap.delete(id);
      removed += ids.length;
      this.byTile.delete(tile);
    }
    this.rev++;
    return removed;
  }

  /** 讀檔：還原垃圾桶填充量（sync 之後呼叫） */
  setFill(id: number, fill: number): void {
    const b = this.bins.get(id);
    if (!b) return;
    b.fill = Math.max(0, Math.min(this.rules.binCapacity, Math.floor(fill)));
    this.rev++;
  }

  // —— 垃圾 ——

  /** 在可行走的道路格留下一單位垃圾；不是道路或超過上限時回傳 null */
  drop(tile: number): Litter | null {
    if (tile < 0 || !this.host.isWalkableIndex(tile) || this.litterMap.size >= this.rules.maxLitter) return null;
    const x = tile % this.host.width;
    const l: Litter = { id: this.nextId++, tile, x, z: (tile - x) / this.host.width };
    this.add(l);
    this.rev++;
    return l;
  }

  /** 清除一單位垃圾（已不存在時回傳 false，不重複清除） */
  remove(id: number): boolean {
    const l = this.litterMap.get(id);
    if (!l) return false;
    this.litterMap.delete(id);
    const ids = this.byTile.get(l.tile);
    if (ids) {
      const k = ids.indexOf(id);
      if (k >= 0) ids.splice(k, 1);
      if (ids.length === 0) this.byTile.delete(l.tile);
    }
    this.rev++;
    return true;
  }

  /** 某道路格上的垃圾編號 */
  litterAt(tile: number): readonly number[] {
    return this.byTile.get(tile) ?? [];
  }

  /** 每格垃圾數（視圖合併顯示用） */
  get tiles(): ReadonlyMap<number, readonly number[]> {
    return this.byTile;
  }

  /** 以地格 (x, z) 為中心、Chebyshev 半徑 r 內的道路垃圾數 */
  litterAround(x: number, z: number, r: number): number {
    if (this.byTile.size === 0) return 0;
    const w = this.host.width;
    let n = 0;
    for (let dz = -r; dz <= r; dz++) {
      const zz = z + dz;
      if (zz < 0 || zz >= this.host.depth) continue;
      for (let dx = -r; dx <= r; dx++) {
        const xx = x + dx;
        if (xx < 0 || xx >= w) continue;
        n += this.byTile.get(zz * w + xx)?.length ?? 0;
      }
    }
    return n;
  }

  // —— 垃圾桶 ——

  /** 投入一單位垃圾；已滿或不存在時回傳 false（不接受） */
  deposit(id: number): boolean {
    const b = this.bins.get(id);
    if (!b || this.isFull(b)) return false;
    b.fill++;
    this.rev++;
    return true;
  }

  /** 清空垃圾桶，回傳清出的數量 */
  empty(id: number): number {
    const b = this.bins.get(id);
    if (!b) return 0;
    const n = b.fill;
    b.fill = 0;
    this.rev++;
    return n;
  }

  /**
   * 從道路格出發，沿可行走道路 maxSteps 步內最近、未滿且連通的垃圾桶（同距離取編號小者）。
   * 只經由道路格移動，因此不會隔著建築或斷路投放。
   */
  findBin(from: number, maxSteps = this.rules.binSearchSteps): Bin | null {
    if (from < 0 || !this.host.isWalkableIndex(from) || this.bins.size === 0) return null;
    const w = this.host.width;
    const d = this.host.depth;
    let frontier = [from];
    const seen = new Set<number>([from]);
    for (let step = 0; step <= maxSteps && frontier.length; step++) {
      let best: Bin | null = null;
      for (const t of frontier) {
        for (const b of this.binByRoad.get(t) ?? []) if (b.connected && !this.isFull(b) && (!best || b.id < best.id)) best = b;
      }
      if (best) return best;
      const next: number[] = [];
      for (const t of frontier) {
        const x = t % w;
        const z = (t - x) / w;
        for (const [nx, nz] of [[x, z - 1], [x + 1, z], [x, z + 1], [x - 1, z]] as const) {
          if (nx < 0 || nz < 0 || nx >= w || nz >= d) continue;
          const j = nz * w + nx;
          if (seen.has(j) || !this.host.isWalkableIndex(j)) continue;
          seen.add(j);
          next.push(j);
        }
      }
      frontier = next;
    }
    return null;
  }

  /** 地格 (x, z) 的 Chebyshev 半徑 r 內是否有已滿的垃圾桶 */
  fullBinNear(x: number, z: number, r: number): boolean {
    for (const b of this.bins.values()) {
      if (!this.isFull(b)) continue;
      if (Math.max(Math.abs(b.placement.x - x), Math.abs(b.placement.z - z)) <= r) return true;
    }
    return false;
  }

  // —— 園區清潔度 ——

  /**
   * 園區清潔度 0–100：道路垃圾（依道路規模）、垃圾桶滿載程度、廁所清潔度的加權平均。
   * 沒有垃圾桶或廁所時該項不計入（空園區不因缺少設施扣分）；沒有垃圾時道路項目為 100。
   */
  cleanliness(restrooms: Iterable<RestroomClean>): { score: number; litter: number; bins: number | null; restrooms: number | null } {
    const r = this.rules;
    const scale = Math.max(r.minLitterScale, this.host.walkableCount() * r.litterScalePerRoad);
    const litter = 100 / (1 + this.litterMap.size / scale);
    let binSum = 0;
    let binN = 0;
    for (const b of this.bins.values()) {
      // 半滿以下視為 100，滿載為 0
      const free = (r.binCapacity - b.fill) / (r.binCapacity * 0.5);
      binSum += 100 * Math.max(0, Math.min(1, free));
      binN++;
    }
    let rrSum = 0;
    let rrN = 0;
    for (const s of restrooms) {
      rrSum += s.clean;
      rrN++;
    }
    const bins = binN ? binSum / binN : null;
    const rooms = rrN ? rrSum / rrN : null;
    let wsum = r.weightLitter;
    let score = litter * r.weightLitter;
    if (bins !== null) {
      score += bins * r.weightBins;
      wsum += r.weightBins;
    }
    if (rooms !== null) {
      score += rooms * r.weightRestrooms;
      wsum += r.weightRestrooms;
    }
    return { score: score / wsum, litter, bins, restrooms: rooms };
  }

  private add(l: Litter): void {
    this.litterMap.set(l.id, l);
    const ids = this.byTile.get(l.tile);
    if (ids) ids.push(l.id);
    else this.byTile.set(l.tile, [l.id]);
  }
}
