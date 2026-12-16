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

/** M10：遊樂設施的建造選單分組（遊戲邏輯仍以 category 'ride' 判斷） */
export type RideGroup = 'family' | 'gentle' | 'thrill' | 'coaster';
export const RIDE_GROUP_ORDER: readonly RideGroup[] = ['family', 'gentle', 'thrill', 'coaster'];
export const RIDE_GROUP_LABELS: Record<RideGroup, string> = {
  family: '家庭遊樂設施',
  gentle: '休閒觀景設施',
  thrill: '刺激遊樂設施',
  coaster: '雲霄飛車',
};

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
  /** M11：專用排隊道路（隸屬一座遊樂設施；不是公共道路，一般遊客與員工不會通行） */
  readonly queue?: boolean;
  /** M07：園區設備（遊客不會把它當成目的地參觀）：垃圾桶、員工休息室 */
  readonly role?: 'trash-bin' | 'staff-room';
  /** M10：遊樂設施分組與解鎖所需的歷史最高園區等級（未設定為 Lv.1） */
  readonly group?: RideGroup;
  readonly minLevel?: number;
}

/** 拆除時退還原始建造費用的比例 */
export const DEMOLISH_REFUND_RATE = 0.5;

export const FACILITIES: readonly FacilityDef[] = [
  { id: 'stone-path', name: '石板道路', category: 'path', cost: 50, size: { w: 1, d: 1 }, model: 'path', access: [], isPath: true },
  { id: 'queue-path', name: '專用排隊道路', category: 'path', cost: 75, size: { w: 1, d: 1 }, model: 'queue-path', access: [], queue: true },
  {
    id: 'carousel', name: '旋轉木馬', category: 'ride', group: 'family', minLevel: 1, cost: 6000, size: { w: 4, d: 4 }, model: 'carousel',
    access: [{ kind: 'entrance', x: 1, z: 3, dir: DIR_S }, { kind: 'exit', x: 2, z: 3, dir: DIR_S }],
  },
  {
    id: 'ferris-wheel', name: '摩天輪', category: 'ride', group: 'gentle', minLevel: 1, cost: 12000, size: { w: 5, d: 3 }, model: 'ferris-wheel',
    access: [{ kind: 'entrance', x: 1, z: 2, dir: DIR_S }, { kind: 'exit', x: 3, z: 2, dir: DIR_S }],
  },
  {
    id: 'pirate-ship', name: '海盜船', category: 'ride', group: 'thrill', minLevel: 1, cost: 9000, size: { w: 5, d: 3 }, model: 'pirate-ship',
    access: [{ kind: 'entrance', x: 1, z: 2, dir: DIR_S }, { kind: 'exit', x: 3, z: 2, dir: DIR_S }],
  },
  // —— M10 新增遊樂設施（數值見 rides/rideConfig.ts；解鎖等級依歷史最高園區等級） ——
  { id: 'coffee-cups', name: '旋轉咖啡杯', category: 'ride', group: 'family', minLevel: 1, cost: 3500, size: { w: 3, d: 3 }, model: 'coffee-cups', access: [{ kind: 'entrance', x: 0, z: 2, dir: DIR_S }, { kind: 'exit', x: 2, z: 2, dir: DIR_S }] },
  { id: 'bumper-cars', name: '碰碰車', category: 'ride', group: 'family', minLevel: 1, cost: 7000, size: { w: 4, d: 4 }, model: 'bumper-cars', access: [{ kind: 'entrance', x: 0, z: 3, dir: DIR_S }, { kind: 'exit', x: 3, z: 3, dir: DIR_S }] },
  { id: 'swing-chairs', name: '旋轉飛椅', category: 'ride', group: 'family', minLevel: 2, cost: 8500, size: { w: 4, d: 4 }, model: 'swing-chairs', access: [{ kind: 'entrance', x: 0, z: 3, dir: DIR_S }, { kind: 'exit', x: 3, z: 3, dir: DIR_S }] },
  { id: 'observation-tower', name: '高空觀景塔', category: 'ride', group: 'gentle', minLevel: 2, cost: 10000, size: { w: 3, d: 3 }, model: 'observation-tower', access: [{ kind: 'entrance', x: 0, z: 2, dir: DIR_S }, { kind: 'exit', x: 2, z: 2, dir: DIR_S }] },
  { id: 'drop-tower', name: '自由落體塔', category: 'ride', group: 'thrill', minLevel: 3, cost: 16000, size: { w: 3, d: 3 }, model: 'drop-tower', access: [{ kind: 'entrance', x: 0, z: 2, dir: DIR_S }, { kind: 'exit', x: 2, z: 2, dir: DIR_S }] },
  { id: 'magic-carpet', name: '魔毯飛船', category: 'ride', group: 'thrill', minLevel: 2, cost: 11000, size: { w: 4, d: 4 }, model: 'magic-carpet', access: [{ kind: 'entrance', x: 0, z: 3, dir: DIR_S }, { kind: 'exit', x: 3, z: 3, dir: DIR_S }] },
  { id: 'extreme-flipper', name: '極限翻轉機', category: 'ride', group: 'thrill', minLevel: 3, cost: 18000, size: { w: 4, d: 4 }, model: 'extreme-flipper', access: [{ kind: 'entrance', x: 0, z: 3, dir: DIR_S }, { kind: 'exit', x: 3, z: 3, dir: DIR_S }] },
  { id: 'octopus', name: '章魚旋轉機', category: 'ride', group: 'thrill', minLevel: 2, cost: 9500, size: { w: 4, d: 4 }, model: 'octopus', access: [{ kind: 'entrance', x: 0, z: 3, dir: DIR_S }, { kind: 'exit', x: 3, z: 3, dir: DIR_S }] },
  // —— M10 雲霄飛車（共用軌道架構；固定原創藍圖見 rides/coaster/blueprints） ——
  { id: 'family-coaster', name: '家庭迷你雲霄飛車', category: 'ride', group: 'coaster', minLevel: 1, cost: 12000, size: { w: 7, d: 6 }, model: 'family-coaster', access: [{ kind: 'entrance', x: 0, z: 5, dir: DIR_S }, { kind: 'exit', x: 6, z: 5, dir: DIR_S }] },
  { id: 'wooden-coaster', name: '木製雲霄飛車', category: 'ride', group: 'coaster', minLevel: 2, cost: 26000, size: { w: 10, d: 8 }, model: 'wooden-coaster', access: [{ kind: 'entrance', x: 0, z: 7, dir: DIR_S }, { kind: 'exit', x: 9, z: 7, dir: DIR_S }] },
  { id: 'steel-coaster', name: '鋼製環形雲霄飛車', category: 'ride', group: 'coaster', minLevel: 3, cost: 38000, size: { w: 12, d: 10 }, model: 'steel-coaster', access: [{ kind: 'entrance', x: 0, z: 9, dir: DIR_S }, { kind: 'exit', x: 11, z: 9, dir: DIR_S }] },
  { id: 'launch-coaster', name: '高速彈射雲霄飛車', category: 'ride', group: 'coaster', minLevel: 4, cost: 55000, size: { w: 14, d: 10 }, model: 'launch-coaster', access: [{ kind: 'entrance', x: 0, z: 9, dir: DIR_S }, { kind: 'exit', x: 13, z: 9, dir: DIR_S }] },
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

/** M10：解鎖所需的歷史最高園區等級 */
export const unlockLevel = (def: FacilityDef): number => def.minLevel ?? 1;

/** 遊樂設施依建造選單分組 */
export function ridesInGroup(group: RideGroup): FacilityDef[] {
  return FACILITIES.filter((f) => f.category === 'ride' && f.group === group);
}

/** 遊客可參觀／使用的設施（有入口，且不是垃圾桶、員工休息室等園區設備） */
export function isVisitable(def: FacilityDef): boolean {
  return needsPathAccess(def) && !def.role;
}

/** 需要連接道路的設施（有入口） */
export function needsPathAccess(def: FacilityDef): boolean {
  return !def.isPath && def.access.some((a) => a.kind === 'entrance');
}
