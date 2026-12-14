/**
 * M10 四款雲霄飛車的固定藍圖（本專案原創路線；不取自任何既有遊戲或真實樂園的軌道資料）。
 *
 * 每份藍圖只是資料：依序相接的軌道段（類型、長度、轉向、高度變化、坡度、最大傾斜角）、列車與物理參數、車站位置。
 * 模型、列車、乘客、測試運轉與評分都由這份資料推導；可購買、預覽、旋轉與建造，
 * 未來的軌道編輯器輸出同樣格式即可沿用整套系統。
 *
 * 本地座標：占地中心為原點、+Z 為正面（入口側），單位為地格；車站沿 +X 方向行駛。
 */
import type { PhysicsSpec, TrainSpec } from './physics';
import type { TrackSegment, TrackStart } from './track';

export type CoasterModel = 'family-coaster' | 'wooden-coaster' | 'steel-coaster' | 'launch-coaster';
export const COASTER_MODELS: readonly CoasterModel[] = ['family-coaster', 'wooden-coaster', 'steel-coaster', 'launch-coaster'];
export const isCoasterModel = (m: string): m is CoasterModel => (COASTER_MODELS as readonly string[]).includes(m);

/** 外觀風格（模型用） */
export type CoasterStyle = 'family' | 'wooden' | 'steel' | 'launch';

export interface StationSpec {
  /** 軌道中心線的 z、車站段 x 範圍（列車停在其中）、軌道面高度 */
  readonly z: number;
  readonly x0: number;
  readonly x1: number;
  readonly railY: number;
  /** 登乘月台（軌道正面一側）的 z 範圍與頂面高度 */
  readonly platformZ0: number;
  readonly platformZ1: number;
  readonly platformY: number;
}

export interface CoasterBlueprint {
  /** 藍圖 id（存檔保存；未來編輯器的自訂藍圖使用其他 id） */
  readonly id: string;
  readonly model: CoasterModel;
  readonly name: string;
  readonly style: CoasterStyle;
  readonly size: { readonly w: number; readonly d: number };
  readonly segments: readonly TrackSegment[];
  readonly train: TrainSpec;
  readonly physics: PhysicsSpec;
  readonly station: StationSpec;
  /** 路線特色（介面說明） */
  readonly summary: string;
}

const S = (type: TrackSegment['type'], len: number, o: Omit<TrackSegment, 'type' | 'len'> = {}): TrackSegment => ({ type, len, ...o });

const BASE_PHYS = {
  liftAccel: 2.5,
  driveAccel: 1.6,
  launchSpeed: 0,
  launchAccel: 0,
  brakeDecel: 3.5,
  stopDecel: 1.2,
  friction: 0.02,
  drag: 0.02,
} as const;

/** 家庭迷你雲霄飛車：低矮、平緩、動力輪胎爬升、拋物線小山丘與傾斜彎，沒有翻轉 */
const FAMILY: CoasterBlueprint = {
  id: 'bp-family-meadow',
  model: 'family-coaster',
  name: '草原小火車',
  style: 'family',
  size: { w: 7, d: 6 },
  summary: '低矮平緩的入門路線：輪胎爬升、緩坡下滑、兩個小山丘與傾斜彎，沒有翻轉，兒童與家庭都能搭乘',
  station: { z: 1.2, x0: -1.6, x1: 1.9, railY: 0.25, platformZ0: 1.45, platformZ1: 1.9, platformY: 0.2 },
  train: { cars: 6, rows: 1, perRow: 2, carLength: 0.46, spacing: 0.52, seatY: 0.13, rowPitch: 0, seatGap: 0.18 },
  physics: { ...BASE_PHYS, liftSpeed: 1.1, stationSpeed: 1.1, poweredSpeed: 1.0, dispatchHold: 3, brakeSpeed: 1.2 },
  segments: [
    S('station', 3.5),
    S('powered', 0.5),
    S('powered', 1.0, { turn: 90 }),
    S('powered', 1.2, { rise: 0.3, grade: 0.5 }),
    S('powered', 1.0, { rise: 0.5, grade: 0.5 }),
    S('turn', 1.1, { turn: 90, rise: 0.25, grade: 0 }),
    S('drop', 1.5, { rise: -0.95, grade: -0.6 }),
    S('hill', 1.3, { grade: 0.4 }),
    S('hill', 1.2, { grade: -0.4 }),
    S('banked', 2.2, { turn: 90, rise: -0.1, grade: 0, bank: 25 }),
    S('brake', 1.3),
    S('turn', 1.4, { turn: 90 }),
    S('straight', 0.54),
  ],
};

