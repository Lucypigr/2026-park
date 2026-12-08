import { GridMap } from './GridMap';

/** 已確認規格：初始土地 32×32 格 */
export const PARK_SIZE = 32;

/** 入口範圍（地格座標，含端點）。位於南側土地邊緣中央。 */
export interface EntranceArea {
  readonly x0: number;
  readonly x1: number;
  readonly z0: number;
  readonly z1: number;
  /** 入口面向的土地邊 */
  readonly side: 'south';
}

export interface ParkLayout {
  readonly map: GridMap;
  readonly entrance: EntranceArea;
}

export function createInitialPark(): ParkLayout {
  const map = new GridMap(PARK_SIZE, PARK_SIZE);
  const half = PARK_SIZE / 2;
  const entrance: EntranceArea = { x0: half - 2, x1: half + 1, z0: PARK_SIZE - 2, z1: PARK_SIZE - 1, side: 'south' };
  for (let z = entrance.z0; z <= entrance.z1; z++) {
    for (let x = entrance.x0; x <= entrance.x1; x++) {
      map.setKind(x, z, 'entrance', false);
    }
  }
  return { map, entrance };
}
