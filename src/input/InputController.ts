import * as THREE from 'three';
import type { CameraRig } from '../camera/CameraRig';

/**
 * 跨平台輸入：Pointer Events 統一處理滑鼠、觸控與觸控筆。
 *
 * PC：左鍵點擊選取（左鍵拖曳平移；道路工具時改為拖曳鋪設）、中鍵拖曳平移、右鍵拖曳旋轉、滾輪縮放、WASD/方向鍵平移、Q/E 旋轉。
 * 手機：單指點擊選取、單指拖曳平移、雙指縮放＋旋轉（含雙指平移）。
 *
 * 規則：
 *  - 移動超過門檻即視為拖曳，不再觸發點擊。
 *  - 一次觸控序列中只要出現過雙指，所有手指離開前都不會觸發點擊。
 *  - pointercancel、失去捕捉、視窗失焦、頁面隱藏時重設所有狀態。
 *  - 監聽器只掛在畫布上，因此 UI 上的操作不會傳到場景。
 */

/** 重新套用 viewport 設定，讓行動瀏覽器把頁面縮放恢復為 1 倍 */
function resetPageZoom(): void {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="viewport"]');
  if (!meta) return;
  // 內容必須實際改變瀏覽器才會重新套用，因此在兩個等價寫法間切換
  const base = 'width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover';
  meta.content = meta.content === base ? `${base}, minimum-scale=1` : base;
}

export interface InputCallbacks {
  onHover(ndc: THREE.Vector2 | null): void;
  onTap(ndc: THREE.Vector2, pointerType: 'mouse' | 'touch'): void;
  /**
   * 工具拖曳（例如滑鼠拖曳鋪設道路）。滑鼠左鍵拖曳開始時詢問；
   * 回傳 true 則此次拖曳交給工具處理而非平移鏡頭。觸控不使用工具拖曳。
   */
  toolDrag?: {
    start(ndc: THREE.Vector2): boolean;
    move(ndc: THREE.Vector2): void;
    end(cancelled: boolean): void;
  };
}

interface TrackedPointer {
  id: number;
  type: string;
  x: number;
  y: number;
  startX: number;
  startY: number;
  startTime: number;
}

type Mode = 'idle' | 'pending' | 'pan' | 'rotate' | 'multi' | 'tool';

const MOUSE_DRAG_THRESHOLD = 5;
const TOUCH_DRAG_THRESHOLD = 10;
const TAP_MAX_MS = 700;
const ROTATE_SPEED = 0.0075;
const PITCH_SPEED = 0.005;
const KEY_PAN_SPEED = 22; // 世界單位/秒（zoom = 1）
const KEY_ROTATE_SPEED = 1.6; // 弧度/秒

