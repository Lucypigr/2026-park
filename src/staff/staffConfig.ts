/**
 * M07-A 員工、垃圾與清潔的集中設定（初始平衡數值，後續可統一調整）。
 * 本階段只有清潔人員；不含維修技師、設施故障、班表與員工疲勞。
 */

export type StaffKind = 'janitor';

export interface StaffKindSpec {
  readonly label: string;
  /** 每人每日薪資（結算前扣除一次，依開園時的員工名單） */
  readonly wage: number;
  /** 移動速度（格／模擬秒） */
  readonly speed: number;
}

export const STAFF_KINDS: Readonly<Record<StaffKind, StaffKindSpec>> = {
  janitor: { label: '清潔人員', wage: 100, speed: 1.8 },
};

export interface StaffRules {
  /** 每座員工休息室最多容納的員工數 */
  readonly roomCapacity: number;
  /** 清潔人員人數上限（M07-A 暫定） */
  readonly maxJanitors: number;
  /** 工作時間（模擬秒） */
  readonly litterTime: number;
  readonly binTime: number;
  readonly restroomTime: number;
  /** 待命／返回中重新尋找工作的間隔（模擬秒；不逐影格搜尋） */
  readonly decideInterval: number;
  /** 等待廁所內遊客用完的最長時間（防呆；超過即放棄並釋放任務） */
  readonly restroomWaitTimeout: number;
}

export const STAFF_RULES: StaffRules = {
  roomCapacity: 4,
  maxJanitors: 20,
  litterTime: 2,
  binTime: 4,
  restroomTime: 5,
  decideInterval: 1,
  restroomWaitTimeout: 40,
};

export interface CleaningRules {
  /** 成功購買漢堡或飲料後產生一單位垃圾的機率 */
  readonly litterChance: number;
  /** 垃圾桶容量（單位） */
  readonly binCapacity: number;
  /** 接近滿載的比例（清潔任務優先序 4） */
  readonly binNearFull: number;
  /** 遊客找垃圾桶的範圍（沿可行走道路的步數） */
  readonly binSearchSteps: number;
  /** 找不到垃圾桶時，再走幾格道路後丟在地上（最小～最大） */
  readonly dropAfterMin: number;
  readonly dropAfterMax: number;
  /** 公共廁所：每次使用降低的清潔度、產生清潔任務與嚴重髒污的門檻 */
  readonly restroomDirtPerUse: number;
  readonly restroomTaskBelow: number;
  readonly restroomSevereBelow: number;
  /** 嚴重髒污的廁所在有其他乾淨廁所可抵達時的選擇權重倍率 */
  readonly severeRestroomWeight: number;
  /** 園區清潔度：道路垃圾的半衰數量（每格道路的比例，最少 minLitterScale） */
  readonly litterScalePerRoad: number;
  readonly minLitterScale: number;
  /** 園區清潔度權重（缺少的項目不計入，重新分配權重） */
  readonly weightLitter: number;
  readonly weightBins: number;
  readonly weightRestrooms: number;
  /** 遊客感受：周圍（Chebyshev 半徑）垃圾數達門檻時扣分 */
  readonly litterRadius: number;
  readonly litterNoticeAt: number;
  readonly litterPenalty: number;
  /** 周圍有已滿垃圾桶 */
  readonly fullBinRadius: number;
  readonly fullBinPenalty: number;
  /** 使用髒污／嚴重髒污的廁所 */
  readonly dirtyRestroomPenalty: number;
  readonly severeRestroomPenalty: number;
  /** 乾淨的園區：附近沒有垃圾且園區清潔度達門檻時，小幅增加滿意度（有冷卻） */
  readonly cleanAbove: number;
  readonly cleanBonus: number;
  readonly cleanCooldown: number;
  /** 道路垃圾上限（防呆：超過時不再新增） */
  readonly maxLitter: number;
}

export const CLEANING_RULES: CleaningRules = {
  litterChance: 0.5,
  binCapacity: 20,
  binNearFull: 0.75,
  binSearchSteps: 3,
  dropAfterMin: 1,
  dropAfterMax: 4,
  restroomDirtPerUse: 5,
  restroomTaskBelow: 50,
  restroomSevereBelow: 20,
  severeRestroomWeight: 0.15,
  litterScalePerRoad: 0.1,
  minLitterScale: 4,
  weightLitter: 0.5,
  weightBins: 0.2,
  weightRestrooms: 0.3,
  litterRadius: 1,
  litterNoticeAt: 2,
  litterPenalty: 2,
  fullBinRadius: 2,
  fullBinPenalty: 1.5,
  dirtyRestroomPenalty: 2,
  severeRestroomPenalty: 5,
  cleanAbove: 85,
  cleanBonus: 1,
  cleanCooldown: 240,
  maxLitter: 2000,
};

/** 員工行為狀態 */
export type StaffState = 'idle' | 'walking' | 'cleaning' | 'emptying-bin' | 'cleaning-restroom' | 'returning';

export const STAFF_STATE_LABELS: Record<StaffState, string> = {
  idle: '待命',
  walking: '前往工作地點',
  cleaning: '清理垃圾',
  'emptying-bin': '清空垃圾桶',
  'cleaning-restroom': '清潔廁所',
  returning: '返回休息室',
};

/** 清潔任務種類與優先序（數字越小越優先） */
export type TaskKind = 'restroom' | 'bin' | 'litter';

export const TASK_LABELS: Record<TaskKind, string> = {
  restroom: '清潔公共廁所',
  bin: '清空垃圾桶',
  litter: '清理道路垃圾',
};

export const PRIORITY = {
  severeRestroom: 1,
  fullBin: 2,
  litter: 3,
  /** 接近滿載的垃圾桶與一般髒污（< 50）的廁所 */
  soon: 4,
} as const;
