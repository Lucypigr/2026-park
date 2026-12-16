import type { TileCoord } from '../map/GridMap';
import { FACILITIES, getFacility, type FacilityDef } from './catalog';
import { nextRotation, originFromPointer, type Rotation } from './footprint';
import { fmtMoney, type ParkBuildings, type PathLinePlan, type PlaceCheck } from './ParkBuildings';

/**
 * 建造互動狀態機（不依賴 Three.js）。
 *
 * 流程：選擇設施 → 選擇土地（滑鼠移動／觸控點擊）→ 預覽 → 旋轉 → 確認。
 *  - 滑鼠：游標即時預覽，左鍵點擊＝在預覽位置確認建造。
 *  - 觸控：點擊只移動預覽位置，必須按「確認」才建造。
 *  - 道路：滑鼠按住拖曳連續鋪設；觸控點選起點與終點後確認。
 *  - 單純點選（未選擇建造項目）或移動鏡頭永遠不會建造。
 */

export type PointerKind = 'mouse' | 'touch';

export type ToolState =
  | { kind: 'none' }
  | { kind: 'place'; def: FacilityDef; rot: Rotation; pointer: TileCoord | null }
  | { kind: 'path'; def: FacilityDef; start: TileCoord | null; end: TileCoord | null; dragging: boolean; hint?: number | null }
  | { kind: 'move'; id: number; rot: Rotation; pointer: TileCoord | null }
  | { kind: 'inspect'; id: number; confirmDemolish: boolean };

export type Preview =
  | { kind: 'facility'; def: FacilityDef; x: number; z: number; rot: Rotation; check: PlaceCheck; movingId: number | null }
  | { kind: 'path'; def: FacilityDef; plan: PathLinePlan };

export interface Notice {
  readonly text: string;
  readonly tone: 'ok' | 'error' | 'info';
}

export class BuildController {
  private readonly buildings: ParkBuildings;
  private tool: ToolState = { kind: 'none' };
  private readonly listeners = new Set<() => void>();
  private lastNotice: Notice | null = null;
  private noticeTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(buildings: ParkBuildings) {
    this.buildings = buildings;
    // 資料變更（例如資金變化）後重新驗證預覽
    buildings.subscribe(() => {
      if (this.tool.kind === 'inspect' && !buildings.get(this.tool.id)) this.tool = { kind: 'none' };
      this.emit();
    });
  }

  get state(): Readonly<ToolState> {
    return this.tool;
  }

  get notice(): Notice | null {
    return this.lastNotice;
  }

