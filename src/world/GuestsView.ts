import * as THREE from 'three';
import type { Guest } from '../guests/Guest';
import type { GridMap } from '../map/GridMap';

/**
 * 遊客外觀與動畫（純視覺，邏輯不得讀取此處狀態）。
 *  - 微縮人偶：腿、軀幹、手臂、頭、頭髮共 5 個 InstancedMesh，所有遊客共用幾何與單一材質，以實例顏色區分衣著。
 *  - 步行動畫：依實際移動距離擺動手腳並輕微上下起伏；停下時回到站姿。
 *  - 朝向行進方向（平滑轉向）、沿道路右側偏移（每位遊客不同），參觀時面向設施。
 *  - 位置在兩個模擬步之間插值，畫面不會逐格跳動。
 */

/** 人偶總高約 0.56 格（約 1.7 公尺，1 格 ≈ 3 公尺） */
const SCALE = 0.93;
const HIP_Y = 0.27;
const SHOULDER_Y = 0.455;
const STRIDE = 0.55; // 每個步行週期前進距離（格）
const TURN_RATE = 9; // 弧度／秒

// 自然、低飽和的衣著配色
const SHIRTS = ['#3f5a7a', '#e8e1d3', '#b5563f', '#7d8f69', '#d0a243', '#5b7f95', '#f2efe8', '#c97c6a', '#6c5b7b', '#2f4b3c', '#9c6644', '#d8c3a5'];
const PANTS = ['#3d4a5c', '#8c7a5b', '#2e2e33', '#5d6b52', '#4f6478', '#b9ab8e', '#6b4f3a'];
const SKIN = ['#f1c9a5', '#e0ac85', '#c68863', '#9d6747', '#f6d7bd', '#7a4e34'];
const HAIR = ['#2b2420', '#4a3426', '#7a5636', '#b08b5a', '#1d1d1f', '#8c8c8c', '#a2512f'];

interface AnimState {
  phase: number;
  walk: number;
  heading: number;
  ox: number;
  oz: number;
  lastX: number;
  lastZ: number;
}

export class GuestsView {
  readonly root = new THREE.Group();
  private readonly map: GridMap;
  private readonly capacity: number;
  private readonly material: THREE.MeshStandardMaterial;
  private readonly legs: THREE.InstancedMesh;
  private readonly arms: THREE.InstancedMesh;
  private readonly torso: THREE.InstancedMesh;
  private readonly head: THREE.InstancedMesh;
  private readonly hair: THREE.InstancedMesh;
  private readonly ring: THREE.Mesh;
  private readonly anim = new Map<number, AnimState>();
  /** 最近一次繪製的胸口位置（選取用） */
  private readonly drawn = new Map<number, THREE.Vector3>();
  private readonly geometries: THREE.BufferGeometry[] = [];
  private visibleCount = 0;
  /** 入口通道附近（地格 z 大於此值）不做道路側偏移，避免撞到閘道欄杆 */
  private readonly gateZ: number;

  // 暫存物件
  private readonly mBase = new THREE.Matrix4();
  private readonly mPart = new THREE.Matrix4();
  private readonly mTmp = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly v = new THREE.Vector3();
  private readonly s = new THREE.Vector3(SCALE, SCALE, SCALE);
  private readonly color = new THREE.Color();
  private readonly yAxis = new THREE.Vector3(0, 1, 0);

