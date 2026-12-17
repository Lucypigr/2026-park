import * as THREE from 'three';

export interface CameraLimits {
  minPitch: number;
  maxPitch: number;
  minZoom: number;
  maxZoom: number;
  /** 鏡頭焦點可移動的範圍（世界座標，XZ 半寬） */
  panHalfX: number;
  panHalfZ: number;
  /** M08-C：焦點範圍的矩形（設定後取代 ±panHalf；由已擁有土地或土地管理模式決定） */
  panMinX?: number;
  panMaxX?: number;
  panMinZ?: number;
  panMaxZ?: number;
}

export interface CameraPose {
  targetX: number;
  targetZ: number;
  yaw: number;
  pitch: number;
  zoom: number;
}

const DEG = Math.PI / 180;
const DISTANCE = 120;

/**
 * 正交斜俯視鏡頭。狀態以 (焦點, 偏航, 俯角, 縮放) 描述，
 * 所有輸入都經由此類別的方法並受限制條件約束。
 */
export class CameraRig {
  readonly camera: THREE.OrthographicCamera;
  readonly limits: CameraLimits;
  readonly defaultPose: CameraPose;
  private pose: CameraPose;
  /** 畫面中需容納的世界尺寸（決定 zoom=1 時的比例） */
  private readonly fitWidth: number;
  private readonly fitHeight: number;
  private viewW = 1;
  private viewH = 1;
  private anim: { from: CameraPose; to: CameraPose; t: number; duration: number } | null = null;
  private readonly raycaster = new THREE.Raycaster();
  private readonly plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  private readonly ndc = new THREE.Vector2();
  private changed = true;

