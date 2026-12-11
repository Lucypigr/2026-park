import type { RideSpec } from './rideConfig';

/**
 * M08-B 設施升級與外觀（集中數值，資料驅動）。
 *  - 每座遊樂設施有三條獨立升級路線，每條最多兩階；第二階為「總效果」（不與第一階相加）。
 *  - 費用依設施原始建造價格（catalog cost）的比例；門檻依「歷史最高園區等級」（聲望下降不收回）。
 *  - 新增設施：只要在 RIDE_SPECS 有資料即可升級；個別設施可在 trackFor 覆寫數值。
 *  - 新增路線：在 UPGRADE_TRACKS／RIDE_UPGRADES 加一筆，並在 effectiveSpec 或對應系統套用效果。
 */

export type UpgradeTrack = 'speed' | 'structure' | 'comfort';
export const UPGRADE_TRACKS: readonly UpgradeTrack[] = ['speed', 'structure', 'comfort'];

export interface UpgradeTier {
  /** 費用＝設施原始建造價格 × costRate（四捨五入到整數） */
  readonly costRate: number;
  /** 需要的歷史最高園區等級 */
  readonly minLevel: number;
  /** 效果數值（總效果）：speed／structure 為減少比例（0.1＝10%），comfort 為每次完成搭乘額外滿意度 */
  readonly value: number;
}

export interface UpgradeTrackDef {
  readonly id: UpgradeTrack;
  readonly name: string;
  /** 簡短說明（介面） */
  readonly summary: string;
  readonly tiers: readonly UpgradeTier[];
}

export const RIDE_UPGRADES: Readonly<Record<UpgradeTrack, UpgradeTrackDef>> = {
  speed: {
    id: 'speed',
    name: '營運效率',
    summary: '縮短每輪運轉時間（登乘、下乘與排隊規則不變）',
    tiers: [
      { costRate: 0.2, minLevel: 2, value: 0.1 },
      { costRate: 0.35, minLevel: 3, value: 0.2 },
    ],
  },
  structure: {
    id: 'structure',
    name: '結構強化',
    summary: '減少每輪耐久消耗（保養與故障門檻不變）',
    tiers: [
      { costRate: 0.2, minLevel: 2, value: 0.2 },
      { costRate: 0.35, minLevel: 3, value: 0.35 },
    ],
  },
  comfort: {
    id: 'comfort',
    name: '乘坐舒適',
    summary: '每次完成搭乘額外增加滿意度（仍限制在 0–100）',
    tiers: [
      { costRate: 0.2, minLevel: 2, value: 2 },
      { costRate: 0.35, minLevel: 3, value: 4 },
    ],
  },
};

/** 每條路線的最高階 */
export const MAX_TIER = 2;

/** 每座設施的升級階級（0＝未升級） */
export type RideUpgrades = Record<UpgradeTrack, number>;

export const noUpgrades = (): RideUpgrades => ({ speed: 0, structure: 0, comfort: 0 });

/** 某路線第 tier 階（1 起算）的資料；不存在時 null */
export function tierOf(track: UpgradeTrack, tier: number): UpgradeTier | null {
  return RIDE_UPGRADES[track].tiers[tier - 1] ?? null;
}

/** 某路線目前階級的效果值（0 階為 0） */
export function trackValue(track: UpgradeTrack, tier: number): number {
  return tier > 0 ? (tierOf(track, tier)?.value ?? 0) : 0;
}

/** 第 tier 階的費用（設施原始建造價格 × 比例） */
export function upgradeCost(baseCost: number, track: UpgradeTrack, tier: number): number {
  const t = tierOf(track, tier);
  return t ? Math.round(baseCost * t.costRate) : 0;
}

const r3 = (n: number) => Math.round(n * 1000) / 1000;

/**
 * 升級後的實際營運數值（以原始 RideSpec 計算；不會累加）：
 *  運轉時間＝原始 ×（1−效率）、每輪耐久消耗＝原始 ×（1−強化）；其餘（容量、排隊上限、票價、營運成本、保養／維修費）不變。
 */
export function effectiveSpec(base: RideSpec, u: Readonly<RideUpgrades>): RideSpec {
  return {
    ...base,
    duration: r3(base.duration * (1 - trackValue('speed', u.speed))),
    wear: r3(base.wear * (1 - trackValue('structure', u.structure))),
  };
}

/** 每次完成搭乘的額外滿意度 */
export function comfortBonus(u: Readonly<RideUpgrades>): number {
  return trackValue('comfort', u.comfort);
}

/** 效果文字（介面） */
export function effectText(track: UpgradeTrack, tier: number): string {
  if (tier <= 0) return '無';
  const v = trackValue(track, tier);
  if (track === 'speed') return `運轉時間 −${Math.round(v * 100)}%`;
  if (track === 'structure') return `耐久消耗 −${Math.round(v * 100)}%`;
  return `完成搭乘滿意度 +${v}`;
}

// —— 外觀 ——

export type RideSkin = 'classic' | 'seaside' | 'steam';

export interface SkinDef {
  readonly id: RideSkin;
  readonly name: string;
  readonly summary: string;
  /** 需要的歷史最高園區等級 */
  readonly minLevel: number;
  /** 初次購買費用＝設施原始建造價格 × costRate（經典原版免費、預設擁有） */
  readonly costRate: number;
}

export const RIDE_SKINS: readonly SkinDef[] = [
  { id: 'classic', name: '經典原版', summary: '紅、奶油與青綠的經典遊樂園配色', minLevel: 1, costRate: 0 },
  { id: 'seaside', name: '海濱度假', summary: '藍白奶油色系、白漆木材、繩索與救生圈等海洋細節', minLevel: 2, costRate: 0.05 },
  { id: 'steam', name: '蒸氣工業', summary: '黃銅、深色金屬與深色木材，鉚釘、齒輪與管線裝飾', minLevel: 3, costRate: 0.08 },
];

export const SKIN_IDS: readonly RideSkin[] = RIDE_SKINS.map((s) => s.id);
export const DEFAULT_SKIN: RideSkin = 'classic';

export function skinDef(id: RideSkin): SkinDef {
  return RIDE_SKINS.find((s) => s.id === id) ?? RIDE_SKINS[0];
}

export const isSkin = (v: unknown): v is RideSkin => typeof v === 'string' && (SKIN_IDS as readonly string[]).includes(v);

export function skinCost(baseCost: number, skin: RideSkin): number {
  return Math.round(baseCost * skinDef(skin).costRate);
}