  constructor(map: GridMap, capacity: number, gateZ: number) {
    this.map = map;
    this.capacity = capacity;
    this.gateZ = gateZ;
    this.root.name = 'guests';
    this.material = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.82, metalness: 0 });

    const leg = new THREE.CapsuleGeometry(0.03, 0.2, 4, 8);
    leg.translate(0, -0.13, 0); // 樞軸在髖部
    const arm = new THREE.CapsuleGeometry(0.021, 0.15, 3, 7);
    arm.translate(0, -0.095, 0); // 樞軸在肩膀
    const torso = new THREE.CapsuleGeometry(0.066, 0.12, 4, 12);
    torso.scale(1, 1, 0.72);
    const head = new THREE.SphereGeometry(0.05, 16, 12);
    const hair = new THREE.SphereGeometry(0.054, 16, 8, 0, Math.PI * 2, 0, Math.PI * 0.56);
    this.geometries.push(leg, arm, torso, head, hair);

    const make = (g: THREE.BufferGeometry, count: number, name: string, shadow: boolean) => {
      const m = new THREE.InstancedMesh(g, this.material, count);
      m.name = `guest-${name}`;
      m.count = 0;
      m.castShadow = shadow;
      m.receiveShadow = false;
      // 遊客分布於整個園區，逐實例裁切不划算
      m.frustumCulled = false;
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      m.setColorAt(0, this.color.set('#ffffff'));
      this.root.add(m);
      return m;
    };
    this.legs = make(leg, capacity * 2, 'legs', true);
    this.arms = make(arm, capacity * 2, 'arms', false);
    this.torso = make(torso, capacity, 'torso', true);
    this.head = make(head, capacity, 'head', true);
    this.hair = make(hair, capacity, 'hair', false);

    // 選取標記：腳下金色圓環
    const ringGeo = new THREE.RingGeometry(0.15, 0.2, 32);
    ringGeo.rotateX(-Math.PI / 2);
    this.geometries.push(ringGeo);
    this.ring = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({ color: '#f2c14e', transparent: true, opacity: 0.95, depthWrite: false }));
    this.ring.name = 'guest-selection';
    this.ring.renderOrder = 3;
    this.ring.visible = false;
    this.root.add(this.ring);
  }

  get count(): number {
    return this.visibleCount;
  }

  /**
   * 同步遊客畫面。
   * @param alpha 模擬插值係數
   * @param dt 本影格經過秒數（動畫用）
   */
  update(guests: Iterable<Guest>, alpha: number, dt: number, selectedId: number | null): void {
    const map = this.map;
    let i = 0;
    const seen = new Set<number>();
    this.ring.visible = false;
    for (const g of guests) {
      if (i >= this.capacity) break;
      seen.add(g.id);
      const tx = g.prevX + (g.x - g.prevX) * alpha;
      const tz = g.prevZ + (g.z - g.prevZ) * alpha;
      let a = this.anim.get(g.id);
      if (!a) {
        a = { phase: (g.look % 100) / 16, walk: 0, heading: Math.PI, ox: 0, oz: 0, lastX: tx, lastZ: tz };
        this.anim.set(g.id, a);
      }
      // 朝向：移動方向，或參觀時面向設施
      const mx = tx - a.lastX;
      const mz = tz - a.lastZ;
      const dist = Math.hypot(mx, mz);
      let target = a.heading;
      if (dist > 1e-4) target = Math.atan2(mx, mz);
      else if (g.state === 'visiting') target = Math.atan2([0, 1, 0, -1][g.faceDir], [-1, 0, 1, 0][g.faceDir]);
      let dh = target - a.heading;
      dh = Math.atan2(Math.sin(dh), Math.cos(dh));
      a.heading += Math.sign(dh) * Math.min(Math.abs(dh), TURN_RATE * dt);
      a.lastX = tx;
      a.lastZ = tz;
      // 步行動畫
      const moving = dist > 1e-4 && g.moving;
      a.walk += ((moving ? 1 : 0) - a.walk) * Math.min(1, dt * 8);
      a.phase += (dist / STRIDE) * Math.PI * 2;

      // 道路內側偏移：沿行進方向的右側；參觀時往設施靠近並左右散開
      const rx = -Math.cos(a.heading);
      const rz = Math.sin(a.heading);
      let wantX = 0;
      let wantZ = 0;
      if (g.state === 'visiting') {
        const fx = [0, 1, 0, -1][g.faceDir];
        const fz = [-1, 0, 1, 0][g.faceDir];
        const spread = (g.lane - 0.5) * 0.5;
        wantX = fx * 0.28 + -fz * spread;
        wantZ = fz * 0.28 + fx * spread;
      } else if (tz < this.gateZ) {
        const off = 0.08 + g.lane * 0.24;
        wantX = rx * off;
        wantZ = rz * off;
      }
      const k = Math.min(1, dt * 5);
      a.ox += (wantX - a.ox) * k;
      a.oz += (wantZ - a.oz) * k;

      const wx = map.minX + (tx + a.ox) * map.tileSize;
      const wz = map.minZ + (tz + a.oz) * map.tileSize;
      const swing = Math.sin(a.phase) * 0.55 * a.walk;
      const bob = Math.abs(Math.cos(a.phase)) * 0.014 * a.walk;

      this.q.setFromAxisAngle(this.yAxis, a.heading);
      this.mBase.compose(this.v.set(wx, bob, wz), this.q, this.s);

      this.setPart(this.torso, i, 0, 0.375, 0, 0, 0);
      this.setPart(this.head, i, 0, 0.545, 0.004, 0, 0);
      this.setPart(this.hair, i, 0, 0.553, -0.004, 0, 0);
      this.setPart(this.legs, i * 2, -0.034, HIP_Y, 0, swing, 0);
      this.setPart(this.legs, i * 2 + 1, 0.034, HIP_Y, 0, -swing, 0);
      this.setPart(this.arms, i * 2, -0.088, SHOULDER_Y, 0, -swing * 0.8, 0.09);
      this.setPart(this.arms, i * 2 + 1, 0.088, SHOULDER_Y, 0, swing * 0.8, -0.09);

      // 外觀（依遊客外觀種子）
      const look = g.look;
      const shirt = SHIRTS[look % SHIRTS.length];
      const pants = PANTS[Math.floor(look / 13) % PANTS.length];
      const skin = SKIN[Math.floor(look / 101) % SKIN.length];
      const hair = HAIR[Math.floor(look / 709) % HAIR.length];
      this.torso.setColorAt(i, this.color.set(shirt));
      this.arms.setColorAt(i * 2, this.color);
      this.arms.setColorAt(i * 2 + 1, this.color);
      this.legs.setColorAt(i * 2, this.color.set(pants));
      this.legs.setColorAt(i * 2 + 1, this.color);
      this.head.setColorAt(i, this.color.set(skin));
      this.hair.setColorAt(i, this.color.set(hair));

      let p = this.drawn.get(g.id);
      if (!p) {
        p = new THREE.Vector3();
        this.drawn.set(g.id, p);
      }
      p.set(wx, 0.32 * SCALE + bob, wz);
      if (g.id === selectedId) {
        this.ring.visible = true;
        this.ring.position.set(wx, 0.028, wz);
      }
      i++;
    }
    // 移除已離園遊客的動畫資料
    if (this.anim.size > seen.size) {
      for (const id of this.anim.keys()) if (!seen.has(id)) this.anim.delete(id);
      for (const id of this.drawn.keys()) if (!seen.has(id)) this.drawn.delete(id);
    }
    this.visibleCount = i;
    for (const m of [this.torso, this.head, this.hair]) this.commit(m, i);
    for (const m of [this.legs, this.arms]) this.commit(m, i * 2);
  }

  private setPart(mesh: THREE.InstancedMesh, index: number, x: number, y: number, z: number, rotX: number, rotZ: number): void {
    this.mPart.makeTranslation(x, y, z);
    if (rotZ) this.mPart.multiply(this.mTmp.makeRotationZ(rotZ));
    if (rotX) this.mPart.multiply(this.mTmp.makeRotationX(rotX));
    this.mTmp.multiplyMatrices(this.mBase, this.mPart);
    mesh.setMatrixAt(index, this.mTmp);
  }

  private commit(mesh: THREE.InstancedMesh, count: number): void {
    mesh.count = count;
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  }

  /** 螢幕座標（畫布 CSS 像素）上距離最近、且在半徑內的遊客 */
  pick(clientX: number, clientY: number, rect: DOMRect, camera: THREE.Camera, radiusPx: number): number | null {
    let best: number | null = null;
    let bestD = radiusPx;
    for (const [id, p] of this.drawn) {
      const s = this.screenOf(p, rect, camera);
      if (!s) continue;
      const d = Math.hypot(s.x - clientX, s.y - clientY);
      if (d < bestD) {
        bestD = d;
        best = id;
      }
    }
    return best;
  }

  /** 遊客胸口的螢幕座標（測試與 UI 用） */
  screenPosition(id: number, rect: DOMRect, camera: THREE.Camera): { x: number; y: number } | null {
    const p = this.drawn.get(id);
    return p ? this.screenOf(p, rect, camera) : null;
  }

  private screenOf(p: THREE.Vector3, rect: DOMRect, camera: THREE.Camera): { x: number; y: number } | null {
    this.v.copy(p).project(camera);
    if (this.v.z < -1 || this.v.z > 1) return null;
    return { x: rect.left + ((this.v.x + 1) / 2) * rect.width, y: rect.top + ((1 - this.v.y) / 2) * rect.height };
  }

  dispose(): void {
    for (const g of this.geometries) g.dispose();
    this.material.dispose();
    (this.ring.material as THREE.Material).dispose();
    for (const m of [this.legs, this.arms, this.torso, this.head, this.hair]) m.dispose();
  }
}