export class InputController {
  private readonly pointers = new Map<number, TrackedPointer>();
  private mode: Mode = 'idle';
  private mouseButton = -1;
  /** 本次觸控序列是否出現過多指操作 */
  private multiTouchUsed = false;
  private readonly grab = new THREE.Vector3();
  private hasGrab = false;
  private prevMid = new THREE.Vector2();
  private prevDist = 0;
  private prevAngle = 0;
  private readonly keys = new Set<string>();
  private readonly ndcA = new THREE.Vector2();
  private readonly ndcB = new THREE.Vector2();
  private readonly cleanup: (() => void)[] = [];
  private enabled = true;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly rig: CameraRig,
    private readonly cb: InputCallbacks,
  ) {
    const on = <K extends keyof HTMLElementEventMap>(
      el: HTMLElement | Window | Document,
      type: K | string,
      fn: (e: never) => void,
      opts?: AddEventListenerOptions,
    ) => {
      el.addEventListener(type, fn as EventListener, opts);
      this.cleanup.push(() => el.removeEventListener(type, fn as EventListener, opts));
    };
    on(canvas, 'pointerdown', (e: PointerEvent) => this.onDown(e));
    on(canvas, 'pointermove', (e: PointerEvent) => this.onMove(e));
    on(canvas, 'pointerup', (e: PointerEvent) => this.onUp(e, false));
    on(canvas, 'pointercancel', (e: PointerEvent) => this.onUp(e, true));
    on(canvas, 'lostpointercapture', (e: PointerEvent) => {
      if (this.pointers.has(e.pointerId)) this.onUp(e, true);
    });
    on(canvas, 'pointerleave', (e: PointerEvent) => {
      if (e.pointerType === 'mouse' && this.mode === 'idle') this.cb.onHover(null);
    });
    on(canvas, 'wheel', (e: WheelEvent) => this.onWheel(e), { passive: false });
    on(canvas, 'contextmenu', (e: Event) => e.preventDefault());
    // 避免中鍵自動捲動
    on(canvas, 'auxclick', (e: Event) => e.preventDefault());
    // —— 防止瀏覽器頁面縮放（iOS Safari 會忽略 viewport 的 user-scalable=no） ——
    // iOS Safari 手勢縮放
    for (const t of ['gesturestart', 'gesturechange', 'gestureend']) on(document, t, (e: Event) => e.preventDefault());
    // 畫布上的觸控一律由遊戲處理：阻止捲動、雙擊放大、捏合放大（Pointer Events 不受影響）
    const block = (e: TouchEvent) => {
      if (e.cancelable) e.preventDefault();
    };
    on(canvas, 'touchstart', block, { passive: false });
    on(canvas, 'touchmove', block, { passive: false });
    on(canvas, 'touchend', block, { passive: false });
    // 介面上（例如兩指落在面板上）也不允許捏合縮放頁面；單指仍可捲動清單
    on(
      document,
      'touchmove',
      (e: TouchEvent) => {
        if (e.touches.length > 1 && e.cancelable) e.preventDefault();
      },
      { passive: false },
    );
    on(document, 'dblclick', (e: Event) => e.preventDefault());
    // 萬一頁面仍被放大（例如系統手勢），立即恢復為 1 倍
    const vv = window.visualViewport;
    if (vv) on(vv as unknown as Window, 'resize', () => vv.scale > 1.01 && resetPageZoom());
    on(window, 'keydown', (e: KeyboardEvent) => this.onKey(e, true));
    on(window, 'keyup', (e: KeyboardEvent) => this.onKey(e, false));
    on(window, 'blur', () => this.reset());
    on(document, 'visibilitychange', () => {
      if (document.hidden) this.reset();
    });
  }

  setEnabled(v: boolean): void {
    this.enabled = v;
    if (!v) this.reset();
  }

  /** 取消所有進行中的操作 */
  reset(): void {
    if (this.mode === 'tool') this.cb.toolDrag?.end(true);
    for (const id of this.pointers.keys()) {
      if (this.canvas.hasPointerCapture?.(id)) this.canvas.releasePointerCapture(id);
    }
    this.pointers.clear();
    this.mode = 'idle';
    this.mouseButton = -1;
    this.multiTouchUsed = false;
    this.hasGrab = false;
    this.keys.clear();
    this.cb.onHover(null);
  }

  get activeMode(): Mode {
    return this.mode;
  }

  /** 每幀處理鍵盤持續平移／旋轉 */
  update(dt: number): void {
    if (!this.enabled || this.keys.size === 0) return;
    let right = 0;
    let fwd = 0;
    let rot = 0;
    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) fwd += 1;
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) fwd -= 1;
    if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) right += 1;
    if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) right -= 1;
    if (this.keys.has('KeyQ')) rot -= 1;
    if (this.keys.has('KeyE')) rot += 1;
    if (right || fwd) {
      const len = Math.hypot(right, fwd);
      const speed = (KEY_PAN_SPEED * dt) / this.rig.state.zoom;
      this.rig.panScreenAligned((right / len) * speed, (fwd / len) * speed);
    }
    if (rot) this.rig.rotateBy(rot * KEY_ROTATE_SPEED * dt, 0);
  }

  dispose(): void {
    this.reset();
    for (const c of this.cleanup) c();
  }

  // —— 內部處理 ——

  private ndc(x: number, y: number, out: THREE.Vector2): THREE.Vector2 {
    return this.rig.toNdc(x, y, this.canvas.getBoundingClientRect(), out);
  }

  private onDown(e: PointerEvent): void {
    if (!this.enabled) return;
    // 只有主要指標觸發 focus 行為；阻止預設以避免文字選取與捲動
    e.preventDefault();
    this.rig.cancelAnimation();
    const p: TrackedPointer = {
      id: e.pointerId,
      type: e.pointerType,
      x: e.clientX,
      y: e.clientY,
      startX: e.clientX,
      startY: e.clientY,
      // 以事件本身的時間戳記計時：主執行緒忙碌（長影格）時不會把點擊誤判為長按
      startTime: e.timeStamp,
    };

    if (e.pointerType === 'mouse') {
      if (this.mode !== 'idle') return; // 已有其他按鍵在操作
      this.pointers.set(e.pointerId, p);
      this.capture(e.pointerId);
      this.mouseButton = e.button;
      this.cb.onHover(null);
      if (e.button === 0) {
        this.mode = this.cb.toolDrag?.start(this.ndc(e.clientX, e.clientY, this.ndcA)) ? 'tool' : 'pending';
      } else if (e.button === 1) this.startPan(p);
      else if (e.button === 2) this.mode = 'rotate';
      else this.mode = 'pending';
      return;
    }

    // 觸控／觸控筆
    // isPrimary：螢幕上沒有其他手指時的第一指。若仍記錄著舊指標（放開事件遺失），
    // 先清除，避免單指滑動被當成雙指捏合而縮放／旋轉鏡頭。
    if (e.isPrimary && this.pointers.size > 0) this.reset();
    if (this.pointers.size >= 2) return; // 第三指以上忽略
    this.pointers.set(e.pointerId, p);
    this.capture(e.pointerId);
    if (this.pointers.size === 1) {
      this.mode = 'pending';
      this.multiTouchUsed = false;
    } else {
      this.multiTouchUsed = true;
      this.startMulti();
    }
  }

  private onMove(e: PointerEvent): void {
    if (!this.enabled) return;
    const p = this.pointers.get(e.pointerId);
    if (!p) {
      // 純游標移動：顯示預覽高亮
      if (e.pointerType === 'mouse' && this.mode === 'idle' && e.buttons === 0) {
        this.cb.onHover(this.ndc(e.clientX, e.clientY, this.ndcA));
      }
      return;
    }
    const dx = e.clientX - p.x;
    const dy = e.clientY - p.y;
    p.x = e.clientX;
    p.y = e.clientY;

    switch (this.mode) {
      case 'pending': {
        const threshold = p.type === 'mouse' ? MOUSE_DRAG_THRESHOLD : TOUCH_DRAG_THRESHOLD;
        if (Math.hypot(p.x - p.startX, p.y - p.startY) > threshold) {
          // 以按下時的地面點為抓取點，平移不會跳動
          this.startPan(p, true);
          this.dragTo(p);
        }
        break;
      }
      case 'pan':
        this.dragTo(p);
        break;
      case 'rotate':
        this.rig.rotateBy(-dx * ROTATE_SPEED, dy * PITCH_SPEED);
        break;
      case 'multi':
        this.updateMulti();
        break;
      case 'tool':
        this.cb.toolDrag?.move(this.ndc(p.x, p.y, this.ndcA));
        break;
      default:
        break;
    }
  }

  private onUp(e: PointerEvent, cancelled: boolean): void {
    const p = this.pointers.get(e.pointerId);
    if (!p) return;
    this.pointers.delete(e.pointerId);
    if (this.canvas.hasPointerCapture?.(e.pointerId)) this.canvas.releasePointerCapture(e.pointerId);

    if (p.type === 'mouse') {
      const wasPending = this.mode === 'pending';
      const wasTool = this.mode === 'tool';
      this.mode = 'idle';
      this.hasGrab = false;
      if (wasTool) this.cb.toolDrag?.end(cancelled);
      else if (!cancelled && wasPending && this.mouseButton === 0 && e.button === 0) {
        this.cb.onTap(this.ndc(p.x, p.y, this.ndcA), 'mouse');
      }
      this.mouseButton = -1;
      if (!cancelled) this.cb.onHover(this.ndc(e.clientX, e.clientY, this.ndcA));
      return;
    }

    if (cancelled) {
      // 觸控被系統取消：放棄整個序列，不觸發點擊
      this.pointers.clear();
      this.mode = 'idle';
      this.hasGrab = false;
      this.multiTouchUsed = false;
      return;
    }

    if (this.pointers.size === 0) {
      const tap =
        this.mode === 'pending' && !this.multiTouchUsed && e.timeStamp - p.startTime < TAP_MAX_MS;
      this.mode = 'idle';
      this.hasGrab = false;
      this.multiTouchUsed = false;
      if (tap) this.cb.onTap(this.ndc(p.x, p.y, this.ndcA), 'touch');
      return;
    }

    // 雙指變單指：剩下的手指改為平移（不觸發點擊）
    const rest = this.pointers.values().next().value as TrackedPointer;
    this.startPan(rest);
  }

  private onWheel(e: WheelEvent): void {
    if (!this.enabled) return;
    e.preventDefault();
    let delta = e.deltaY;
    if (e.deltaMode === 1) delta *= 16;
    else if (e.deltaMode === 2) delta *= 400;
    // 觸控板捏合（ctrlKey）較靈敏
    const k = e.ctrlKey ? 0.01 : 0.0015;
    const factor = Math.exp(-THREE.MathUtils.clamp(delta, -300, 300) * k);
    this.rig.transformAround(this.ndc(e.clientX, e.clientY, this.ndcA), factor, 0);
  }

  private onKey(e: KeyboardEvent, down: boolean): void {
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const handled = ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'];
    if (!handled.includes(e.code)) return;
    if (down) {
      if (!this.enabled) return;
      this.keys.add(e.code);
      this.rig.cancelAnimation();
      if (e.code.startsWith('Arrow')) e.preventDefault();
    } else {
      this.keys.delete(e.code);
    }
  }

  private capture(id: number): void {
    try {
      this.canvas.setPointerCapture(id);
    } catch {
      /* 某些瀏覽器在指標已結束時會拋出例外 */
    }
  }

  private startPan(p: TrackedPointer, fromStart = false): void {
    this.mode = 'pan';
    const ndc = this.ndc(fromStart ? p.startX : p.x, fromStart ? p.startY : p.y, this.ndcB);
    this.hasGrab = this.rig.groundAt(ndc, this.grab) !== null;
  }

  private dragTo(p: TrackedPointer): void {
    if (!this.hasGrab) return;
    this.rig.dragGroundTo(this.grab, this.ndc(p.x, p.y, this.ndcA));
  }

  private twoPointers(): [TrackedPointer, TrackedPointer] {
    const it = this.pointers.values();
    return [it.next().value as TrackedPointer, it.next().value as TrackedPointer];
  }

  private startMulti(): void {
    this.mode = 'multi';
    this.hasGrab = false;
    const [a, b] = this.twoPointers();
    this.prevMid.set((a.x + b.x) / 2, (a.y + b.y) / 2);
    this.prevDist = Math.max(1, Math.hypot(b.x - a.x, b.y - a.y));
    this.prevAngle = Math.atan2(b.y - a.y, b.x - a.x);
  }

  private updateMulti(): void {
    const [a, b] = this.twoPointers();
    const mid = new THREE.Vector2((a.x + b.x) / 2, (a.y + b.y) / 2);
    const dist = Math.max(1, Math.hypot(b.x - a.x, b.y - a.y));
    const angle = Math.atan2(b.y - a.y, b.x - a.x);
    let dAngle = angle - this.prevAngle;
    if (dAngle > Math.PI) dAngle -= Math.PI * 2;
    if (dAngle < -Math.PI) dAngle += Math.PI * 2;
    const zoom = dist / this.prevDist;
    const anchor = this.ndc(this.prevMid.x, this.prevMid.y, this.ndcA);
    const moveTo = this.ndc(mid.x, mid.y, this.ndcB);
    // 手指順時針旋轉 → 場景跟著順時針旋轉
    this.rig.transformAround(anchor, zoom, dAngle, moveTo);
    this.prevMid.copy(mid);
    this.prevDist = dist;
    this.prevAngle = angle;
  }
}
