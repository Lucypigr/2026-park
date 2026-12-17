import type { TileCoord } from '../map/GridMap';
import type { Placement } from '../build/ParkBuildings';

/** 尋路所需的道路圖（由 M02 的 RoadNetwork 提供，不另建地圖） */
export interface WalkGraph {
  /** 1 = 可行走（道路或入口鋪面） */
  readonly walkable: Uint8Array;
  readonly width: number;
  readonly depth: number;
  /** M08-C：索引 0 對應的地格座標（最大地圖西北角，可為負；未提供時為 0） */
  readonly x0?: number;
  readonly z0?: number;
  /** 道路資料每次變更遞增 */
  readonly revision: number;
  /** M11：設施入口的替代連接格（專用排隊道的排隊入口；undefined＝使用設施入口外側的地格） */
  setEntranceResolver?(fn: (p: Placement) => TileCoord | null | undefined): void;
  /** M11：只重新計算設施的連接狀態（排隊道改變後） */
  refreshFacilities?(): void;
}

const DX = [0, 1, 0, -1];
const DZ = [-1, 0, 1, 0];

/**
 * 道路 A* 尋路（上下左右四方向，禁止對角與離開道路）。
 *  - 結果依「起點→終點」快取，道路網版本改變時整體失效。
 *  - 同時以 BFS 標記連通區塊，`canReach` 可 O(1) 排除不可抵達的目的地，避免無謂搜尋。
 *  - 不使用任何 3D 模型或碰撞資訊。
 */
export class Pathfinder {
  private readonly graph: WalkGraph;
  private readonly n: number;
  private syncedRev = -1;
  private readonly component: Int32Array;
  private readonly cache = new Map<number, readonly TileCoord[] | null>();
  // A* 工作陣列（重複使用，避免配置）
  private readonly g: Float64Array;
  private readonly parent: Int32Array;
  private readonly stamp: Uint32Array;
  private readonly closed: Uint32Array;
  private searchId = 0;
  private heap: number[] = [];
  private heapF: number[] = [];
  /** 統計：實際執行的 A* 次數、快取命中次數 */
  readonly stats = { searches: 0, cacheHits: 0, expanded: 0 };

  constructor(graph: WalkGraph) {
    this.graph = graph;
    this.n = graph.width * graph.depth;
    this.component = new Int32Array(this.n);
    this.g = new Float64Array(this.n);
    this.parent = new Int32Array(this.n);
    this.stamp = new Uint32Array(this.n);
    this.closed = new Uint32Array(this.n);
  }

  get width(): number {
    return this.graph.width;
  }

  get x0(): number {
    return this.graph.x0 ?? 0;
  }

  get z0(): number {
    return this.graph.z0 ?? 0;
  }

  /** 地格 → 索引（索引空間為 0..width×depth-1，內部搜尋只使用相對位置） */
  index(x: number, z: number): number {
    return (z - this.z0) * this.graph.width + (x - this.x0);
  }

  coord(i: number): TileCoord {
    const x = i % this.graph.width;
    return { x: x + this.x0, z: (i - x) / this.graph.width + this.z0 };
  }

  inBounds(x: number, z: number): boolean {
    const lx = x - this.x0;
    const lz = z - this.z0;
    return lx >= 0 && lz >= 0 && lx < this.graph.width && lz < this.graph.depth;
  }

  isWalkable(x: number, z: number): boolean {
    return this.inBounds(x, z) && this.graph.walkable[this.index(x, z)] === 1;
  }

  isWalkableIndex(i: number): boolean {
    return i >= 0 && i < this.n && this.graph.walkable[i] === 1;
  }

  /** 道路資料改變後重建連通區塊並清除快取（每個版本只做一次） */
  private sync(): void {
    if (this.syncedRev === this.graph.revision) return;
    this.syncedRev = this.graph.revision;
    this.cache.clear();
    const { walkable, width, depth } = this.graph;
    this.component.fill(0);
    let label = 0;
    const queue = new Int32Array(this.n);
    for (let s = 0; s < this.n; s++) {
      if (!walkable[s] || this.component[s]) continue;
      label++;
      let head = 0;
      let tail = 0;
      queue[tail++] = s;
      this.component[s] = label;
      while (head < tail) {
        const i = queue[head++];
        const x = i % width;
        const z = (i - x) / width;
        for (let d = 0; d < 4; d++) {
          const nx = x + DX[d];
          const nz = z + DZ[d];
          if (nx < 0 || nz < 0 || nx >= width || nz >= depth) continue;
          const j = nz * width + nx;
          if (walkable[j] && !this.component[j]) {
            this.component[j] = label;
            queue[tail++] = j;
          }
        }
      }
    }
  }

