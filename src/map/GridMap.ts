/**
 * 格線地圖資料：與渲染完全分離。
 * 座標系：地格 (x, z)，x 向東（世界 +X）、z 向南（世界 +Z），(0, 0) 為西北角。
 * 地圖中心位於世界原點，地面高度 y = 0。1 格 = TILE_SIZE 世界單位（約 3 公尺）。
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
  /** 是否允許未來建造設施／道路 */
  buildable: boolean;
}

export class GridMap {
  readonly width: number;
  readonly depth: number;
  readonly tileSize: number;
  private readonly tiles: Tile[];

  constructor(width: number, depth: number, tileSize = TILE_SIZE) {
    if (!Number.isInteger(width) || !Number.isInteger(depth) || width <= 0 || depth <= 0) {
      throw new Error(`Invalid map size ${width}x${depth}`);
    }
    this.width = width;
    this.depth = depth;
    this.tileSize = tileSize;
    this.tiles = [];
    for (let z = 0; z < depth; z++) {
      for (let x = 0; x < width; x++) {
        this.tiles.push({ x, z, kind: 'grass', buildable: true });
      }
    }
  }

  /** 世界座標中地圖西北角 */
  get minX(): number {
    return (-this.width * this.tileSize) / 2;
  }
  get minZ(): number {
    return (-this.depth * this.tileSize) / 2;
  }
  get maxX(): number {
    return (this.width * this.tileSize) / 2;
  }
  get maxZ(): number {
    return (this.depth * this.tileSize) / 2;
  }

  inBounds(x: number, z: number): boolean {
    return Number.isInteger(x) && Number.isInteger(z) && x >= 0 && z >= 0 && x < this.width && z < this.depth;
  }

  get(x: number, z: number): Tile | undefined {
    return this.inBounds(x, z) ? this.tiles[z * this.width + x] : undefined;
  }

  setKind(x: number, z: number, kind: TileKind, buildable: boolean): void {
    const tile = this.get(x, z);
    if (!tile) throw new Error(`Tile (${x}, ${z}) out of bounds`);
    tile.kind = kind;
    tile.buildable = buildable;
  }

  /** 地格中心的世界座標 */
  tileCenter(x: number, z: number): { x: number; z: number } {
    return {
      x: this.minX + (x + 0.5) * this.tileSize,
      z: this.minZ + (z + 0.5) * this.tileSize,
    };
  }

  /** 世界座標 → 地格；範圍外回傳 null */
  worldToTile(wx: number, wz: number): TileCoord | null {
    if (!Number.isFinite(wx) || !Number.isFinite(wz)) return null;
    const x = Math.floor((wx - this.minX) / this.tileSize);
    const z = Math.floor((wz - this.minZ) / this.tileSize);
    return this.inBounds(x, z) ? { x, z } : null;
  }

  forEach(fn: (tile: Tile) => void): void {
    for (const t of this.tiles) fn(t);
  }
}