  /** 是否處於會攔截地圖點擊的建造相關模式 */
  get isBuilding(): boolean {
    return this.tool.kind === 'place' || this.tool.kind === 'path' || this.tool.kind === 'move';
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** 外部狀態（如資金）改變時重新整理 */
  refresh(): void {
    this.emit();
  }

  private emit(): void {
    for (const l of this.listeners) l();
  }

  /** 由其他系統（例如遊客測試模式）顯示提示訊息 */
  announce(text: string, tone: Notice['tone'] = 'info'): void {
    this.notify(text, tone);
    this.emit();
  }

  private notify(text: string, tone: Notice['tone']): void {
    this.lastNotice = { text, tone };
    if (this.noticeTimer) clearTimeout(this.noticeTimer);
    this.noticeTimer = setTimeout(() => {
      this.lastNotice = null;
      this.noticeTimer = null;
      this.emit();
    }, 2600);
  }

  // —— 模式切換 ——

  selectFacility(id: string, hint: number | null = null): void {
    const def = getFacility(id);
    const keepPointer = this.tool.kind === 'place' ? this.tool.pointer : null;
    const keepRot = this.tool.kind === 'place' ? this.tool.rot : 0;
    this.lastNotice = null;
    this.tool = def.isPath || def.queue
      ? { kind: 'path', def, start: null, end: null, dragging: false, hint }
      : { kind: 'place', def, rot: keepRot, pointer: keepPointer };
    this.emit();
  }

  /** M11：為指定遊樂設施鋪設專用排隊道路（從設施入口外側開始拖曳） */
  buildQueueFor(rideId: number): void {
    const def = FACILITIES.find((d) => d.queue);
    if (!def || !this.buildings.get(rideId)) return;
    this.selectFacility(def.id, rideId);
    this.notify(`請從「${this.buildings.get(rideId)!.def.name}」入口外側開始拖曳鋪設排隊道路`, 'info');
    this.emit();
  }

  inspect(id: number): void {
    if (!this.buildings.get(id)) return;
    this.tool = { kind: 'inspect', id, confirmDemolish: false };
    this.emit();
  }

  /** 讀檔／新遊戲：結束所有建造操作並清除提示 */
  reset(): void {
    this.tool = { kind: 'none' };
    this.lastNotice = null;
    if (this.noticeTimer) clearTimeout(this.noticeTimer);
    this.noticeTimer = null;
    this.emit();
  }

  /** 取消目前操作；移動中取消會保留原位置 */
  cancel(): void {
    const t = this.tool;
    if (t.kind === 'inspect' && t.confirmDemolish) {
      this.tool = { ...t, confirmDemolish: false };
    } else if (t.kind === 'move') {
      this.tool = { kind: 'inspect', id: t.id, confirmDemolish: false };
      this.notify('已取消移動，設施保留在原位置', 'info');
    } else {
      this.tool = { kind: 'none' };
    }
    this.emit();
  }

  rotate(): void {
    const t = this.tool;
    if (t.kind === 'place' || t.kind === 'move') {
      t.rot = nextRotation(t.rot);
      this.emit();
    }
  }

  startMove(): void {
    const t = this.tool;
    if (t.kind !== 'inspect') return;
    const p = this.buildings.get(t.id);
    if (!p) return;
    if (this.blocked(t.id)) return;
    const s = p.def.size;
    // 指標預設在原占地中心，預覽與原位置重合
    const w = p.rot % 2 === 0 ? s.w : s.d;
    const d = p.rot % 2 === 0 ? s.d : s.w;
    this.tool = { kind: 'move', id: t.id, rot: p.rot, pointer: { x: p.x + Math.floor((w - 1) / 2), z: p.z + Math.floor((d - 1) / 2) } };
    this.emit();
  }

  requestDemolish(): void {
    const t = this.tool;
    if (t.kind !== 'inspect') return;
    if (this.blocked(t.id, 'remove')) return;
    this.tool = { ...t, confirmDemolish: true };
    this.emit();
  }

  /** 設施暫時無法移動／拆除（例如仍有遊客排隊或搭乘）：顯示原因 */
  private blocked(id: number, action: 'move' | 'remove' = 'move'): boolean {
    const why = this.buildings.lockReason(id, action);
    if (!why) return false;
    this.notify(why, 'error');
    this.emit();
    return true;
  }

  confirmDemolish(): void {
    const t = this.tool;
    if (t.kind !== 'inspect' || !t.confirmDemolish) return;
    const p = this.buildings.get(t.id);
    if (p) {
      const r = this.buildings.remove(t.id);
      if (r.ok) {
        this.tool = { kind: 'none' };
        this.notify(`已拆除${p.def.name}，退還 ${fmtMoney(r.refund)}`, 'ok');
      } else {
        this.tool = { ...t, confirmDemolish: false };
        this.notify(r.reason ?? '無法拆除', 'error');
      }
    } else this.tool = { kind: 'none' };
    this.emit();
  }

  // —— 指標輸入（由 Game 轉換為地格後呼叫） ——

  /** 滑鼠游標移動（觸控沒有 hover） */
  hover(tile: TileCoord | null): void {
    const t = this.tool;
    if (t.kind === 'place' || t.kind === 'move') {
      if (sameTile(t.pointer, tile)) return;
      if (tile) t.pointer = tile;
      this.emit();
    } else if (t.kind === 'path' && !t.dragging) {
      // 游標移出地圖時保留最後的預覽格（與設施放置一致）
      if (!tile || sameTile(t.start, tile)) return;
      // 滑鼠未按下時預覽單格
      t.start = tile;
      t.end = tile;
      this.emit();
    }
  }

  /** 點擊地格；回傳 true 表示已由建造系統處理 */
  tap(tile: TileCoord | null, pointer: PointerKind): boolean {
    const t = this.tool;
    if (t.kind === 'place' || t.kind === 'move') {
      if (!tile) return true;
      t.pointer = tile;
      if (pointer === 'mouse') this.confirm();
      else this.emit();
      return true;
    }
    if (t.kind === 'path') {
      if (!tile) return true;
      if (pointer === 'mouse') {
        t.start = tile;
        t.end = tile;
        this.confirm();
      } else if (!t.start) {
        t.start = tile;
        t.end = tile;
        this.emit();
      } else {
        t.end = tile;
        this.emit();
      }
      return true;
    }
    return false;
  }

  /** 滑鼠拖曳鋪路 */
  pathDragStart(tile: TileCoord | null): boolean {
    const t = this.tool;
    if (t.kind !== 'path' || !tile) return false;
    t.start = tile;
    t.end = tile;
    t.dragging = true;
    this.emit();
    return true;
  }

  pathDragMove(tile: TileCoord | null): void {
    const t = this.tool;
    if (t.kind !== 'path' || !t.dragging || !tile || sameTile(t.end, tile)) return;
    t.end = tile;
    this.emit();
  }

  pathDragEnd(cancelled: boolean): void {
    const t = this.tool;
    if (t.kind !== 'path' || !t.dragging) return;
    t.dragging = false;
    if (cancelled) {
      t.start = t.end;
      this.emit();
      return;
    }
    this.confirm();
  }

  // —— 預覽與確認 ——

  preview(): Preview | null {
    const t = this.tool;
    if (t.kind === 'place' && t.pointer) {
      const o = originFromPointer(t.def, t.rot, t.pointer.x, t.pointer.z);
      return { kind: 'facility', def: t.def, x: o.x, z: o.z, rot: t.rot, check: this.buildings.check(t.def, o.x, o.z, t.rot), movingId: null };
    }
    if (t.kind === 'move' && t.pointer) {
      const p = this.buildings.get(t.id);
      if (!p) return null;
      const o = originFromPointer(p.def, t.rot, t.pointer.x, t.pointer.z);
      const check = this.buildings.check(p.def, o.x, o.z, t.rot, { ignoreId: t.id, checkFunds: false });
      return { kind: 'facility', def: p.def, x: o.x, z: o.z, rot: t.rot, check, movingId: t.id };
    }
    if (t.kind === 'path' && t.start && t.end) {
      return { kind: 'path', def: t.def, plan: this.buildings.planPath(t.def, t.start, t.end, t.hint ?? null) };
    }
    return null;
  }

  /** 確認建造／移動／鋪路 */
  confirm(): boolean {
    const t = this.tool;
    if (t.kind === 'inspect') {
      if (t.confirmDemolish) this.confirmDemolish();
      return false;
    }
    const pv = this.preview();
    if (!pv) {
      this.notify('請先在地圖上選擇位置', 'info');
      this.emit();
      return false;
    }
    if (pv.kind === 'path' && t.kind === 'path') {
      const r = this.buildings.buildPath(pv.def, t.start!, t.end!, t.hint ?? null);
      const what = pv.def.queue ? '排隊道路' : '道路';
      if (r.ok) {
        const link = 'link' in r && typeof r.link === 'number' ? this.buildings.get(r.link) : undefined;
        this.notify(`已鋪設 ${r.built} 格${what}${link ? `（${link.def.name}）` : ''}，花費 ${fmtMoney(r.cost)}`, 'ok');
        if (link) t.hint = link.id;
      } else this.notify(r.reason ?? `無法鋪設${what}`, 'error');
      // 繼續鋪設：以終點作為下一段的起點
      const end = t.end;
      t.start = end;
      t.end = end;
      this.emit();
      return r.ok;
    }
    if (pv.kind !== 'facility') return false;
    if (!pv.check.ok) {
      this.notify(pv.check.reason ?? '無法建造', 'error');
      this.emit();
      return false;
    }
    if (t.kind === 'move') {
      // 移動期間有遊客進入設施：維持原位置並回到設施資訊
      const r = this.buildings.move(t.id, pv.x, pv.z, pv.rot);
      if (r.ok) {
        this.tool = { kind: 'inspect', id: t.id, confirmDemolish: false };
        this.notify('已移動設施', 'ok');
      } else {
        if (this.buildings.lockReason(t.id)) this.tool = { kind: 'inspect', id: t.id, confirmDemolish: false };
        this.notify(r.reason ?? '無法移動', 'error');
      }
      this.emit();
      return r.ok;
    }
    const r = this.buildings.place(pv.def, pv.x, pv.z, pv.rot);
    if (r.ok) this.notify(`已建造${pv.def.name}，花費 ${fmtMoney(pv.def.cost)}`, 'ok');
    else this.notify(r.reason, 'error');
    // 建造後維持同一設施，可繼續放置
    this.emit();
    return r.ok;
  }
}

function sameTile(a: TileCoord | null, b: TileCoord | null): boolean {
  return a === b || (!!a && !!b && a.x === b.x && a.z === b.z);
}