  constructor(opts: { fitWidth: number; fitHeight: number; limits: CameraLimits; defaultPose: CameraPose }) {
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, DISTANCE * 2.5);
    this.fitWidth = opts.fitWidth;
    this.fitHeight = opts.fitHeight;
    this.limits = opts.limits;
    this.defaultPose = { ...opts.defaultPose };
    this.pose = { ...opts.defaultPose };
    this.apply();
  }

  get state(): Readonly<CameraPose> {
    return this.pose;
  }

  /** M11 遠距離 LOD：目前每 1 世界單位（1 格）在畫面上的 CSS 像素數 */
  get pixelsPerUnit(): number {
    return Math.min(this.viewW / this.fitWidth, this.viewH / this.fitHeight) * this.pose.zoom;
  }

  /** 每次姿態改變後為 true，讀取後重設 */
  consumeChanged(): boolean {
    const c = this.changed;
    this.changed = false;
    return c;
  }

  resize(width: number, height: number): void {
    this.viewW = Math.max(1, width);
    this.viewH = Math.max(1, height);
    this.apply();
  }

  /** 螢幕像素 → NDC */
  toNdc(clientX: number, clientY: number, rect: DOMRect, out = this.ndc): THREE.Vector2 {
    return out.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
  }

  /** NDC → 地面 (y=0) 交點 */
  groundAt(ndc: THREE.Vector2, out = new THREE.Vector3()): THREE.Vector3 | null {
    this.raycaster.setFromCamera(ndc, this.camera);
    return this.raycaster.ray.intersectPlane(this.plane, out);
  }

  /** 世界座標 → 螢幕像素（相對畫布左上角） */
  worldToScreen(x: number, y: number, z: number): { x: number; y: number } {
    const v = new THREE.Vector3(x, y, z).project(this.camera);
    return { x: ((v.x + 1) / 2) * this.viewW, y: ((1 - v.y) / 2) * this.viewH };
  }

  get animating(): boolean {
    return this.anim !== null;
  }

  cancelAnimation(): void {
    this.anim = null;
  }

  /** 平移焦點（世界單位） */
  panBy(dx: number, dz: number): void {
    this.anim = null;
    this.pose.targetX += dx;
    this.pose.targetZ += dz;
    this.apply();
  }

  /** 依目前偏航方向平移（right/forward 為畫面方向，單位：世界單位） */
  panScreenAligned(right: number, forward: number): void {
    const sy = Math.sin(this.pose.yaw);
    const cy = Math.cos(this.pose.yaw);
    // 畫面右方 = (cos, -sin)；畫面前方（遠離鏡頭）= (-sin, -cos)
    this.panBy(right * cy - forward * sy, -right * sy - forward * cy);
  }

  rotateBy(dYaw: number, dPitch: number): void {
    this.anim = null;
    this.pose.yaw += dYaw;
    this.pose.pitch += dPitch;
    this.apply();
  }

  /**
   * 以 anchor（NDC）為中心縮放與旋轉：anchor 下方的地面點在操作後維持在同一螢幕位置。
   * 若提供 moveTo，則該地面點會移動到 moveTo 位置（用於雙指平移）。
   */
  transformAround(anchor: THREE.Vector2, zoomFactor: number, dYaw: number, moveTo?: THREE.Vector2): void {
    this.anim = null;
    const before = this.groundAt(anchor, new THREE.Vector3());
    this.pose.zoom *= zoomFactor;
    this.pose.yaw += dYaw;
    this.apply(false);
    if (before) {
      const after = this.groundAt(moveTo ?? anchor, new THREE.Vector3());
      if (after) {
        this.pose.targetX += before.x - after.x;
        this.pose.targetZ += before.z - after.z;
      }
    }
    this.apply();
  }

  /** 拖曳平移：使 grab 地面點移到 ndc 位置下方 */
  dragGroundTo(grab: THREE.Vector3, ndc: THREE.Vector2): void {
    this.anim = null;
    const now = this.groundAt(ndc, new THREE.Vector3());
    if (!now) return;
    this.pose.targetX += grab.x - now.x;
    this.pose.targetZ += grab.z - now.z;
    this.apply();
  }

  /** 平滑移動到指定焦點與縮放（保留目前偏航與俯角） */
  focus(targetX: number, targetZ: number, zoom: number, duration = 0.5): void {
    const to = { ...this.pose, targetX, targetZ, zoom };
    this.anim = { from: { ...this.pose }, to, t: 0, duration };
  }

  /** M10：立即套用姿態（離開搭乘視角時還原原本鏡頭，不播放動畫） */
  setPose(p: Readonly<CameraPose>): void {
    this.anim = null;
    this.pose = { ...p };
    this.apply();
  }

  /** 平滑回到預設視角 */
  reset(animate = true): void {
    const to = { ...this.defaultPose };
    // 偏航取最短路徑
    const twoPi = Math.PI * 2;
    to.yaw = this.pose.yaw + ((((to.yaw - this.pose.yaw) % twoPi) + twoPi + Math.PI) % twoPi) - Math.PI;
    if (!animate) {
      this.anim = null;
      this.pose = to;
      this.apply();
      return;
    }
    this.anim = { from: { ...this.pose }, to, t: 0, duration: 0.55 };
  }

  update(dt: number): void {
    if (!this.anim) return;
    const a = this.anim;
    a.t = Math.min(1, a.t + dt / a.duration);
    const e = a.t < 0.5 ? 4 * a.t ** 3 : 1 - (-2 * a.t + 2) ** 3 / 2;
    const lerp = (x: number, y: number) => x + (y - x) * e;
    this.pose = {
      targetX: lerp(a.from.targetX, a.to.targetX),
      targetZ: lerp(a.from.targetZ, a.to.targetZ),
      yaw: lerp(a.from.yaw, a.to.yaw),
      pitch: lerp(a.from.pitch, a.to.pitch),
      // 縮放以對數插值，速度感一致
      zoom: Math.exp(lerp(Math.log(a.from.zoom), Math.log(a.to.zoom))),
    };
    if (a.t >= 1) this.anim = null;
    this.apply();
  }

  /**
   * M08-C：更新可移動範圍與最小縮放（購買土地或進出土地管理模式時呼叫）。
   * 目前姿態立即套用新限制；最小縮放讓整個範圍可完整容納於畫面。
   */
  setBounds(b: { x0: number; z0: number; x1: number; z1: number }, minZoom: number): void {
    const L = this.limits;
    L.panMinX = b.x0;
    L.panMaxX = b.x1;
    L.panMinZ = b.z0;
    L.panMaxZ = b.z1;
    L.minZoom = minZoom;
    if (this.anim) {
      const t = this.anim.to;
      t.targetX = THREE.MathUtils.clamp(t.targetX, b.x0, b.x1);
      t.targetZ = THREE.MathUtils.clamp(t.targetZ, b.z0, b.z1);
      t.zoom = Math.max(t.zoom, minZoom);
    }
    this.apply();
  }

  private clampPose(): void {
    const L = this.limits;
    const p = this.pose;
    p.pitch = THREE.MathUtils.clamp(p.pitch, L.minPitch, L.maxPitch);
    p.zoom = THREE.MathUtils.clamp(p.zoom, L.minZoom, L.maxZoom);
    p.targetX = THREE.MathUtils.clamp(p.targetX, L.panMinX ?? -L.panHalfX, L.panMaxX ?? L.panHalfX);
    p.targetZ = THREE.MathUtils.clamp(p.targetZ, L.panMinZ ?? -L.panHalfZ, L.panMaxZ ?? L.panHalfZ);
    // 偏航保持在 [-π, π) 以避免數值無限增長
    if (p.yaw >= Math.PI || p.yaw < -Math.PI) p.yaw = ((((p.yaw + Math.PI) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2)) - Math.PI;
  }

  private apply(clamp = true): void {
    if (clamp) this.clampPose();
    else {
      const L = this.limits;
      this.pose.zoom = THREE.MathUtils.clamp(this.pose.zoom, L.minZoom, L.maxZoom);
    }
    const { targetX, targetZ, yaw, pitch, zoom } = this.pose;
    const cam = this.camera;
    const cp = Math.cos(pitch);
    cam.position.set(
      targetX + Math.sin(yaw) * cp * DISTANCE,
      Math.sin(pitch) * DISTANCE,
      targetZ + Math.cos(yaw) * cp * DISTANCE,
    );
    cam.up.set(0, 1, 0);
    cam.lookAt(targetX, 0, targetZ);
    // zoom = 1 時，fitWidth × fitHeight 的區域可完整容納於畫面
    const ppu = Math.min(this.viewW / this.fitWidth, this.viewH / this.fitHeight);
    const halfW = this.viewW / ppu / 2;
    const halfH = this.viewH / ppu / 2;
    cam.left = -halfW;
    cam.right = halfW;
    cam.top = halfH;
    cam.bottom = -halfH;
    cam.zoom = zoom;
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld(true);
    this.changed = true;
  }
}

export const deg = (d: number) => d * DEG;
