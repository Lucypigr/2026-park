/**
 * 建造清單（MVP 暫定數值，集中於此以便平衡調整）。
 *
 * 設施資料與 3D 模型分離：`model` 僅為模型鍵值，由 world/facilities 對應到實際模型，
 * 遊戲邏輯只使用此處的資料（費用、占地、出入口）。
 *
 * 占地座標：旋轉 0 時寬 w 沿 +X（東）、深 d 沿 +Z（南），設施正面朝南。
 * 出入口以占地內的本地格 (x, z) 與朝外方向 dir 表示；實際需要連接道路的是 dir 方向上的相鄰格。
 */

export type FacilityCategory = 'path' | 'ride' | 'food' | 'service' | 'scenery';

export const CATEGORY_ORDER: readonly FacilityCategory[] = ['path', 'ride', 'food', 'service', 'scenery'];

export const CATEGORY_LABELS: Record<FacilityCategory, string> = {
  path: '道路',
  ride: '遊樂設施',
  food: '餐飲',
  service: '服務設施',
  scenery: '景觀裝飾',
};

/** 方向：0 北(-Z)、1 東(+X)、2 南(+Z)、3 西(-X) */
export type Dir = 0 | 1 | 2 | 3;
export const DIR_N: Dir = 0;
export const DIR_E: Dir = 1;
export const DIR_S: Dir = 2;
export const DIR_W: Dir = 3;

export interface AccessPoint {
  /** entrance：遊客進入處（判斷連通）；exit：未來 M04 排隊／出口使用 */
  readonly kind: 'entrance' | 'exit';
  readonly x: number;
  readonly z: number;
  readonly dir: Dir;
}

export interface FacilityDef {
  readonly id: string;
  readonly name: string;
  readonly category: FacilityCategory;
  readonly cost: number;
  readonly size: { readonly w: number; readonly d: number };
  /** 模型鍵值（world/facilities 的模型登錄表） */
  readonly model: string;
  readonly access: readonly AccessPoint[];
  /** 道路：可連續鋪設、參與連通判斷 */
  readonly isPath?: boolean;
  /** M07：園區設備（遊客不會把它當成目的地參觀）：垃圾桶、員工休息室 */
  readonly role?: 'trash-bin' | 'staff-room';
}

/** 拆除時退還原始建造費用的比例 */
export const DEMOLISH_REFUND_RATE = 0.5;

export const FACILITIES: readonly FacilityDef[] = [
  { id: 'stone-path', name: '石板道路', category: 'path', cost: 50, size: { w: 1, d: 1 }, model: 'path', access: [], isPath: true },
  {
    id: 'carousel', name: '旋轉木馬', category: 'ride', cost: 6000, size: { w: 4, d: 4 }, model: 'carousel',
    access: [{ kind: 'entrance', x: 1, z: 3, dir: DIR_S }, { kind: 'exit', x: 2, z: 3, dir: DIR_S }],
  },
  {
    id: 'ferris-wheel', name: '摩天輪', category: 'ride', cost: 12000, size: { w: 5, d: 3 }, model: 'ferris-wheel',
    access: [{ kind: 'entrance', x: 1, z: 2, dir: DIR_S }, { kind: 'exit', x: 3, z: 2, dir: DIR_S }],
  },
  {
    id: 'pirate-ship', name: '海盜船', category: 'ride', cost: 9000, size: { w: 5, d: 3 }, model: 'pirate-ship',
    access: [{ kind: 'entrance', x: 1, z: 2, dir: DIR_S }, { kind: 'exit', x: 3, z: 2, dir: DIR_S }],
  },
  {
    id: 'burger-shop', name: '漢堡店', category: 'food', cost: 2500, size: { w: 2, d: 2 }, model: 'burger-shop',
    access: [{ kind: 'entrance', x: 0, z: 1, dir: DIR_S }],
  },
  {
    id: 'drink-shop', name: '飲料店', category: 'food', cost: 1500, size: { w: 2, d: 2 }, model: 'drink-shop',
    access: [{ kind: 'entrance', x: 0, z: 1, dir: DIR_S }],
  },
  {
    id: 'restroom', name: '公共廁所', category: 'service', cost: 1000, size: { w: 2, d: 2 }, model: 'restroom',
    access: [{ kind: 'entrance', x: 0, z: 1, dir: DIR_S }],
  },
  {
    id: 'bench', name: '休息長椅', category: 'service', cost: 100, size: { w: 2, d: 1 }, model: 'bench',
    access: [{ kind: 'entrance', x: 0, z: 0, dir: DIR_S }],
  },
  {
    id: 'trash-bin', name: '垃圾桶', category: 'service', cost: 75, size: { w: 1, d: 1 }, model: 'trash-bin', role: 'trash-bin',
    access: [{ kind: 'entrance', x: 0, z: 0, dir: DIR_S }],
  },
  {
    id: 'staff-room', name: '員工休息室', category: 'service', cost: 1200, size: { w: 2, d: 2 }, model: 'staff-room', role: 'staff-room',
    access: [{ kind: 'entrance', x: 0, z: 1, dir: DIR_S }],
  },
  { id: 'park-tree', name: '景觀樹', category: 'scenery', cost: 150, size: { w: 1, d: 1 }, model: 'park-tree', access: [] },
];

const BY_ID = new Map(FACILITIES.map((f) => [f.id, f]));

export function getFacility(id: string): FacilityDef {
  const def = BY_ID.get(id);
  if (!def) throw new Error(`Unknown facility: ${id}`);
  return def;
}

export function facilitiesIn(category: FacilityCategory): FacilityDef[] {
  return FACILITIES.filter((f) => f.category === category);
}

/** 遊客可參觀／使用的設施（有入口，且不是垃圾桶、員工休息室等園區設備） */
export function isVisitable(def: FacilityDef): boolean {
  return needsPathAccess(def) && !def.role;
}

/** 需要連接道路的設施（有入口） */
export function needsPathAccess(def: FacilityDef): boolean {
  return !def.isPath && def.access.some((a) => a.kind === 'entrance');
}
