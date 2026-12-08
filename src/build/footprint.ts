import type { TileCoord } from '../map/GridMap';
import type { Dir, FacilityDef } from './catalog';

/** 旋轉：每次順時針（俯視）90 度 */
export type Rotation = 0 | 1 | 2 | 3;

export const DIR_VECTORS: readonly { readonly x: number; readonly z: number }[] = [
  { x: 0, z: -1 }, // 北
  { x: 1, z: 0 }, // 東
  { x: 0, z: 1 }, // 南
  { x: -1, z: 0 }, // 西
];

export const nextRotation = (r: Rotation): Rotation => ((r + 1) % 4) as Rotation;

export function rotateDir(dir: Dir, rot: Rotation): Dir {
  return ((dir + rot) % 4) as Dir;
}

/** 旋轉後的占地尺寸 */
export function rotatedSize(def: FacilityDef, rot: Rotation): { w: number; d: number } {
  return rot % 2 === 0 ? { w: def.size.w, d: def.size.d } : { w: def.size.d, d: def.size.w };
}

/** 本地格（旋轉 0 時）→ 旋轉後相對於占地原點（西北角）的偏移 */
export function rotateCell(def: FacilityDef, rot: Rotation, lx: number, lz: number): { x: number; z: number } {
  const { w, d } = def.size;
  switch (rot) {
    case 0:
      return { x: lx, z: lz };
    case 1:
      return { x: d - 1 - lz, z: lx };
    case 2:
      return { x: w - 1 - lx, z: d - 1 - lz };
    default:
      return { x: lz, z: w - 1 - lx };
  }
}

/** 占地涵蓋的所有地格（原點為西北角） */
export function footprintCells(def: FacilityDef, x: number, z: number, rot: Rotation): TileCoord[] {
  const s = rotatedSize(def, rot);
  const cells: TileCoord[] = [];
  for (let dz = 0; dz < s.d; dz++) for (let dx = 0; dx < s.w; dx++) cells.push({ x: x + dx, z: z + dz });
  return cells;
}

export interface AccessTile {
  readonly kind: 'entrance' | 'exit';
  /** 占地內的出入口格 */
  readonly cell: TileCoord;
  /** 需要連接道路的相鄰格（占地外） */
  readonly tile: TileCoord;
  readonly dir: Dir;
}

export function accessTiles(def: FacilityDef, x: number, z: number, rot: Rotation): AccessTile[] {
  return def.access.map((a) => {
    const c = rotateCell(def, rot, a.x, a.z);
    const dir = rotateDir(a.dir, rot);
    const v = DIR_VECTORS[dir];
    const cell = { x: x + c.x, z: z + c.z };
    return { kind: a.kind, cell, tile: { x: cell.x + v.x, z: cell.z + v.z }, dir };
  });
}

/** 以指標所在地格作為占地中心，求占地原點 */
export function originFromPointer(def: FacilityDef, rot: Rotation, px: number, pz: number): TileCoord {
  const s = rotatedSize(def, rot);
  return { x: px - Math.floor((s.w - 1) / 2), z: pz - Math.floor((s.d - 1) / 2) };
}

/**
 * 連續鋪設的道路路線：L 形，先沿位移較大的軸，再沿另一軸。
 * 回傳的格子依鋪設順序排列且不重複。
 */
export function pathLine(a: TileCoord, b: TileCoord): TileCoord[] {
  const cells: TileCoord[] = [];
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const sx = Math.sign(dx);
  const sz = Math.sign(dz);
  let x = a.x;
  let z = a.z;
  cells.push({ x, z });
  const xFirst = Math.abs(dx) >= Math.abs(dz);
  const legs: ('x' | 'z')[] = xFirst ? ['x', 'z'] : ['z', 'x'];
  for (const axis of legs) {
    if (axis === 'x') {
      while (x !== b.x) {
        x += sx;
        cells.push({ x, z });
      }
    } else {
      while (z !== b.z) {
        z += sz;
        cells.push({ x, z });
      }
    }
  }
  return cells;
}
