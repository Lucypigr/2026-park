import type { GridMap } from './GridMap';

/**
 * M08-C 土地：最大地圖分成固定大小的地塊（chunk），玩家依規則購買相鄰地塊擴建園區。
 * 純資料、不依賴 Three.js；扣款與階段／等級檢查由 ParkOps 負責。
 *
 * 地塊編號 id = cz × cols + cx（cx 由西向東、cz 由北向南，0 起算）。
 * 地塊 (cx, cz) 的地格範圍：x = map.x0 + cx × size … +size-1，z = map.z0 + cz × size … +size-1。
 */

export interface LandTier {
  /** 適用於第 from–to 個額外購買的地塊（1 起算、含端點） */
  readonly from: number;
  readonly to: number;
  /** 需要的園區等級（歷史最高解鎖等級） */
  readonly minLevel: number;
  /** 每塊價格 */
  readonly price: number;
}

export interface LandRules {
  /** 地塊邊長（格） */
  readonly chunkSize: number;
  /** 地塊欄數（東西）與列數（南北） */
  readonly cols: number;
  readonly rows: number;
  /** 最大地圖西北角的地格座標 */
  readonly x0: number;
  readonly z0: number;
  /** 初始擁有的地塊 [cx, cz] */
  readonly initial: readonly (readonly [number, number])[];
  readonly tiers: readonly LandTier[];
}

/**
 * 已確認規格：初始 32×32（4 塊）、最大 64×64（16 塊）、地塊 16×16、可購買 12 塊。
 * 原有土地維持地格 0..31；入口位於最大地圖南緣，因此只向西、東、北擴建，入口永遠對外連通。
 */
export const LAND_RULES: LandRules = {
  chunkSize: 16,
  cols: 4,
  rows: 4,
  x0: -16,
  z0: -32,
  initial: [
    [1, 2],
    [2, 2],
    [1, 3],
    [2, 3],
  ],
  tiers: [
    { from: 1, to: 4, minLevel: 2, price: 8000 },
    { from: 5, to: 8, minLevel: 3, price: 12000 },
    { from: 9, to: 12, minLevel: 4, price: 18000 },
  ],
};

export type ChunkStatus = 'owned' | 'buyable' | 'locked';

export interface ChunkRect {
  /** 地格範圍（含端點） */
  readonly x0: number;
  readonly z0: number;
  readonly x1: number;
  readonly z1: number;
}

const ROW_NAMES = 'ABCDEFGH';

/** 一次土地購買（存檔保存，供統計與報表） */
export interface LandPurchase {
  readonly id: number;
  /** 購買時歸屬的營業日 */
  readonly day: number;
  readonly price: number;
}

export interface LandSnapshot {
  /** 已擁有的地塊（含初始地塊，遞增） */
  readonly owned: number[];
  /** 依購買順序的紀錄 */
  readonly purchases: LandPurchase[];
}

export class LandOwnership {
  readonly rules: LandRules;
  private readonly map: GridMap | null;
  private readonly owned: Uint8Array;
  private readonly initialIds: readonly number[];
  private history: LandPurchase[] = [];
  private rev = 0;

  constructor(map: GridMap | null, rules: LandRules = LAND_RULES) {
    this.rules = rules;
    this.map = map;
    this.owned = new Uint8Array(rules.cols * rules.rows);
    this.initialIds = rules.initial.map(([cx, cz]) => this.id(cx, cz));
    this.reset();
  }

  get count(): number {
    return this.rules.cols * this.rules.rows;
  }

  /** 每次擁有狀態改變遞增，供視圖判斷是否需要重建 */
  get revision(): number {
    return this.rev;
  }

  id(cx: number, cz: number): number {
    return cz * this.rules.cols + cx;
  }

  inRange(cx: number, cz: number): boolean {
    return Number.isInteger(cx) && Number.isInteger(cz) && cx >= 0 && cz >= 0 && cx < this.rules.cols && cz < this.rules.rows;
  }

  validId(id: number): boolean {
    return Number.isInteger(id) && id >= 0 && id < this.count;
  }

  cell(id: number): { cx: number; cz: number } {
    const cx = id % this.rules.cols;
    return { cx, cz: (id - cx) / this.rules.cols };
  }

