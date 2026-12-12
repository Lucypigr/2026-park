/**
 * M06 遊客需求與滿意度的集中設定（初始平衡數值，方便後續統一調整）。
 * 所有屬性 0–100，數值越高代表狀態越好。消耗與恢復都以模擬秒計算（與 FPS 無關）。
 */

export type NeedKey = 'hunger' | 'hydration' | 'bladder' | 'energy';

export const NEED_KEYS: readonly NeedKey[] = ['hunger', 'hydration', 'bladder', 'energy'];

export const NEED_LABELS: Record<NeedKey, string> = {
  hunger: '飽食度',
  hydration: '水分',
  bladder: '如廁舒適度',
  energy: '體力',
};

/** 滿意度變化的原因（負面原因用於每日報表的「主要不滿原因」） */
export type MoodReason =
  | 'ride'
  | 'service'
  | 'scenery'
  | 'hunger'
  | 'hydration'
  | 'bladder'
  | 'energy'
  | 'queue'
  | 'price'
  | 'missing'
  | 'stranded'
  // M07：環境清潔
  | 'clean'
  | 'litter'
  | 'bin-full'
  | 'dirty-restroom'
  // M09-B：暈眩
  | 'nausea';

export const MOOD_REASON_LABELS: Record<MoodReason, string> = {
  ride: '遊樂設施',
  service: '服務設施',
  scenery: '園區景觀',
  hunger: '肚子餓',
  hydration: '口渴',
  bladder: '想上廁所',
  energy: '疲累',
  queue: '排隊太久',
  price: '價格太高',
  missing: '找不到需要的設施',
  stranded: '道路不通受困',
  clean: '園區整潔',
  litter: '地上垃圾多',
  'bin-full': '垃圾桶滿了',
  'dirty-restroom': '廁所太髒',
  nausea: '頭暈不適',
};

export interface NeedsConfig {
  /** 入園時四種基本需求的範圍（個體差異，以固定種子亂數產生） */
  readonly initialMin: number;
  readonly initialMax: number;
  /** 初始滿意度 */
  readonly initialSatisfaction: number;
  /** 每模擬秒消耗（體力只在步行期間消耗） */
  readonly decay: Readonly<Record<NeedKey, number>>;
  /** 排隊（遊樂設施、商店、廁所）期間每模擬秒消耗的體力（M06-B 平衡：讓長椅在自然遊玩中有人使用） */
  readonly queueEnergyDecay: number;
  /** 完成一次遊樂設施搭乘：額外消耗體力、增加滿意度 */
  readonly rideEnergyCost: number;
  readonly rideSatisfaction: number;
  /** 成功滿足基本需求（購買、如廁、休息）增加的滿意度 */
  readonly serviceSatisfaction: number;
  /** 低於此值開始考量對應服務設施 */
  readonly considerBelow: number;
  /** 低於此值為迫切需求：優先前往能恢復的設施，持續過久會降低滿意度 */
  readonly urgentBelow: number;
  /** 體力使用獨立門檻（休息的需求較早出現）：低於 energyConsiderBelow 考慮長椅，低於 energyUrgentBelow 優先休息 */
  readonly energyConsiderBelow: number;
  readonly energyUrgentBelow: number;
  /** 選擇權重：遊樂設施基礎權重沿用 guestConfig.rideWeight；服務設施基礎權重與迫切倍率 */
  readonly serviceWeight: number;
  readonly urgentPriority: number;
  /** 距離衰減：權重 ÷ (1 + 道路距離／distanceScale) */
  readonly distanceScale: number;
  /** 需求、想法、景觀與負面影響的評估間隔（模擬秒；不在每個影格評估） */
  readonly evalInterval: number;
  /** 需求低於 urgentBelow 持續超過 lowGrace 秒後，每秒扣除的滿意度（每項需求分開計算） */
  readonly lowGrace: number;
  readonly lowPenaltyPerSecond: number;
  /** 遊樂設施排隊超過此秒數：扣除滿意度一次（冷卻期間不重複） */
  readonly queueLongAfter: number;
  readonly queuePenalty: number;
  /** 排隊逾時放棄 */
  readonly queueGiveUpPenalty: number;
  /** 價格超出接受程度且沒有其他合適選擇 */
  readonly pricePenalty: number;
  /** 需要的服務設施不存在或無法抵達 */
  readonly missingPenalty: number;
  /** 受困等待道路時每秒扣除 */
  readonly strandedPerSecond: number;
  /** 同一種負面事件的冷卻秒數（避免重複決策瞬間扣光） */
  readonly penaltyCooldown: number;
  /** 景觀：遊客所在格周圍 sceneryRadius 格內每棵樹每秒恢復，最多計入 sceneryMaxTrees 棵；每位遊客累計上限 */
  readonly sceneryRadius: number;
  readonly sceneryPerTree: number;
  readonly sceneryMaxTrees: number;
  readonly sceneryCap: number;
  /** 滿意度低於此值時，遊客在下一次決策時提早離園 */
  readonly earlyLeaveBelow: number;
  /** 想法紀錄保留筆數與同一想法的冷卻秒數 */
  readonly thoughtLimit: number;
  readonly thoughtCooldown: number;
}

