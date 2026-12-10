import type { NeedKey } from '../guests/needsConfig';

/**
 * M06 商店與服務設施的集中設定（初始平衡數值）。以建造資料的設施 id 為鍵。
 *  - 漢堡店／飲料店：付費商品（售價可調 $0–100，預設售價也是價格接受程度的參考價格）。
 *  - 公共廁所／休息長椅：免費。
 * 本階段不含庫存、補貨、商品種類與故障；廁所清潔度與清潔人員見 `staff/`（M07-A）。
 */

export type ServiceKind = 'food' | 'restroom' | 'bench';

export interface ServiceSpec {
  readonly kind: ServiceKind;
  /** 恢復的需求與恢復量 */
  readonly need: NeedKey;
  readonly restore: number;
  /** 預設售價（免費設施為 0） */
  readonly price: number;
  /** 每份商品成本（成功交易時扣除；免費設施為 0） */
  readonly unitCost: number;
  /** 服務／使用時間（模擬秒） */
  readonly duration: number;
  /** 同時服務人數 */
  readonly capacity: number;
  /** 排隊上限（長椅不排隊：座位滿時另選） */
  readonly queueMax: number;
  /** 使用中的行為說明（遊客資訊顯示） */
  readonly action: string;
  /** 成功後的想法 */
  readonly thought: string;
  /** 商品名稱（價格過高時的想法） */
  readonly item: string;
}

export const SERVICE_SPECS: Readonly<Record<string, ServiceSpec>> = {
  'burger-shop': { kind: 'food', need: 'hunger', restore: 60, price: 12, unitCost: 4, duration: 3, capacity: 1, queueMax: 6, action: '購買漢堡', thought: '漢堡很好吃', item: '食物' },
  'drink-shop': { kind: 'food', need: 'hydration', restore: 60, price: 8, unitCost: 2, duration: 2, capacity: 1, queueMax: 6, action: '購買飲料', thought: '飲料很解渴', item: '飲料' },
  restroom: { kind: 'restroom', need: 'bladder', restore: 80, price: 0, unitCost: 0, duration: 4, capacity: 2, queueMax: 6, action: '使用廁所', thought: '舒服多了', item: '廁所' },
  bench: { kind: 'bench', need: 'energy', restore: 40, price: 0, unitCost: 0, duration: 5, capacity: 2, queueMax: 0, action: '坐著休息', thought: '休息一下真好', item: '長椅' },
};

export interface ServiceRules {
  /** 排隊最多等待秒數，超過即離開隊伍並重新選擇 */
  readonly queueTimeout: number;
  /** 離開隊伍（滿員／逾時）後，多久內不再選擇同一設施 */
  readonly avoidCooldown: number;
  /** 在設施內走動的速度倍率（相對遊客步行速度） */
  readonly walkFactor: number;
}

export const DEFAULT_SERVICE_RULES: ServiceRules = {
  queueTimeout: 30,
  avoidCooldown: 30,
  walkFactor: 0.8,
};

export const isServiceDef = (defId: string): boolean => defId in SERVICE_SPECS;

/** 營運狀態 */
export type ServiceStatus = 'closed' | 'disconnected' | 'idle' | 'busy' | 'cleaning';

export const SERVICE_STATUS_LABELS: Record<ServiceStatus, string> = {
  closed: '停止營運',
  disconnected: '未連接道路',
  idle: '等待顧客',
  busy: '服務中',
  cleaning: '清潔中（暫停使用）',
};