/** 木製雲霄飛車：桁架支撐、鏈條爬升、大落差、連續空中時間山丘、高架傾斜迴轉（與低處軌道立體交叉） */
const WOODEN: CoasterBlueprint = {
  id: 'bp-wooden-timberline',
  model: 'wooden-coaster',
  name: '松林木軌',
  style: 'wooden',
  size: { w: 10, d: 8 },
  summary: '經典往返式木製路線：鏈條爬升後大落差、兩排空中時間山丘與高架傾斜迴轉',
  station: { z: 2.6, x0: -2.4, x1: 1.8, railY: 0.3, platformZ0: 2.88, platformZ1: 3.35, platformY: 0.24 },
  train: { cars: 5, rows: 2, perRow: 2, carLength: 0.7, spacing: 0.76, seatY: 0.14, rowPitch: 0.28, seatGap: 0.18 },
  physics: { ...BASE_PHYS, liftSpeed: 1.3, stationSpeed: 1.3, poweredSpeed: 1.3, dispatchHold: 4, brakeSpeed: 1.6 },
  segments: [
    S('station', 4.2),
    S('powered', 0.4),
    S('powered', 3.2, { turn: 90 }),
    S('powered', 2.6),
    S('powered', 2.4, { turn: 90 }),
    S('lift', 0.8, { rise: 0.25, grade: 0.7 }),
    S('lift', 2.6, { rise: 1.82, grade: 0.7 }),
    S('hill', 0.8, { rise: 0.25, grade: 0 }),
    S('banked', 3.0, { turn: 180, rise: -0.1, bank: 25 }),
    S('drop', 2.3, { rise: -1.9, grade: -0.8 }),
    S('hill', 2.0, { grade: 0.6 }),
    S('banked', 3.4, { turn: -180, rise: 1.0, grade: 0, bank: 55 }),
    S('drop', 1.6, { rise: -1.27, grade: -0.5 }),
    S('hill', 1.5, { rise: 0.3, grade: 0 }),
    S('hill', 1.5, { rise: -0.3, grade: 0 }),
    S('brake', 0.8),
    S('turn', 2.4, { turn: 90 }),
    S('straight', 0.24),
    S('turn', 2.4, { turn: 90 }),
    S('straight', 0.22),
  ],
};

/** 鋼製環形雲霄飛車：雙軌鋼軌、陡升坡、垂直迴環、傾斜轉彎、回站前煞車 */
const STEEL: CoasterBlueprint = {
  id: 'bp-steel-aurora',
  model: 'steel-coaster',
  name: '極光迴環',
  style: 'steel',
  size: { w: 12, d: 10 },
  summary: '鋼製雙軌路線：高鏈條爬升、陡降後進入垂直迴環，再經傾斜轉彎與空中時間山丘，回站前煞車',
  station: { z: 3.3, x0: -3.0, x1: 2.1, railY: 0.32, platformZ0: 3.58, platformZ1: 4.05, platformY: 0.26 },
  train: { cars: 6, rows: 2, perRow: 2, carLength: 0.7, spacing: 0.76, seatY: 0.14, rowPitch: 0.28, seatGap: 0.18 },
  physics: { ...BASE_PHYS, liftSpeed: 1.5, stationSpeed: 1.4, poweredSpeed: 1.4, dispatchHold: 4, brakeSpeed: 1.7 },
  segments: [
    S('station', 5.1),
    S('powered', 0.5),
    S('powered', 3.6, { turn: 90 }),
    S('lift', 0.8, { rise: 0.3, grade: 0.8 }),
    S('lift', 2.4, { rise: 1.92, grade: 0.8 }),
    S('hill', 0.8, { rise: 0.3, grade: 0 }),
    S('turn', 2.0, { turn: 90, rise: 0.05, bank: 15 }),
    S('drop', 2.4, { rise: -2.25, grade: -0.9 }),
    S('straight', 2.4, { rise: -0.3, grade: 0 }),
    S('loop', 0, { loop: { rb: 1.6, rt: 0.55, shift: 0.8 } }),
    S('straight', 1.0),
    S('banked', 2.6, { turn: 90, bank: 60 }),
    S('banked', 2.6, { turn: 90, bank: 60 }),
    S('hill', 2.2, { rise: 1.0, grade: 0 }),
    S('hill', 2.2, { rise: -1.0, grade: 0 }),
    S('banked', 3.4, { turn: -180, bank: 60 }),
    S('straight', 2.2),
    S('brake', 2.0),
    S('turn', 4.4, { turn: 180 }),
    S('straight', 0.59),
  ],
};