export const DEFAULT_NEEDS_CONFIG: NeedsConfig = {
  initialMin: 75,
  initialMax: 100,
  initialSatisfaction: 70,
  decay: { hunger: 0.35, hydration: 0.5, bladder: 0.25, energy: 0.35 },
  queueEnergyDecay: 0.15,
  rideEnergyCost: 8,
  rideSatisfaction: 8,
  serviceSatisfaction: 5,
  considerBelow: 40,
  urgentBelow: 20,
  energyConsiderBelow: 55,
  energyUrgentBelow: 25,
  serviceWeight: 3,
  urgentPriority: 3,
  distanceScale: 20,
  evalInterval: 1,
  lowGrace: 10,
  lowPenaltyPerSecond: 0.25,
  queueLongAfter: 20,
  queuePenalty: 3,
  queueGiveUpPenalty: 4,
  pricePenalty: 3,
  missingPenalty: 3,
  strandedPerSecond: 0.3,
  penaltyCooldown: 45,
  sceneryRadius: 3,
  sceneryPerTree: 0.1,
  sceneryMaxTrees: 3,
  sceneryCap: 12,
  earlyLeaveBelow: 25,
  thoughtLimit: 5,
  thoughtCooldown: 30,
};

/** 需求偏低（considerBelow 以下）時的想法 */
export const NEED_LOW_THOUGHTS: Record<NeedKey, string> = {
  hunger: '肚子有點餓',
  hydration: '我有點口渴',
  bladder: '想上廁所',
  energy: '有點累了',
};

/** 需求迫切（urgentBelow 以下）時的想法 */
export const NEED_URGENT_THOUGHTS: Record<NeedKey, string> = {
  hunger: '好餓……',
  hydration: '好渴……',
  bladder: '快憋不住了',
  energy: '走不動了',
};

/** 找不到能恢復需求的設施 */
export const NEED_MISSING_THOUGHTS: Record<NeedKey, string> = {
  hunger: '找不到吃東西的地方',
  hydration: '找不到飲料店',
  bladder: '找不到廁所',
  energy: '找不到可以休息的長椅',
};

/** 遊客想法（近期重要事件） */
export interface Thought {
  readonly key: string;
  readonly text: string;
  readonly tone: 'good' | 'bad' | 'info';
  /** 模擬時間（秒） */
  readonly time: number;
}

/** 遊客心情狀態（純資料，可序列化） */
export interface GuestMood {
  /** 下一次評估倒數 */
  timer: number;
  /** 各種負面事件／想法的冷卻結束時間（key → 模擬秒） */
  readonly cooldown: Record<string, number>;
  /** 需求低於 urgentBelow 的開始時間（-1＝未低於） */
  readonly lowSince: Record<NeedKey, number>;
  /** 已顯示「偏低」想法的需求（恢復到 considerBelow 以上才重新提示） */
  readonly lowNoted: Record<NeedKey, boolean>;
  /** 景觀已提供的滿意度（上限 sceneryCap） */
  scenery: number;
  /** 各原因累計扣除的滿意度（正數） */
  readonly lost: Partial<Record<MoodReason, number>>;
}

/** 需求的考量門檻（低於此值會考慮對應服務設施） */
export function considerBelow(c: NeedsConfig, k: NeedKey): number {
  return k === 'energy' ? c.energyConsiderBelow : c.considerBelow;
}

/** 需求的迫切門檻（低於此值優先處理，持續過久降低滿意度） */
export function urgentBelow(c: NeedsConfig, k: NeedKey): number {
  return k === 'energy' ? c.energyUrgentBelow : c.urgentBelow;
}
