import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { Guest } from '../guests/Guest';
import type { GridMap } from '../map/GridMap';
import type { RidePoseSource } from './RidePoses';
import { GROUP_RULES } from '../guests/groups';

/** M11：遊客遠距細節等級門檻（每世界單位的螢幕像素；1 單位約 3 公尺，遊客約 0.6 單位高） */
export const GUEST_LOD = { lowBelow: 20, highAbove: 24 } as const;

/**
 * 遊客外觀與動畫（純視覺，邏輯不得讀取此處狀態）。
 *  - 微縮人偶：腿、軀幹、手臂、頭、頭髮共 5 個 InstancedMesh，所有遊客共用幾何與單一材質，以實例顏色區分衣著。
 *  - 步行動畫：依實際移動距離擺動手腳並輕微上下起伏；停下時回到站姿。
 *  - 朝向行進方向（平滑轉向）、沿道路右側偏移（每位遊客不同），參觀時面向設施。
 *  - 位置在兩個模擬步之間插值，畫面不會逐格跳動。
 *  - 搭乘中：依設施座位姿勢就座（騎木馬跨坐、坐車廂／船椅屈膝）並隨設施移動；上下座位以短暫過渡銜接。
 *  - M07-A：同一個類別以 `style: 'janitor'` 繪製員工（共用幾何與材質）：清潔人員為藍綠制服、黃工作帽、掃帚與掃地動作；
 *    M07-B 維修技師（`kind: 'mechanic'`）為鐵鏽橘上衣、深藍褲與帽、紅色工具箱，工作時把工具箱放在腳邊並做維修動作。
 */

/** 視圖需要的人物資料（遊客 `Guest` 與員工 `Staff` 皆符合） */
export interface Figure {
  readonly id: number;
  readonly x: number;
  readonly z: number;
  readonly prevX: number;
  readonly prevZ: number;
  readonly state: string;
  readonly faceDir: number;
  readonly look: number;
  readonly lane: number;
  readonly moving: boolean;
  readonly inside: boolean;
  readonly rideId: number | null;
  readonly exitFrom: number | null;
  readonly svcId: number | null;
  /** M09-C：年齡層（兒童／青少年以共用模型縮小身高；員工沒有此欄位） */
  readonly age?: string;
  /** 員工職業（staff 樣式：janitor 清潔人員、mechanic 維修技師） */
  readonly kind?: string;
}

export type FigureStyle = 'guest' | 'janitor';

/** 清潔人員制服（與遊客衣著區隔：上下同色的藍綠連身工作服＋芥末黃工作帽、掃帚） */
const UNIFORM = { shirt: '#2b7a86', pants: '#2b7a86', cap: '#e2b33c', broom: '#9a6b40' };
/** M07-B 維修技師制服（鐵鏽橘上衣＋深藍工作褲與工作帽、紅色工具箱），與清潔人員一眼可分 */
const MECH = { shirt: '#c4652f', pants: '#2f3d55', cap: '#2f3d55', toolbox: '#a8322a' };
/** 工作中的狀態（面向工作目標並做掃地／維修動作） */
const WORK_STATES = new Set(['cleaning', 'emptying-bin', 'cleaning-restroom', 'servicing']);

/** 人偶總高約 0.56 格（約 1.7 公尺，1 格 ≈ 3 公尺） */
const SCALE = 0.93;
/** M09-C：年齡層身高比例（共用遊客模型等比例縮放，不新增模型或 Draw Call） */
const AGE_SCALE: Readonly<Record<string, number>> = Object.fromEntries(Object.values(GROUP_RULES.ages).map((a) => [a.key, a.scale]));
const HIP_Y = 0.27;
const SHOULDER_Y = 0.455;
const STRIDE = 0.55; // 每個步行週期前進距離（格）
const TURN_RATE = 9; // 弧度／秒
const SEAT_BLEND = 0.45; // 上下座位過渡秒數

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
  /** 0 = 行走、1 = 就座 */
  mode: 0 | 1;
  /** 切換過渡進度（1 = 完成） */
  blend: number;
  straddle: boolean;
  /** 清潔人員工作姿勢程度（0–1）與掃地相位 */
  work: number;
  sweep: number;
  readonly fromPos: THREE.Vector3;
  readonly fromQuat: THREE.Quaternion;
  readonly pos: THREE.Vector3;
  readonly quat: THREE.Quaternion;
}

