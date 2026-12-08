import { mulberry32 } from '../art/noise';

/**
 * 園區外圍景觀的配置資料（純資料，與模型分離）。
 * 外圍僅作裝飾，不屬於可建造土地。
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

export interface SceneryLayout {
  /** 沙盤（含外圍景觀）半寬 */
  dioramaHalf: number;
  /** 園區土地半寬 */
  parkHalf: number;
  /** 外部道路 z 範圍 */
  road: { z0: number; z1: number };
  /** 入口廣場 */
  plaza: { x0: number; x1: number; z0: number; z1: number };
  trees: TreePlacement[];
  bushes: BushPlacement[];
}

export function createSceneryLayout(parkHalf: number, seed = 2026): SceneryLayout {
  const dioramaHalf = parkHalf + 8;
  const road = { z0: parkHalf + 3.6, z1: parkHalf + 6.4 };
  const plaza = { x0: -6.5, x1: 6.5, z0: parkHalf + 0.25, z1: road.z0 };
  const rnd = mulberry32(seed);
  const edge = dioramaHalf - 0.7;
  const keepOut = parkHalf + 1.1;

  const blocked = (x: number, z: number, pad: number) => {
    if (Math.abs(x) < keepOut + pad && Math.abs(z) < keepOut + pad) return true;
    if (z > road.z0 - 0.6 - pad && z < road.z1 + 0.6 + pad) return true;
    if (z > parkHalf - 1 && Math.abs(x) < plaza.x1 + 1.2 + pad) return true;
    return false;
  };

  const trees: TreePlacement[] = [];
  let attempts = 0;
  while (trees.length < 86 && attempts < 6000) {
    attempts++;
    const x = (rnd() * 2 - 1) * edge;
    const z = (rnd() * 2 - 1) * edge;
    if (blocked(x, z, 0.4)) continue;
    const minD = 1.25 + rnd() * 0.5;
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

  const bushes: BushPlacement[] = [];
  // 圍籬外側的灌木帶（避開入口）
  for (let i = 0; i < 70; i++) {
    const side = Math.floor(rnd() * 4);
    const t = (rnd() * 2 - 1) * (parkHalf - 0.5);
    const off = parkHalf + 0.55 + rnd() * 0.35;
    let x = 0;
    let z = 0;
    if (side === 0) [x, z] = [t, -off];
    else if (side === 1) [x, z] = [off, t];
    else if (side === 2) [x, z] = [-off, t];
    else [x, z] = [t, off];
    if (side === 3 && Math.abs(x) < plaza.x1 + 0.8) continue;
    bushes.push({ x, z, scale: 0.35 + rnd() * 0.25, rot: rnd() * 6.28, tint: 0.85 + rnd() * 0.25 });
  }
  // 道路南側綠帶灌木
  for (let i = 0; i < 26; i++) {
    const x = (rnd() * 2 - 1) * edge;
    const z = road.z1 + 0.6 + rnd() * (dioramaHalf - road.z1 - 1.1);
    bushes.push({ x, z, scale: 0.3 + rnd() * 0.3, rot: rnd() * 6.28, tint: 0.8 + rnd() * 0.25 });
  }
  return { dioramaHalf, parkHalf, road, plaza, trees, bushes };
}