  /** 地塊名稱：列 A–D（北→南）＋欄 1–4（西→東），例如「C2」 */
  label(id: number): string {
    const { cx, cz } = this.cell(id);
    return `${ROW_NAMES[cz] ?? '?'}${cx + 1}`;
  }

  /** 相對於原有園區的方位描述 */
  direction(id: number): string {
    const { cx, cz } = this.cell(id);
    const init = this.initialIds.map((i) => this.cell(i));
    const minX = Math.min(...init.map((c) => c.cx));
    const maxX = Math.max(...init.map((c) => c.cx));
    const minZ = Math.min(...init.map((c) => c.cz));
    const maxZ = Math.max(...init.map((c) => c.cz));
    const ns = cz < minZ ? '北' : cz > maxZ ? '南' : '';
    const ew = cx < minX ? '西' : cx > maxX ? '東' : '';
    if (!ns && !ew) return '原有園區';
    return `${ns}${ew}${ns && ew ? '' : '側'}`;
  }

  rect(id: number): ChunkRect {
    const { cx, cz } = this.cell(id);
    const s = this.rules.chunkSize;
    const x0 = this.rules.x0 + cx * s;
    const z0 = this.rules.z0 + cz * s;
    return { x0, z0, x1: x0 + s - 1, z1: z0 + s - 1 };
  }

  /** 地格所在地塊（最大範圍外為 -1） */
  chunkAt(x: number, z: number): number {
    const s = this.rules.chunkSize;
    const cx = Math.floor((x - this.rules.x0) / s);
    const cz = Math.floor((z - this.rules.z0) / s);
    return this.inRange(cx, cz) ? this.id(cx, cz) : -1;
  }

  isOwned(id: number): boolean {
    return this.validId(id) && this.owned[id] === 1;
  }

  isOwnedAt(cx: number, cz: number): boolean {
    return this.inRange(cx, cz) && this.owned[this.id(cx, cz)] === 1;
  }

  isInitial(id: number): boolean {
    return this.initialIds.includes(id);
  }

  /** 已擁有的地塊編號（遞增） */
  ownedIds(): number[] {
    const out: number[] = [];
    for (let i = 0; i < this.count; i++) if (this.owned[i]) out.push(i);
    return out;
  }

  /** 已額外購買的地塊數 */
  get purchased(): number {
    return this.ownedIds().length - this.initialIds.length;
  }

  /** 可購買的地塊總數 */
  get purchasable(): number {
    return this.count - this.initialIds.length;
  }

  /** 已擁有土地面積（格數） */
  get ownedArea(): number {
    return this.ownedIds().length * this.rules.chunkSize ** 2;
  }

  get maxArea(): number {
    return this.count * this.rules.chunkSize ** 2;
  }

  /** 是否與已擁有土地共用一條邊（只算上下左右，角落接觸不算） */
  isAdjacent(id: number): boolean {
    if (!this.validId(id)) return false;
    const { cx, cz } = this.cell(id);
    return this.isOwnedAt(cx, cz - 1) || this.isOwnedAt(cx + 1, cz) || this.isOwnedAt(cx, cz + 1) || this.isOwnedAt(cx - 1, cz);
  }

  /** 下一塊（第 purchased+1 塊）的價格與等級門檻；已買完為 null */
  nextTier(): LandTier | null {
    const n = this.purchased + 1;
    return this.rules.tiers.find((t) => n >= t.from && n <= t.to) ?? null;
  }

  status(id: number): ChunkStatus {
    if (this.isOwned(id)) return 'owned';
    return this.isAdjacent(id) && this.nextTier() ? 'buyable' : 'locked';
  }

  /** 已擁有土地的地格外框（含端點） */
  ownedBounds(): ChunkRect {
    let x0 = Infinity;
    let z0 = Infinity;
    let x1 = -Infinity;
    let z1 = -Infinity;
    for (const id of this.ownedIds()) {
      const r = this.rect(id);
      x0 = Math.min(x0, r.x0);
      z0 = Math.min(z0, r.z0);
      x1 = Math.max(x1, r.x1);
      z1 = Math.max(z1, r.z1);
    }
    return { x0, z0, x1, z1 };
  }