export class GuestsView {
  readonly root = new THREE.Group();
  private readonly style: FigureStyle;
  private readonly broom: THREE.InstancedMesh | null = null;
  /** M07-B：維修技師的工具箱（行走時提在手上，工作時放在腳邊） */
  private readonly toolbox: THREE.InstancedMesh | null = null;
  private readonly mZero = new THREE.Matrix4().makeScale(0, 0, 0);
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
  /** M11：遠距細節等級（高／低兩組幾何：腳、手、軀幹、頭、頭髮） */
  private readonly lodGeo: { high: readonly THREE.BufferGeometry[]; low: readonly THREE.BufferGeometry[] };
  private lowDetail = false;
  /** 入口通道附近（地格 z 大於此值）不做道路側偏移，避免撞到閘道欄杆 */
  private readonly gateZ: number;

  // 暫存物件
  private readonly mBase = new THREE.Matrix4();
  private readonly mPart = new THREE.Matrix4();
  private readonly mTmp = new THREE.Matrix4();
  private readonly v = new THREE.Vector3();
  private readonly s = new THREE.Vector3(SCALE, SCALE, SCALE);
  private readonly color = new THREE.Color();
  private readonly yAxis = new THREE.Vector3(0, 1, 0);
  private readonly tPos = new THREE.Vector3();
  private readonly tQuat = new THREE.Quaternion();
  private readonly hip = new THREE.Vector3();

