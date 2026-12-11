import { GridMap } from './GridMap';
import { LAND_RULES, LandOwnership, type LandRules } from './land';

/** 已確認規格：初始土地 32×32 格（地格 0..31，世界座標置中於原點） */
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
  /** M08-C：地塊擁有狀態（同時寫入 map 的 owned） */
  readonly land: LandOwnership;
}

/**
 * 建立地圖：最大範圍由土地規則決定（64×64，地格 x −16..47、z −32..31），
 * 地格 0 的西北角固定在世界 (−16, −16)，原有 32×32 土地與入口的世界位置不變。
 */
export function createInitialPark(rules: LandRules = LAND_RULES): ParkLayout {
  const map = new GridMap(rules.cols * rules.chunkSize, rules.rows * rules.chunkSize, 1, {
    x0: rules.x0,
    z0: rules.z0,
    originX: -PARK_SIZE / 2,
    originZ: -PARK_SIZE / 2,
  });
  const half = PARK_SIZE / 2;
  const entrance: EntranceArea = { x0: half - 2, x1: half + 1, z0: PARK_SIZE - 2, z1: PARK_SIZE - 1, side: 'south' };
  for (let z = entrance.z0; z <= entrance.z1; z++) {
    for (let x = entrance.x0; x <= entrance.x1; x++) {
      map.setKind(x, z, 'entrance', false);
    }
  }
  const land = new LandOwnership(map, rules);
  return { map, entrance, land };
}
