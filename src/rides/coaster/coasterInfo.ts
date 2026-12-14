/**
 * M10 雲霄飛車面板資訊（純資料，介面與除錯介面共用）：藍圖、軌道統計、測試狀態、列車狀態。
 */
import type { Ride } from '../RideSystem';
import { buildCoaster } from './coaster';
import { trainSeats, type CoasterStats } from './physics';
import { SEG_LABELS, segTypeAt } from './track';

export type CoasterTestState = 'untested' | 'testing' | 'passed' | 'failed';

export const TEST_STATE_LABELS: Record<CoasterTestState, string> = {
  untested: '尚未測試',
  testing: '測試運轉中',
  passed: '測試通過',
  failed: '測試未通過',
};

export interface CoasterInfo {
  readonly blueprintId: string;
  readonly blueprint: string;
  readonly summary: string;
  /** 軌道段數與各類型段數（介面顯示主要元素） */
  readonly segments: number;
  readonly elements: readonly string[];
  /** 列車：節數、每節座位、總座位 */
  readonly cars: number;
  readonly seatsPerCar: number;
  readonly seats: number;
  readonly testState: CoasterTestState;
  readonly testLabel: string;
  /** 測試進度（0–1；未測試中為 null） */
  readonly testProgress: number | null;
  /** 最近一次測試的失敗原因 */
  readonly issues: readonly string[];
  /** 通過測試後的實測統計（未通過為 null） */
  readonly stats: CoasterStats | null;
  /** 列車目前狀態（繁體中文） */
  readonly train: string;
  /** 本輪預估運轉秒數（含出發檢查） */
  readonly runSeconds: number;
  /** 是否可以切換為搭乘視角（列車運轉或測試中） */
  readonly canRideView: boolean;
}

/** 列車目前所在的營運階段 */
export function trainStatus(r: Ride): string {
  const c = r.coaster;
  if (!c) return '—';
  switch (r.phase) {
    case 'idle':
      return '停在車站';
    case 'boarding':
      return '乘客登乘中';
    case 'unloading':
      return '乘客下車中';
    default: {
      const lap = r.phase === 'testing' ? buildCoaster(c.bp).lap : c.lap;
      if (r.timer < lap.hold) return r.phase === 'testing' ? '出發前檢查（空車測試）' : '出發前檢查安全壓桿';
      const path = buildCoaster(c.bp).path;
      const t = segTypeAt(path, r.anim);
      const prefix = r.phase === 'testing' ? '空車測試・' : '';
      if (t === 'station') return `${prefix}${r.anim < path.length / 2 ? '駛出車站' : '返回車站'}`;
      if (t === 'lift') return `${prefix}鏈條拉升`;
      if (t === 'launch') return `${prefix}彈射加速`;
      if (t === 'brake') return `${prefix}煞車減速`;
      if (t === 'powered') return `${prefix}輪胎推進`;
      return `${prefix}運轉中（${SEG_LABELS[t]}）`;
    }
  }
}

export function coasterInfo(r: Ride): CoasterInfo | null {
  const c = r.coaster;
  if (!c) return null;
  const bp = c.bp;
  const testState: CoasterTestState = r.phase === 'testing' ? 'testing' : c.tested ? 'passed' : c.result && !c.result.ok ? 'failed' : 'untested';
  const lap = buildCoaster(bp).lap;
  const kinds = new Set(bp.segments.map((s) => s.type));
  const order = ['lift', 'launch', 'drop', 'hill', 'banked', 'loop', 'turn', 'brake'] as const;
  return {
    blueprintId: bp.id,
    blueprint: bp.name,
    summary: bp.summary,
    segments: bp.segments.length,
    elements: order.filter((k) => kinds.has(k)).map((k) => SEG_LABELS[k]),
    cars: bp.train.cars,
    seatsPerCar: bp.train.rows * bp.train.perRow,
    seats: trainSeats(bp.train),
    testState,
    testLabel: TEST_STATE_LABELS[testState],
    testProgress: r.phase === 'testing' ? Math.min(1, r.timer / lap.duration) : null,
    issues: c.result?.issues ?? [],
    stats: c.tested ? (c.result?.stats ?? null) : null,
    train: trainStatus(r),
    runSeconds: Math.round(c.lap.duration),
    canRideView: r.phase === 'running' || r.phase === 'testing',
  };
}
