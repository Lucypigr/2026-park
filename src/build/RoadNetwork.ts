import type { GridMap, TileCoord } from '../map/GridMap';
import type { EntranceArea } from '../map/parkLayout';
import { needsPathAccess } from './catalog';
import { accessTiles, DIR_VECTORS } from './footprint';
import type { ParkBuildings, Placement } from './ParkBuildings';

/**
 * 道路網：可行走格 = 道路 + 固定入口鋪面。
 * 只以上下左右四方向相連（對角不連通），自固定入口做廣度優先搜尋判斷連通。
 * 此資料同時是 M03 遊客尋路（`guests/Pathfinder`）的圖：`walkable`、`neighbors`、`revision`。
 */
export class RoadNetwork {
  private readonly map: GridMap;
  private readonly entrance: EntranceArea;
  private readonly buildings: ParkBuildings;
  /** 1 = 可行走（道路或入口） */
  readonly walkable: Uint8Array;
  /** 1 = 可由固定入口抵達 */
  readonly connected: Uint8Array;
  private disconnected: Placement[] = [];
  private looseRoads = 0;
  private rev = 0;

  constructor(map: GridMap, entrance: EntranceArea, buildings: ParkBuildings) {
    this.map = map;
    this.entrance = entrance;
    this.buildings = buildings;
    this.walkable = new Uint8Array(map.size);
    this.connected = new Uint8Array(map.size);
    this.recompute();
  }

  private idx(x: number, z: number): number {
    return this.map.index(x, z);
  }

  isEntranceTile(x: number, z: number): boolean {
    const e = this.entrance;
    return x >= e.x0 && x <= e.x1 && z >= e.z0 && z <= e.z1;
  }

  isWalkable(x: number, z: number): boolean {
    return this.map.inBounds(x, z) && this.walkable[this.idx(x, z)] === 1;
  }

  isConnected(x: number, z: number): boolean {
    return this.map.inBounds(x, z) && this.connected[this.idx(x, z)] === 1;
  }

  /** 四方向相鄰的可行走格 */
  neighbors(x: number, z: number): TileCoord[] {
    const out: TileCoord[] = [];
    for (const v of DIR_VECTORS) if (this.isWalkable(x + v.x, z + v.z)) out.push({ x: x + v.x, z: z + v.z });
    return out;
  }

  /** 每次重新計算遞增；尋路快取依此判斷是否失效 */
  get revision(): number {
    return this.rev;
  }

  /** 地圖寬度（地格索引換算用） */
  get width(): number {
    return this.map.width;
  }

  get depth(): number {
    return this.map.depth;
  }

  /** M08-C：最大地圖西北角地格座標（索引 0 對應的地格） */
  get x0(): number {
    return this.map.x0;
  }

  get z0(): number {
    return this.map.z0;
  }

  recompute(): void {
    this.rev++;
    const { map } = this;
    this.walkable.fill(0);
    this.connected.fill(0);
    const queue: number[] = [];
    for (let z = map.z0; z < map.z1; z++) {
      for (let x = map.x0; x < map.x1; x++) {
        const i = this.idx(x, z);
        if (this.isEntranceTile(x, z)) {
          this.walkable[i] = 1;
          this.connected[i] = 1;
          queue.push(i);
        } else if (this.buildings.isPath(x, z)) {
          this.walkable[i] = 1;
        }
      }
    }
    for (let head = 0; head < queue.length; head++) {
      const i = queue[head];
      const { x, z } = map.coord(i);
      for (const v of DIR_VECTORS) {
        const nx = x + v.x;
        const nz = z + v.z;
        if (!map.inBounds(nx, nz)) continue;
        const j = this.idx(nx, nz);
        if (this.walkable[j] && !this.connected[j]) {
          this.connected[j] = 1;
          queue.push(j);
        }
      }
    }
    this.disconnected = [];
    this.looseRoads = 0;
    for (const p of this.buildings.all) {
      if (p.def.isPath) {
        if (!this.connected[this.idx(p.x, p.z)]) this.looseRoads++;
      } else if (needsPathAccess(p.def) && !this.isFacilityConnected(p)) {
        this.disconnected.push(p);
      }
    }
  }

  /** 設施入口外側的相鄰格是否為連通道路（或入口鋪面） */
  isFacilityConnected(p: Placement): boolean {
    if (!needsPathAccess(p.def)) return true;
    // M11：使用專用排隊道路的遊樂設施：排隊路線有效且尾端道路連通，出口外側也必須是連通道路（乘客由出口離開）
    if (p.def.category === 'ride') {
      const tr = this.buildings.queueTraceFor(p.id, (x, z) => this.isWalkable(x, z));
      if (tr) {
        const exit = accessTiles(p.def, p.x, p.z, p.rot).find((a) => a.kind === 'exit');
        return tr.ok && !!tr.road && this.isConnected(tr.road.x, tr.road.z) && !!exit && this.isConnected(exit.tile.x, exit.tile.z);
      }
    }
    return accessTiles(p.def, p.x, p.z, p.rot).some((a) => a.kind === 'entrance' && this.isConnected(a.tile.x, a.tile.z));
  }

  /** 未連接道路的設施 */
  get disconnectedFacilities(): readonly Placement[] {
    return this.disconnected;
  }

  /** 未與入口連通的道路格數 */
  get disconnectedRoadCount(): number {
    return this.looseRoads;
  }
}
