import { mulberry32 } from '../art/noise';

/**
 * 園區外圍景觀的配置資料（純資料，與模型分離）。
 * 外圍僅作裝飾，不屬於可建造土地。
 * M08-C：沙盤涵蓋整個最大地圖範圍（含尚未購買的土地）再加上外圍邊界；
 * 未購買土地上的樹木在購買後隱藏（由 LandView 依擁有狀態決定），不影響遊戲資料。
 */
export interface TreePlacement {
  x: number;
  z: number;
  height: number;
  kind: 'broadleaf' | 'conifer';
  variant: number;
  rot: number;
  tint: number;
}

export interface BushPlacement {
  x: number;
  z: number;
  scale: number;
  rot: number;
  tint: number;
}

/** 世界座標矩形 */
export interface WorldRect {
  readonly x0: number;
  readonly z0: number;
  readonly x1: number;
  readonly z1: number;
}

export interface SceneryLayout {
  /** 沙盤（含外圍景觀）範圍 */
  diorama: WorldRect;
  /** 最大地圖範圍 */
  mapRect: WorldRect;
  /** 原有（初始）園區範圍 */
  initial: WorldRect;
  /** 園區南緣（入口所在邊）的世界 z */
  southZ: number;
  /** 外部道路 z 範圍 */
  road: { z0: number; z1: number };
  /** 入口廣場 */
  plaza: { x0: number; x1: number; z0: number; z1: number };
  trees: TreePlacement[];
  /** 道路南側綠帶灌木（固定） */
  bushes: BushPlacement[];
}

/** 沙盤在最大地圖外留的邊界寬度 */
export const DIORAMA_MARGIN = 8;

export function createSceneryLayout(mapRect: WorldRect, initial: WorldRect, seed = 2026): SceneryLayout {
  const m = DIORAMA_MARGIN;
  const diorama: WorldRect = { x0: mapRect.x0 - m, z0: mapRect.z0 - m, x1: mapRect.x1 + m, z1: mapRect.z1 + m };
  const southZ = mapRect.z1;
  const road = { z0: southZ + 3.6, z1: southZ + 6.4 };
  const plaza = { x0: -6.5, x1: 6.5, z0: southZ + 0.25, z1: road.z0 };
  const rnd = mulberry32(seed);
  const edge = 0.7;
  const keepOut = 1.1;

  const blocked = (x: number, z: number, pad: number) => {
    // 原有園區（永遠擁有）與圍籬外側一圈
    if (x > initial.x0 - keepOut - pad && x < initial.x1 + keepOut + pad && z > initial.z0 - keepOut - pad && z < initial.z1 + keepOut + pad) return true;
    // 南側圍籬外一圈（入口側固定為土地邊界）
    if (z > southZ - 0.2 - pad && z < southZ + keepOut + pad) return true;
    if (z > road.z0 - 0.6 - pad && z < road.z1 + 0.6 + pad) return true;
    if (z > southZ - 1 && Math.abs(x) < plaza.x1 + 1.2 + pad) return true;
    return false;
  };
  const inMap = (x: number, z: number) => x > mapRect.x0 && x < mapRect.x1 && z > mapRect.z0 && z < mapRect.z1;

  const trees: TreePlacement[] = [];
  const addTrees = (target: number, inside: boolean) => {
    let attempts = 0;
    const start = trees.length;
    while (trees.length - start < target && attempts < target * 80) {
      attempts++;
      const x = diorama.x0 + edge + rnd() * (diorama.x1 - diorama.x0 - edge * 2);
      const z = diorama.z0 + edge + rnd() * (diorama.z1 - diorama.z0 - edge * 2);
      if (inMap(x, z) !== inside || blocked(x, z, 0.4)) continue;
      const minD = inside ? 1.9 + rnd() * 1.2 : 1.25 + rnd() * 0.5;
      if (trees.some((t) => Math.hypot(t.x - x, t.z - z) < minD)) continue;
      const conifer = rnd() < 0.28;
      trees.push({
        x,
        z,
        height: conifer ? 2.6 + rnd() * 1.6 : 2.0 + rnd() * 1.5,
        kind: conifer ? 'conifer' : 'broadleaf',
        variant: Math.floor(rnd() * 3),
        rot: rnd() * Math.PI * 2,
        tint: 0.86 + rnd() * 0.24,
      });
    }
  };
  // 最大地圖外的外圍樹林（較密）與未購買土地上的零星樹叢（購買後移除）
  // 數量依面積調整（M08-C 64×64 為外圍 150／內部 120；M11 96×96 維持相同密度）
  const mapArea = (mapRect.x1 - mapRect.x0) * (mapRect.z1 - mapRect.z0);
  const initArea = (initial.x1 - initial.x0) * (initial.z1 - initial.z0);
  const perim = (mapRect.x1 - mapRect.x0 + mapRect.z1 - mapRect.z0) * 2;
  addTrees(Math.round((150 * perim) / 256), false);
  addTrees(Math.round((120 * (mapArea - initArea)) / 3072), true);

  const bushes: BushPlacement[] = [];
  // 道路南側綠帶灌木
  const nBush = Math.round((40 * (diorama.x1 - diorama.x0)) / 80);
  for (let i = 0; i < nBush; i++) {
    const x = diorama.x0 + edge + rnd() * (diorama.x1 - diorama.x0 - edge * 2);
    const z = road.z1 + 0.6 + rnd() * (diorama.z1 - road.z1 - 1.1);
    bushes.push({ x, z, scale: 0.3 + rnd() * 0.3, rot: rnd() * 6.28, tint: 0.8 + rnd() * 0.25 });
  }
  return { diorama, mapRect, initial, southZ, road, plaza, trees, bushes };
}
