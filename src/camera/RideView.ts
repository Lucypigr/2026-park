import * as THREE from 'three';
import type { GridMap } from '../map/GridMap';
import { localToTile } from '../rides/rideGeometry';
import type { RideSystem } from '../rides/RideSystem';
import { newViewPose, rideViewPose, type RideViewMode } from '../rides/coaster/rideViewPose';

/**
 * M10 搭乘視角鏡頭：只讀取模擬資料（設施動畫值＝列車前端弧長），以透視鏡頭跟隨列車。
 * 不建立遊客、不影響營運與交易；設施被移除時 update 回傳 false，由 Game 離開視角並還原原本的鏡頭。
 */
export class RideView {
  readonly camera = new THREE.PerspectiveCamera(70, 1, 0.03, 400);
  mode: RideViewMode = 'first';
  reduceMotion = false;
  private rideId: number | null = null;
  private readonly pose = newViewPose();
  private readonly pos = new THREE.Vector3();
  private readonly quat = new THREE.Quaternion();
  private readonly tq = new THREE.Quaternion();
  private readonly tp = new THREE.Vector3();
  private readonly m = new THREE.Matrix4();
  private readonly ax = new THREE.Vector3();
  private readonly ay = new THREE.Vector3();
  private readonly az = new THREE.Vector3();
  private readonly rideQ = new THREE.Quaternion();
  private fresh = true;

  get active(): boolean {
    return this.rideId !== null;
  }

  get target(): number | null {
    return this.rideId;
  }

  enter(id: number): void {
    this.rideId = id;
    this.fresh = true;
  }

  exit(): void {
    this.rideId = null;
  }

  setMode(mode: RideViewMode): void {
    this.mode = mode;
    this.fresh = true;
  }

  resize(width: number, height: number): void {
    this.camera.aspect = Math.max(1, width) / Math.max(1, height);
    this.camera.updateProjectionMatrix();
  }

  /** 依模擬插值更新鏡頭；設施已不存在或不是雲霄飛車時回傳 false */
  update(rides: RideSystem, map: GridMap, alpha: number, dt: number): boolean {
    const r = this.rideId !== null ? rides.get(this.rideId) : undefined;
    if (!r?.coaster) return false;
    const s = r.prevAnim + (r.anim - r.prevAnim) * alpha;
    const p = rideViewPose(r.coaster.bp.model, s, this.mode, this.reduceMotion, this.pose);
    // 本地 → 世界：與模型相同（rotation.y = -rot·π/2、占地中心）
    const t = localToTile(r.center, r.rot, p);
    this.tp.set(map.originX + t.x * map.tileSize, p.y, map.originZ + t.z * map.tileSize);
    this.rideQ.setFromAxisAngle(this.ay.set(0, 1, 0), (-r.rot * Math.PI) / 2);
    this.az.set(-p.fx, -p.fy, -p.fz).applyQuaternion(this.rideQ);
    this.ay.set(p.ux, p.uy, p.uz).applyQuaternion(this.rideQ);
    this.ax.crossVectors(this.ay, this.az).normalize();
    this.m.makeBasis(this.ax, this.ay, this.az);
    this.tq.setFromRotationMatrix(this.m);
    if (this.fresh) {
      this.pos.copy(this.tp);
      this.quat.copy(this.tq);
      this.fresh = false;
    } else if (this.mode === 'third') {
      // 追蹤鏡頭平滑跟隨（減少晃動時更平緩）
      const k = 1 - Math.exp(-dt * (this.reduceMotion ? 2.5 : 5));
      this.pos.lerp(this.tp, k);
      this.quat.slerp(this.tq, 1 - Math.exp(-dt * (this.reduceMotion ? 3 : 7)));
    } else {
      this.pos.copy(this.tp);
      if (this.reduceMotion) this.quat.slerp(this.tq, 1 - Math.exp(-dt * 8));
      else this.quat.copy(this.tq);
    }
    const cam = this.camera;
    cam.position.copy(this.pos);
    cam.quaternion.copy(this.quat);
    // 直向螢幕（寬 < 高）：維持足夠的水平視野（垂直視野最多 100°），否則畫面只看到天空與正前方一小塊
    const fov = cam.aspect < 1 ? Math.min(100, Math.max(p.fov, (2 * Math.atan(Math.tan((p.fov * 0.85 * Math.PI) / 360) / cam.aspect) * 180) / Math.PI)) : p.fov;
    if (cam.fov !== fov) {
      cam.fov = fov;
      cam.updateProjectionMatrix();
    }
    cam.updateMatrixWorld();
    return true;
  }
}