  constructor(map: GridMap, capacity: number, gateZ: number, style: FigureStyle = 'guest') {
    this.map = map;
    this.style = style;
    this.capacity = capacity;
    this.gateZ = gateZ;
    this.root.name = style === 'guest' ? 'guests' : 'staff';
    this.material = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.82, metalness: 0 });

    // 細節等級：同一組尺寸與樞軸，只有分段數不同（遠距時切換，實例、位置、顏色、陰影完全不變）
    const parts = (cap: number, rad: number, sph: [number, number], hairSeg: [number, number]) => {
      const leg = new THREE.CapsuleGeometry(0.03, 0.2, cap, rad);
      leg.translate(0, -0.13, 0); // 樞軸在髖部
      const arm = new THREE.CapsuleGeometry(0.021, 0.15, Math.max(1, cap - 1), Math.max(4, rad - 1));
      arm.translate(0, -0.095, 0); // 樞軸在肩膀
      const torso = new THREE.CapsuleGeometry(0.066, 0.12, cap, Math.round(rad * 1.5));
      torso.scale(1, 1, 0.72);
      const head = new THREE.SphereGeometry(0.05, sph[0], sph[1]);
      const hair = new THREE.SphereGeometry(0.054, hairSeg[0], hairSeg[1], 0, Math.PI * 2, 0, Math.PI * 0.56);
      this.geometries.push(leg, arm, torso, head, hair);
      return [leg, arm, torso, head, hair] as const;
    };
    const hi = parts(4, 8, [16, 12], [16, 8]);
    this.lodGeo = { high: hi, low: parts(2, 6, [10, 7], [10, 4]) };
    const [leg, arm, torso, head, hair] = hi;

    const make = (g: THREE.BufferGeometry, count: number, name: string, shadow: boolean) => {
      const m = new THREE.InstancedMesh(g, this.material, count);
      m.name = `${style === 'guest' ? 'guest' : 'staff'}-${name}`;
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
    if (style === 'janitor') {
      // 掃帚：握把＋刷頭合併為單一幾何，樞軸在右手
      const handle = new THREE.CylinderGeometry(0.013, 0.013, 0.42, 6);
      handle.translate(0, -0.1, 0);
      const head = new THREE.BoxGeometry(0.15, 0.06, 0.05);
      head.translate(0, -0.32, 0);
      const g = mergeGeometries([handle.toNonIndexed(), head.toNonIndexed()]);
      handle.dispose();
      head.dispose();
      this.geometries.push(g);
      this.broom = make(g, capacity, 'broom', true);
      // 工具箱：箱體＋提把，樞軸在提把頂端（手的位置）
      const box = new THREE.BoxGeometry(0.13, 0.075, 0.065);
      box.translate(0, -0.07, 0);
      const grip = new THREE.BoxGeometry(0.07, 0.02, 0.014);
      grip.translate(0, -0.022, 0);
      const tg = mergeGeometries([box.toNonIndexed(), grip.toNonIndexed()]);
      box.dispose();
      grip.dispose();
      this.geometries.push(tg);
      this.toolbox = make(tg, capacity, 'toolbox', true);
    }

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

  get detail(): 'high' | 'low' {
    return this.lowDetail ? 'low' : 'high';
  }

  /**
   * M11 遠距細節等級：依每單位螢幕像素切換（遲滯避免來回跳動）。
   * 只換共用幾何的分段數，不減少遊客、不改變位置或動作。
   */
  setPixelsPerUnit(ppu: number, forceHigh = false): void {
    const low = !forceHigh && (this.lowDetail ? ppu < GUEST_LOD.highAbove : ppu < GUEST_LOD.lowBelow);
    if (low === this.lowDetail) return;
    this.lowDetail = low;
    const g = low ? this.lodGeo.low : this.lodGeo.high;
    const meshes = [this.legs, this.arms, this.torso, this.head, this.hair];
    meshes.forEach((m, i) => (m.geometry = g[i]!));
  }

  /**
   * 同步遊客畫面。
   * @param alpha 模擬插值係數
   * @param dt 本影格經過秒數（動畫用）
   */
  update(guests: Iterable<Figure>, alpha: number, dt: number, selectedId: number | null, poses: RidePoseSource | null = null): void {
    const map = this.map;
    let i = 0;
    let anyMech = false;
    let anyJanitor = false;
    const seen = new Set<number>();
    this.ring.visible = false;
    for (const g of guests) {
      if (i >= this.capacity) break;
      seen.add(g.id);
      // 在建築內使用中（公共廁所）：不顯示
      if (g.inside) continue;
      const tx = g.prevX + (g.x - g.prevX) * alpha;
      const tz = g.prevZ + (g.z - g.prevZ) * alpha;
      let a = this.anim.get(g.id);
      if (!a) {
        a = {
          phase: (g.look % 100) / 16,
          walk: 0,
          heading: Math.PI,
          ox: 0,
          oz: 0,
          lastX: tx,
          lastZ: tz,
          mode: 0,
          blend: 1,
          straddle: false,
          work: 0,
          sweep: 0,
          fromPos: new THREE.Vector3(),
          fromQuat: new THREE.Quaternion(),
          pos: new THREE.Vector3(map.originX + tx * map.tileSize, 0, map.originZ + tz * map.tileSize),
          quat: new THREE.Quaternion(),
        };
        this.anim.set(g.id, a);
      }
      this.s.setScalar(SCALE * (g.age ? (AGE_SCALE[g.age] ?? 1) : 1));
      // 就座姿勢（搭乘中）；切換行走／就座時記錄起點做短暫過渡
      const seated = poses ? poses.seat(g as Guest, alpha, this.tPos, this.tQuat) : null;
      const mode = seated ? 1 : 0;
      if (mode !== a.mode) {
        a.mode = mode;
        a.blend = 0;
        a.fromPos.copy(a.pos);
        a.fromQuat.copy(a.quat);
        if (seated) a.straddle = seated.straddle;
        else {
          // 下座：沿用目前朝向，避免原地轉圈
          this.v.set(0, 0, 1).applyQuaternion(a.quat);
          a.heading = Math.atan2(this.v.x, this.v.z);
          a.ox = a.oz = 0;
        }
        a.lastX = tx;
        a.lastZ = tz;
      }
      a.blend = Math.min(1, a.blend + dt / SEAT_BLEND);
      const inRide = g.rideId !== null || g.exitFrom !== null || g.svcId !== null;

      let swing = 0;
      let bob = 0;
      if (!seated) {
        // 朝向：移動方向，或參觀時面向設施
        const mx = tx - a.lastX;
        const mz = tz - a.lastZ;
        const dist = Math.hypot(mx, mz);
        let target = a.heading;
        if (dist > 1e-4) target = Math.atan2(mx, mz);
        else if (g.state === 'visiting' || g.state === 'service-queue' || g.state === 'service' || WORK_STATES.has(g.state)) target = Math.atan2([0, 1, 0, -1][g.faceDir], [-1, 0, 1, 0][g.faceDir]);
        let dh = target - a.heading;
        dh = Math.atan2(Math.sin(dh), Math.cos(dh));
        a.heading += Math.sign(dh) * Math.min(Math.abs(dh), TURN_RATE * dt);
        a.lastX = tx;
        a.lastZ = tz;
        // 步行動畫
        const moving = dist > 1e-4 && g.moving;
        a.walk += ((moving ? 1 : 0) - a.walk) * Math.min(1, dt * 8);
        a.phase += (dist / STRIDE) * Math.PI * 2;

        // 道路內側偏移：沿行進方向的右側；參觀時往設施靠近並左右散開；設施內（排隊、登乘、下乘）沿設施路線不偏移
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
        } else if (!inRide && tz < this.gateZ) {
          const off = 0.08 + g.lane * 0.24;
          wantX = rx * off;
          wantZ = rz * off;
        }
        const k = Math.min(1, dt * 5);
        a.ox += (wantX - a.ox) * k;
        a.oz += (wantZ - a.oz) * k;
        swing = Math.sin(a.phase) * 0.55 * a.walk;
        // 清潔人員工作中：雙手前伸掃地（以時間推進，暫停時不動）
        a.work += ((this.style === 'janitor' && WORK_STATES.has(g.state) ? 1 : 0) - a.work) * Math.min(1, dt * 6);
        if (a.work > 0.01) a.sweep += dt * 7;
        bob = Math.abs(Math.cos(a.phase)) * 0.014 * a.walk;
        const ground = inRide && poses ? poses.groundY(g as Guest, tx + a.ox, tz + a.oz) : 0;
        this.tPos.set(map.originX + (tx + a.ox) * map.tileSize, ground + bob, map.originZ + (tz + a.oz) * map.tileSize);
        this.tQuat.setFromAxisAngle(this.yAxis, a.heading);
      } else {
        a.walk = 0;
        // 座位點為臀部位置：人偶原點（腳底）沿身體向下偏移
        this.hip.set(0, HIP_Y * this.s.y, 0).applyQuaternion(this.tQuat);
        this.tPos.sub(this.hip);
      }
      if (a.blend < 1) {
        const e = a.blend * a.blend * (3 - 2 * a.blend);
        a.pos.lerpVectors(a.fromPos, this.tPos, e);
        a.pos.y += Math.sin(Math.PI * e) * 0.08;
        a.quat.slerpQuaternions(a.fromQuat, this.tQuat, e);
      } else {
        a.pos.copy(this.tPos);
        a.quat.copy(this.tQuat);
      }
      // 坐姿程度（0 = 站立、1 = 就座）
      const sit = a.mode === 1 ? a.blend : 1 - a.blend;
      const legX = a.straddle ? -0.3 : -1.35;
      const legZ = a.straddle ? 0.45 * sit : 0;
      const wx = a.pos.x;
      const wz = a.pos.z;

      this.mBase.compose(a.pos, a.quat, this.s);
      this.setPart(this.torso, i, 0, 0.375, 0, 0, 0);
      this.setPart(this.head, i, 0, 0.545, 0.004, 0, 0);
      this.setPart(this.hair, i, 0, 0.553, -0.004, 0, 0);
      const ws = 1 - sit;
      this.setPart(this.legs, i * 2, -0.034, HIP_Y, 0, swing * ws + legX * sit, -legZ);
      this.setPart(this.legs, i * 2 + 1, 0.034, HIP_Y, 0, -swing * ws + legX * sit, legZ);
      const mech = g.kind === 'mechanic';
      if (mech) anyMech = true;
      else anyJanitor = true;
      if (mech) {
        // 維修技師：雙手前伸、交替上下（扳手／敲打動作）
        const bobL = Math.sin(a.sweep * 1.4) * 0.35 * a.work;
        const reach = -1.05 * a.work;
        this.setPart(this.arms, i * 2, -0.088, SHOULDER_Y, 0, -swing * 0.8 * ws - 0.55 * sit + reach + bobL, 0.08 * a.work + 0.09 * (1 - a.work));
        this.setPart(this.arms, i * 2 + 1, 0.088, SHOULDER_Y, 0, swing * 0.8 * ws - 0.55 * sit + reach - bobL, -0.08 * a.work - 0.09 * (1 - a.work));
      } else {
        const reach = -0.75 * a.work;
        const sweepZ = Math.sin(a.sweep) * 0.35 * a.work;
        this.setPart(this.arms, i * 2, -0.088, SHOULDER_Y, 0, -swing * 0.8 * ws - 0.55 * sit + reach, 0.09 + sweepZ * 0.5);
        this.setPart(this.arms, i * 2 + 1, 0.088, SHOULDER_Y, 0, swing * 0.8 * ws - 0.55 * sit + reach, -0.09 + sweepZ * 0.5);
        if (this.broom) {
          // 行走時斜握在身側；工作時往前下方左右掃動
          this.setPart(this.broom, i, 0.1, SHOULDER_Y - 0.17, 0.04 + 0.1 * a.work, 0.35 - 0.5 * a.work - swing * 0.3, -0.12 + sweepZ);
        }
      }
      if (this.broom && mech) this.broom.setMatrixAt(i, this.mZero);
      if (this.toolbox) {
        if (!mech) this.toolbox.setMatrixAt(i, this.mZero);
        // 行走時提在右手；工作時放在右前方地面
        else if (a.work > 0.5) this.setPart(this.toolbox, i, 0.17, 0.096, 0.14, 0, 0);
        else this.setPart(this.toolbox, i, 0.11, SHOULDER_Y - 0.205, 0.01, swing * 0.4, 0.04);
      }

      // 外觀（依遊客外觀種子）
      const look = g.look;
      const janitor = this.style === 'janitor';
      const u = mech ? MECH : UNIFORM;
      const shirt = janitor ? u.shirt : SHIRTS[look % SHIRTS.length];
      const pants = janitor ? u.pants : PANTS[Math.floor(look / 13) % PANTS.length];
      const skin = SKIN[Math.floor(look / 101) % SKIN.length];
      const hair = janitor ? u.cap : HAIR[Math.floor(look / 709) % HAIR.length];
      if (this.broom) this.broom.setColorAt(i, this.color.set(UNIFORM.broom));
      if (this.toolbox) this.toolbox.setColorAt(i, this.color.set(MECH.toolbox));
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
      this.v.set(0, 0.32 * this.s.y, 0).applyQuaternion(a.quat);
      p.copy(a.pos).add(this.v);
      if (g.id === selectedId) {
        this.ring.visible = true;
        this.ring.position.set(wx, a.pos.y + 0.028, wz);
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
    // 沒有該職業時整個 InstancedMesh 不繪製（不多佔 Draw Call 與陰影）
    if (this.broom) {
      this.commit(this.broom, i);
      this.broom.visible = anyJanitor;
    }
    if (this.toolbox) {
      this.commit(this.toolbox, i);
      this.toolbox.visible = anyMech;
    }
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
    this.broom?.dispose();
    this.toolbox?.dispose();
  }
}