  /** 地塊結構本身的規則錯誤（不含資金、等級、階段）；null＝可購買 */
  structuralBlock(id: number): string | null {
    if (!this.validId(id)) return '地塊超出最大地圖範圍';
    if (this.isOwned(id)) return '此地塊已擁有';
    if (!this.nextTier()) return '已達最大地圖範圍';
    if (!this.isAdjacent(id)) return '只能購買與現有園區相鄰（共用一條邊）的地塊';
    return null;
  }

  /** 購買紀錄（依時間順序） */
  get purchases(): readonly LandPurchase[] {
    return this.history;
  }

  /** 累計土地購買支出 */
  get spent(): number {
    return this.history.reduce((s, p) => s + p.price, 0);
  }

  /** 標記為已擁有並更新地圖（呼叫前須已完成所有檢查與扣款） */
  acquire(id: number, day = 0, price = 0): void {
    if (!this.validId(id) || this.owned[id]) return;
    this.owned[id] = 1;
    this.history.push({ id, day, price });
    this.writeMap(id, true);
    this.rev++;
  }

  /** 新遊戲：只擁有初始地塊 */
  reset(): void {
    this.history = [];
    this.owned.fill(0);
    for (const id of this.initialIds) this.owned[id] = 1;
    this.syncMap();
    this.rev++;
  }

  /**
   * 驗證一組已擁有地塊：編號合法、不重複、包含初始地塊、彼此四方向連通、購買數不超過上限。
   * 回傳錯誤原因（null＝合法）。
   */
  validate(ids: readonly number[]): string | null {
    const seen = new Set<number>();
    for (const id of ids) {
      if (!this.validId(id)) return `地塊編號 ${id} 超出最大地圖範圍`;
      if (seen.has(id)) return `地塊 ${this.label(id)} 重複`;
      seen.add(id);
    }
    for (const id of this.initialIds) if (!seen.has(id)) return `缺少初始地塊 ${this.label(id)}`;
    const extra = seen.size - this.initialIds.length;
    const maxExtra = Math.max(0, ...this.rules.tiers.map((t) => t.to));
    if (extra > maxExtra) return `額外地塊 ${extra} 塊超過上限 ${maxExtra}`;
    // 由初始地塊出發的四方向連通
    const reach = new Set<number>(this.initialIds);
    const queue = [...this.initialIds];
    while (queue.length) {
      const { cx, cz } = this.cell(queue.shift()!);
      for (const [nx, nz] of [
        [cx, cz - 1],
        [cx + 1, cz],
        [cx, cz + 1],
        [cx - 1, cz],
      ] as const) {
        if (!this.inRange(nx, nz)) continue;
        const j = this.id(nx, nz);
        if (seen.has(j) && !reach.has(j)) {
          reach.add(j);
          queue.push(j);
        }
      }
    }
    for (const id of seen) if (!reach.has(id)) return `地塊 ${this.label(id)} 未與園區相連`;
    return null;
  }

  /** 存檔用 */
  snapshot(): LandSnapshot {
    return { owned: this.ownedIds(), purchases: this.history.map((p) => ({ ...p })) };
  }

  /** 讀檔：以已驗證的清單取代擁有狀態 */
  restore(ids: readonly number[], purchases: readonly LandPurchase[] = []): { ok: true } | { ok: false; reason: string } {
    const why = this.validate(ids);
    if (why) return { ok: false, reason: why };
    this.history = purchases.map((p) => ({ ...p }));
    this.owned.fill(0);
    for (const id of ids) this.owned[id] = 1;
    this.syncMap();
    this.rev++;
    return { ok: true };
  }

  private syncMap(): void {
    if (!this.map) return;
    this.map.forEach((t) => {
      t.owned = false;
    });
    for (let id = 0; id < this.count; id++) if (this.owned[id]) this.writeMap(id, true);
  }

  private writeMap(id: number, owned: boolean): void {
    if (!this.map) return;
    const r = this.rect(id);
    this.map.setOwnedRect(r.x0, r.z0, r.x1, r.z1, owned);
  }
}