  /** 連通區塊編號（0 = 不可行走） */
  componentOf(x: number, z: number): number {
    this.sync();
    return this.inBounds(x, z) ? this.component[this.index(x, z)] : 0;
  }

  /** 兩個道路格是否沿道路相連 */
  canReach(a: TileCoord, b: TileCoord): boolean {
    const ca = this.componentOf(a.x, a.z);
    return ca !== 0 && ca === this.componentOf(b.x, b.z);
  }

  /**
   * 由 a 到 b 的最短道路路徑（含起點與終點）；無法抵達時回傳 null。
   * 回傳的陣列為共用快取，呼叫端不得修改。
   */
  find(a: TileCoord, b: TileCoord): readonly TileCoord[] | null {
    if (!this.canReach(a, b)) return null;
    const from = this.index(a.x, a.z);
    const to = this.index(b.x, b.z);
    const key = from * this.n + to;
    const hit = this.cache.get(key);
    if (hit !== undefined) {
      this.stats.cacheHits++;
      return hit;
    }
    const path = this.search(from, to);
    if (this.cache.size > 4096) this.cache.clear();
    this.cache.set(key, path);
    return path;
  }

  private search(from: number, to: number): TileCoord[] | null {
    this.stats.searches++;
    const { walkable, width, depth } = this.graph;
    const id = ++this.searchId;
    const tx = to % width;
    const tz = (to - tx) / width;
    const h = (i: number) => {
      const x = i % width;
      return Math.abs(x - tx) + Math.abs((i - x) / width - tz);
    };
    this.heap.length = 0;
    this.heapF.length = 0;
    this.g[from] = 0;
    this.stamp[from] = id;
    this.parent[from] = -1;
    this.push(from, h(from));
    while (this.heap.length) {
      const cur = this.pop();
      if (this.closed[cur] === id) continue;
      this.closed[cur] = id;
      this.stats.expanded++;
      if (cur === to) return this.reconstruct(to);
      const x = cur % width;
      const z = (cur - x) / width;
      const gc = this.g[cur];
      for (let d = 0; d < 4; d++) {
        const nx = x + DX[d];
        const nz = z + DZ[d];
        if (nx < 0 || nz < 0 || nx >= width || nz >= depth) continue;
        const j = nz * width + nx;
        if (!walkable[j] || this.closed[j] === id) continue;
        // 轉彎加極小成本：等長路徑中偏好較直的路線
        const pj = this.parent[cur];
        const turn = pj >= 0 && j - cur !== cur - pj ? 0.001 : 0;
        const ng = gc + 1 + turn;
        if (this.stamp[j] !== id || ng < this.g[j]) {
          this.stamp[j] = id;
          this.g[j] = ng;
          this.parent[j] = cur;
          this.push(j, ng + h(j));
        }
      }
    }
    return null;
  }

  private reconstruct(to: number): TileCoord[] {
    const out: TileCoord[] = [];
    for (let i = to; i !== -1; i = this.parent[i]) out.push(this.coord(i));
    return out.reverse();
  }

  // —— 二元堆積（最小 f） ——
  private push(i: number, f: number): void {
    const h = this.heap;
    const hf = this.heapF;
    let k = h.length;
    h.push(i);
    hf.push(f);
    while (k > 0) {
      const p = (k - 1) >> 1;
      if (hf[p] <= f) break;
      h[k] = h[p];
      hf[k] = hf[p];
      k = p;
    }
    h[k] = i;
    hf[k] = f;
  }

  private pop(): number {
    const h = this.heap;
    const hf = this.heapF;
    const top = h[0];
    const last = h.pop()!;
    const lastF = hf.pop()!;
    if (h.length) {
      let k = 0;
      const n = h.length;
      for (;;) {
        const l = 2 * k + 1;
        if (l >= n) break;
        const r = l + 1;
        const c = r < n && hf[r] < hf[l] ? r : l;
        if (hf[c] >= lastF) break;
        h[k] = h[c];
        hf[k] = hf[c];
        k = c;
      }
      h[k] = last;
      hf[k] = lastF;
    }
    return top;
  }
}
