/**
 * 格線地圖資料：與渲染完全分離。
 * 座標系：地格 (x, z)，x 向東（世界 +X）、z 向南（世界 +Z）。
 * M08-C：地圖分成「最大地圖範圍」與「已擁有土地」。最大範圍可包含負座標
 * （原有 32×32 土地維持 0..31，向西／北擴建的土地為負座標），因此舊存檔、入口與既有建築的座標意義不變。
 * 世界座標：地格 0 的西北角固定位於 (originX, originZ)；1 格 = TILE_SIZE 世界單位（約 3 公尺），地面高度 y = 0。
 */
export const TILE_SIZE = 1;

export type TileKind = 'grass' | 'entrance';

export interface TileCoord {
  readonly x: number;
  readonly z: number;
}

export interface Tile {
  readonly x: number;
  readonly z: number;
  kind: TileKind;
  /** 地格本身是否允許建造（入口鋪面為 false；與是否擁有無關） */
  buildable: boolean;
  /** M08-C：是否為已擁有的園區土地（只有已擁有的地格可以建造） */
  owned: boolean;
}

export interface MapRange {
  /** 最大地圖範圍西北角的地格座標（可為負） */
  readonly x0: number;
  readonly z0: number;
  /** 最大地圖範圍（格數） */
  readonly width: number;
  readonly depth: number;
}

export class GridMap {
  /** 最大範圍西北角地格座標 */
  readonly x0: number;
  readonly z0: number;
  /** 最大範圍格數 */
  readonly width: number;
  readonly depth: number;
  readonly tileSize: number;
  /** 世界座標中地格 0 的西北角 */
  readonly originX: number;
  readonly originZ: number;
  private readonly tiles: Tile[];

  /**
   * @param width/depth 最大地圖格數
   * @param opts.x0/z0 最大範圍西北角的地格座標（預設 0）
   * @param opts.originX/originZ 地格 0 西北角的世界座標（預設讓最大範圍置中於世界原點）
   */
  constructor(width: number, depth: number, tileSize = TILE_SIZE, opts: { x0?: number; z0?: number; originX?: number; originZ?: number } = {}) {
    if (!Number.isInteger(width) || !Number.isInteger(depth) || width <= 0 || depth <= 0) {
      throw new Error(`Invalid map size ${width}x${depth}`);
    }
    this.width = width;
    this.depth = depth;
    this.tileSize = tileSize;
    this.x0 = opts.x0 ?? 0;
    this.z0 = opts.z0 ?? 0;
    this.originX = opts.originX ?? (-width * tileSize) / 2 - this.x0 * tileSize;
    this.originZ = opts.originZ ?? (-depth * tileSize) / 2 - this.z0 * tileSize;
    this.tiles = [];
    for (let z = 0; z < depth; z++) {
      for (let x = 0; x < width; x++) {
        this.tiles.push({ x: x + this.x0, z: z + this.z0, kind: 'grass', buildable: true, owned: true });
      }
    }
  }

  get range(): MapRange {
    return { x0: this.x0, z0: this.z0, width: this.width, depth: this.depth };
  }

  /** 最大地圖範圍東南角（不含）的地格座標 */
  get x1(): number {
    return this.x0 + this.width;
  }
  get z1(): number {
    return this.z0 + this.depth;
  }

  /** 世界座標中最大地圖範圍的邊界 */
  get minX(): number {
    return this.originX + this.x0 * this.tileSize;
  }
  get minZ(): number {
    return this.originZ + this.z0 * this.tileSize;
  }
  get maxX(): number {
    return this.originX + this.x1 * this.tileSize;
  }
  get maxZ(): number {
    return this.originZ + this.z1 * this.tileSize;
  }

  /** 是否在最大地圖範圍內（不代表已擁有） */
  inBounds(x: number, z: number): boolean {
    return Number.isInteger(x) && Number.isInteger(z) && x >= this.x0 && z >= this.z0 && x < this.x1 && z < this.z1;
  }

  /** 地格 → 陣列索引（0..width×depth-1）；呼叫前須確認 inBounds */
  index(x: number, z: number): number {
    return (z - this.z0) * this.width + (x - this.x0);
  }

  /** 陣列索引 → 地格 */
  coord(i: number): TileCoord {
    const lx = i % this.width;
    return { x: lx + this.x0, z: (i - lx) / this.width + this.z0 };
  }

  get size(): number {
    return this.width * this.depth;
  }

  get(x: number, z: number): Tile | undefined {
    return this.inBounds(x, z) ? this.tiles[this.index(x, z)] : undefined;
  }

  isOwned(x: number, z: number): boolean {
    return this.get(x, z)?.owned === true;
  }

  setKind(x: number, z: number, kind: TileKind, buildable: boolean): void {
    const tile = this.get(x, z);
    if (!tile) throw new Error(`Tile (${x}, ${z}) out of bounds`);
    tile.kind = kind;
    tile.buildable = buildable;
  }

  /** M08-C：設定矩形範圍（含端點）的擁有狀態 */
  setOwnedRect(x0: number, z0: number, x1: number, z1: number, owned: boolean): void {
    for (let z = z0; z <= z1; z++) {
      for (let x = x0; x <= x1; x++) {
        const t = this.get(x, z);
        if (t) t.owned = owned;
      }
    }
  }

  /** 地格中心的世界座標 */
  tileCenter(x: number, z: number): { x: number; z: number } {
    return {
      x: this.originX + (x + 0.5) * this.tileSize,
      z: this.originZ + (z + 0.5) * this.tileSize,
    };
  }

  /** 世界座標 → 地格；最大範圍外回傳 null */
  worldToTile(wx: number, wz: number): TileCoord | null {
    if (!Number.isFinite(wx) || !Number.isFinite(wz)) return null;
    const x = Math.floor((wx - this.originX) / this.tileSize);
    const z = Math.floor((wz - this.originZ) / this.tileSize);
    return this.inBounds(x, z) ? { x, z } : null;
  }

  forEach(fn: (tile: Tile) => void): void {
    for (const t of this.tiles) fn(t);
  }
}