/** 高速彈射雲霄飛車：線性馬達彈射、高空中時間山丘、高速傾斜轉彎、終點煞車 */
const LAUNCH: CoasterBlueprint = {
  id: 'bp-launch-comet',
  model: 'launch-coaster',
  name: '彗星彈射',
  style: 'launch',
  size: { w: 14, d: 10 },
  summary: '線性馬達彈射到高速，越過高聳的空中時間山丘，接連高速傾斜轉彎與波浪山丘，最後進入煞車段',
  station: { z: 3.3, x0: -3.5, x1: 1.6, railY: 0.32, platformZ0: 3.58, platformZ1: 4.05, platformY: 0.26 },
  train: { cars: 6, rows: 2, perRow: 2, carLength: 0.7, spacing: 0.76, seatY: 0.14, rowPitch: 0.28, seatGap: 0.18 },
  physics: { ...BASE_PHYS, liftSpeed: 1.4, stationSpeed: 1.4, poweredSpeed: 1.6, dispatchHold: 4, launchSpeed: 5.0, launchAccel: 3.6, brakeSpeed: 1.5, brakeDecel: 4 },
  segments: [
    S('station', 5.1),
    S('powered', 0.6),
    S('powered', 4.0, { turn: 90 }),
    S('powered', 2.4),
    S('powered', 3.6, { turn: 90 }),
    S('launch', 5.0),
    S('hill', 2.4, { rise: 0.9, grade: 1.2 }),
    S('hill', 2.3, { turn: 90, rise: 2.0, grade: 0, bank: 80 }),
    S('drop', 2.3, { turn: 90, rise: -1.7, grade: -1.1, bank: 80 }),
    S('drop', 1.6, { rise: -0.85, grade: -0.5 }),
    S('hill', 3.0, { grade: 0.5 }),
    S('hill', 2.4, { grade: -0.5 }),
    S('banked', 5.0, { turn: -180, rise: 0.6, bank: 70 }),
    S('hill', 2.2, { rise: -0.95, grade: 0.5 }),
    S('hill', 2.2, { rise: 0.1, grade: -0.3 }),
    S('brake', 2.0, { rise: -0.1 }),
    S('banked', 1.7, { turn: 90, bank: 25 }),
    S('banked', 1.7, { turn: 90, bank: 25 }),
    S('straight', 0.86),
  ],
};

export const BLUEPRINTS: Readonly<Record<CoasterModel, CoasterBlueprint>> = {
  'family-coaster': FAMILY,
  'wooden-coaster': WOODEN,
  'steel-coaster': STEEL,
  'launch-coaster': LAUNCH,
};

export const BLUEPRINT_IDS: readonly string[] = COASTER_MODELS.map((m) => BLUEPRINTS[m].id);

/** 藍圖起點：車站段起點、向東行駛 */
export function blueprintStart(bp: CoasterBlueprint): TrackStart {
  return { x: bp.station.x0, y: bp.station.railY, z: bp.station.z, heading: Math.PI / 2 };
}

export function blueprintById(id: string): CoasterBlueprint | null {
  return COASTER_MODELS.map((m) => BLUEPRINTS[m]).find((b) => b.id === id) ?? null;
}
