import * as THREE from 'three';
import type { MaterialLibrary } from '../art/materials';
import type { Preview } from '../build/BuildController';
import { needsPathAccess } from '../build/catalog';
import { accessTiles, DIR_VECTORS, rotatedSize, type Rotation } from '../build/footprint';
import type { ParkBuildings, Placement } from '../build/ParkBuildings';
import type { RoadNetwork } from '../build/RoadNetwork';
import type { GridMap, TileCoord } from '../map/GridMap';
import type { RideModel } from '../rides/rideGeometry';
import { DEFAULT_SKIN, type RideSkin } from '../rides/rideUpgrades';
import { FacilityModelLibrary } from './facilities/FacilityModels';
import { applyRideAnim, findRideParts, type RideParts } from './facilities/RideAnimator';
import { createFacilityMaterials, type FacilityMaterials } from './facilities/facilityMaterials';
import { StaticBatcher, worldPlane } from './StaticBatcher';
import { relinkInstancedProxies } from '../render/shadowProxy';

const PATH_Y = 0.022;

/** M11：排隊道的繪製資料（地格依建造順序；inDir＝第一格通往設施入口的方向，outDir＝末端通往排隊入口道路的方向，-1＝未連接） */
export interface QueueLineView {
  readonly tiles: readonly TileCoord[];
  readonly inDir: number;
  readonly outDir: number;
}
const COLOR_OK = new THREE.Color('#4caf6a');
const COLOR_BAD = new THREE.Color('#d2493a');
const COLOR_NEUTRAL = new THREE.Color('#9aa3a8');
const COLOR_SELECT = new THREE.Color('#f2c14e');

/** 矩形占地標示（以世界單位計算邊框寬度，任何尺寸邊框一致） */
class FootprintRect {
  readonly mesh: THREE.Mesh;
  private readonly mat: THREE.ShaderMaterial;
  constructor(y: number, name: string) {
    const geo = new THREE.PlaneGeometry(1, 1);
    geo.rotateX(-Math.PI / 2);
    this.mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -6,
      polygonOffsetUnits: -6,
      uniforms: { uColor: { value: new THREE.Color() }, uSize: { value: new THREE.Vector2(1, 1) }, uFill: { value: 0.25 } },
      vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
      fragmentShader: `
        varying vec2 vUv; uniform vec3 uColor; uniform vec2 uSize; uniform float uFill;
        void main(){
          vec2 d = min(vUv, 1.0 - vUv) * uSize;      // 至邊緣距離（世界單位）
          float e = min(d.x, d.y);
          float fw = fwidth(e);
          float edge = 1.0 - smoothstep(0.06, 0.06 + fw * 1.5, e);
          float a = max(edge * 0.95, uFill);
          gl_FragColor = vec4(uColor, a);
        }`,
    });
    this.mesh = new THREE.Mesh(geo, this.mat);
    this.mesh.name = name;
    this.mesh.position.y = y;
    this.mesh.renderOrder = 4;
    this.mesh.visible = false;
  }
  show(map: GridMap, x: number, z: number, w: number, d: number, color: THREE.Color, fill: number): void {
    this.mesh.position.x = map.originX + x + w / 2;
    this.mesh.position.z = map.originZ + z + d / 2;
    this.mesh.scale.set(w, 1, d);
    this.mat.uniforms.uSize.value.set(w, d);
    this.mat.uniforms.uColor.value.copy(color);
    this.mat.uniforms.uFill.value = fill;
    this.mesh.visible = true;
  }
  hide(): void {
    this.mesh.visible = false;
  }
}

function arrowTexture(color: string): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = color;
  ctx.globalAlpha = 0.92;
  ctx.beginPath();
  ctx.moveTo(32, 8);
  ctx.lineTo(54, 34);
  ctx.lineTo(41, 34);
  ctx.lineTo(41, 56);
  ctx.lineTo(23, 56);
  ctx.lineTo(23, 34);
  ctx.lineTo(10, 34);
  ctx.closePath();
  ctx.fill();
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function warningTexture(): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const ctx = c.getContext('2d')!;
  ctx.shadowColor = 'rgba(0,0,0,0.35)';
  ctx.shadowBlur = 8;
  ctx.fillStyle = '#e2a63b';
  ctx.beginPath();
  ctx.moveTo(64, 10);
  ctx.lineTo(120, 112);
  ctx.lineTo(8, 112);
  ctx.closePath();
  ctx.fill();
  ctx.shadowBlur = 0;
  ctx.lineWidth = 6;
  ctx.strokeStyle = '#fff6e0';
  ctx.stroke();
  ctx.fillStyle = '#2a2116';
  ctx.font = 'bold 64px Georgia, serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('!', 64, 76);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** 動畫所需的最少資料（由 RideSystem 的 Ride 提供） */
export interface RideAnimSource {
  readonly id: number;
  readonly model: RideModel;
  readonly anim: number;
  readonly prevAnim: number;
  /** M08-B：目前外觀（改變時替換模型實例，設施資料不變） */
  readonly skin?: RideSkin;
}

/**
 * 建築物視圖：依 ParkBuildings 資料同步 3D 模型、道路網格、預覽與提示。
 * 只讀取建造資料，不修改任何遊戲狀態。
 */
export class BuildingsView {
  readonly root = new THREE.Group();
  private readonly map: GridMap;
  private readonly lib: MaterialLibrary;
  private readonly fm: FacilityMaterials;
  private readonly models: FacilityModelLibrary;
  private readonly objects = new Map<number, { obj: THREE.Object3D; key: string; def: string; model: string; skin: RideSkin; parts?: RideParts }>();
  /** M08-B：設施目前外觀（由遊戲提供；未設定時為經典原版） */
  private skinOf: ((id: number) => RideSkin) | null = null;
  /** 外觀切換次數（測試／統計） */
  skinSwaps = 0;
  private readonly warnings = new Map<number, THREE.Sprite>();
  private readonly warningMat: THREE.SpriteMaterial;
  private pathMesh: THREE.Group | null = null;
  private queueMesh: THREE.Group | null = null;
  private queueSource: (() => readonly QueueLineView[]) | null = null;
  private syncedRevision = -1;
  // 預覽
  private readonly ghosts = new Map<string, THREE.Object3D>();
  private activeGhost: THREE.Object3D | null = null;
  private readonly ghostOk: THREE.MeshStandardMaterial;
  private readonly ghostBad: THREE.MeshStandardMaterial;
  private readonly footprint = new FootprintRect(0.04, 'preview-footprint');
  private readonly selection = new FootprintRect(0.042, 'selection-footprint');
  private readonly cells: THREE.InstancedMesh;
  private readonly arrows: THREE.Mesh[] = [];
  private hiddenId: number | null = null;

  constructor(map: GridMap, lib: MaterialLibrary) {
    this.map = map;
    this.lib = lib;
    this.fm = createFacilityMaterials();
    this.models = new FacilityModelLibrary(lib, this.fm);
    this.root.name = 'buildings';
    this.warningMat = new THREE.SpriteMaterial({ map: warningTexture(), depthTest: false, transparent: true });
    const ghost = (color: THREE.Color) =>
      new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0.35, transparent: true, opacity: 0.55, depthWrite: false, roughness: 0.6 });
    this.ghostOk = ghost(COLOR_OK);
    this.ghostBad = ghost(COLOR_BAD);
    const cellGeo = new THREE.PlaneGeometry(0.92, 0.92);
    cellGeo.rotateX(-Math.PI / 2);
    this.cells = new THREE.InstancedMesh(
      cellGeo,
      new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.55, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -6 }),
      map.width + map.depth,
    );
    this.cells.name = 'preview-cells';
    this.cells.count = 0;
    this.cells.renderOrder = 4;
    this.cells.frustumCulled = false;
    this.cells.position.y = 0.045;
    const arrowGeo = new THREE.PlaneGeometry(0.7, 0.7);
    arrowGeo.rotateX(-Math.PI / 2);
    const entranceArrow = new THREE.MeshBasicMaterial({ map: arrowTexture('#2f6db5'), transparent: true, depthWrite: false });
    const exitArrow = new THREE.MeshBasicMaterial({ map: arrowTexture('#7b7f83'), transparent: true, depthWrite: false });
    for (const m of [entranceArrow, exitArrow]) {
      const mesh = new THREE.Mesh(arrowGeo, m);
      mesh.renderOrder = 5;
      mesh.visible = false;
      mesh.position.y = 0.05;
      this.arrows.push(mesh);
    }
    this.root.add(this.footprint.mesh, this.selection.mesh, this.cells, ...this.arrows);
  }

  // —— 同步建築資料 ——

  sync(buildings: ParkBuildings, network: RoadNetwork): void {
    if (buildings.revision === this.syncedRevision) return;
    this.syncedRevision = buildings.revision;
    const seen = new Set<number>();
    for (const p of buildings.all) {
      if (p.def.isPath || p.def.role === 'queue') continue;
      seen.add(p.id);
      const key = `${p.x},${p.z},${p.rot}`;
      let entry = this.objects.get(p.id);
      // 讀檔後同一編號可能是不同設施：模型不同時重建
      if (entry && entry.def !== p.def.id) {
        this.root.remove(entry.obj);
        this.objects.delete(p.id);
        entry = undefined;
      }
      const skin = this.skinOf?.(p.id) ?? DEFAULT_SKIN;
      if (!entry) {
        const obj = this.models.get(p.def.model, skin).object.clone();
        relinkInstancedProxies(obj);
        obj.userData.placementId = p.id;
        obj.name = `facility-${p.def.id}-${p.id}`;
        this.root.add(obj);
        entry = { obj, key: '', def: p.def.id, model: p.def.model, skin };
        this.objects.set(p.id, entry);
      } else if (entry.skin !== skin) this.swapSkin(p.id, skin);
      if (entry.key !== key) {
        this.placeObject(entry.obj, p.def, p.x, p.z, p.rot);
        entry.key = key;
      }
    }
    for (const [id, entry] of this.objects) {
      if (!seen.has(id)) {
        this.root.remove(entry.obj);
        this.objects.delete(id);
      }
    }
    this.rebuildPaths(buildings, network);
    this.lastBuildings = buildings;
    this.lastNetwork = network;
    this.queueRev = -1;
    this.syncWarnings(buildings, network);
    if (this.hiddenId !== null) this.setHidden(this.hiddenId);
  }

  /** M11：設定排隊道資料來源（依設施的排隊道順序決定欄杆開口） */
  setQueueSource(fn: () => readonly QueueLineView[]): void {
    this.queueSource = fn;
  }

  private queueRev = -1;
  private lastBuildings: ParkBuildings | null = null;
  private lastNetwork: RoadNetwork | null = null;

  /** M11：排隊道或其連接改變時（revision 不同）只重建排隊道網格 */
  syncQueues(revision: number): void {
    if (revision === this.queueRev || !this.lastBuildings) return;
    this.queueRev = revision;
    this.rebuildQueues(this.lastBuildings);
    if (this.lastNetwork) this.syncWarnings(this.lastBuildings, this.lastNetwork);
  }

  /** M08-B：設定外觀來源（設施編號 → 目前外觀） */
  setSkinSource(fn: (id: number) => RideSkin): void {
    this.skinOf = fn;
  }

  /**
   * M08-B：替換設施的模型實例為另一個外觀（同一設施編號、位置、旋轉、選取與隱藏狀態；
   * 遊戲資料、占地、出入口、座位與動畫值完全不變）。原型依「模型＋外觀」快取，同外觀的設施共用幾何與材質。
   */
  private swapSkin(id: number, skin: RideSkin): void {
    const e = this.objects.get(id);
    if (!e || e.skin === skin) return;
    const obj = this.models.get(e.model, skin).object.clone();
    relinkInstancedProxies(obj);
    obj.userData = { ...e.obj.userData };
    obj.name = e.obj.name;
    obj.position.copy(e.obj.position);
    obj.rotation.copy(e.obj.rotation);
    obj.visible = e.obj.visible;
    obj.updateMatrixWorld(true);
    this.root.remove(e.obj);
    this.root.add(obj);
    e.obj = obj;
    e.skin = skin;
    e.parts = undefined;
    this.skinSwaps++;
  }

  /** 原型（模型＋外觀）：外觀預覽縮圖使用 */
  prototype(model: string, skin: RideSkin): THREE.Object3D {
    return this.models.get(model, skin).object;
  }

  /** 外觀主題的外部貼圖是否已載入 */
  get themesReady(): boolean {
    return this.models.themes.ready;
  }

  /** 已建立的模型原型數與外觀主題材質數（效能統計） */
  get modelStats(): { prototypes: number; themeMaterials: number } {
    return { prototypes: this.models.prototypeCount, themeMaterials: this.models.themes.materialCount };
  }

  private placeObject(obj: THREE.Object3D, def: Placement['def'], x: number, z: number, rot: Rotation): void {
    const s = rotatedSize(def, rot);
    obj.position.set(this.map.originX + x + s.w / 2, 0, this.map.originZ + z + s.d / 2);
    obj.rotation.set(0, (-rot * Math.PI) / 2, 0);
    obj.updateMatrixWorld(true);
  }

  private syncWarnings(buildings: ParkBuildings, network: RoadNetwork): void {
    const bad = new Set(network.disconnectedFacilities.map((p) => p.id));
    for (const [id, s] of this.warnings) {
      if (!bad.has(id)) {
        this.root.remove(s);
        this.warnings.delete(id);
      }
    }
    for (const id of bad) {
      const p = buildings.get(id)!;
      let s = this.warnings.get(id);
      if (!s) {
        s = new THREE.Sprite(this.warningMat);
        s.name = `warning-${id}`;
        s.renderOrder = 10;
        s.scale.set(0.75, 0.75, 1);
        this.warnings.set(id, s);
        this.root.add(s);
      }
      const size = rotatedSize(p.def, p.rot);
      const h = this.models.get(p.def.model).height;
      s.position.set(this.map.originX + p.x + size.w / 2, h + 0.5, this.map.originZ + p.z + size.d / 2);
    }
  }

  /** 重建道路網格：鋪面（世界座標 UV）＋未連接側的路緣石，合併為 2 次 Draw Call */
  private rebuildPaths(buildings: ParkBuildings, network: RoadNetwork): void {
    if (this.pathMesh) {
      this.root.remove(this.pathMesh);
      this.pathMesh.traverse((o) => o instanceof THREE.Mesh && o.geometry.dispose());
      this.pathMesh = null;
    }
    const b = new StaticBatcher();
    const edge = new THREE.BoxGeometry(1, 0.035, 0.07);
    let any = false;
    const { map } = this;
    for (const p of buildings.all) {
      if (!p.def.isPath) continue;
      any = true;
      const x0 = map.originX + p.x;
      const z0 = map.originZ + p.z;
      b.add(worldPlane(x0, z0, x0 + 1, z0 + 1, PATH_Y), this.lib.paving);
      DIR_VECTORS.forEach((v, dir) => {
        if (network.isWalkable(p.x + v.x, p.z + v.z)) return;
        const cx = x0 + 0.5 + v.x * 0.465;
        const cz = z0 + 0.5 + v.z * 0.465;
        b.addAt(edge, this.lib.curbStone, cx, PATH_Y + 0.006, cz, dir % 2 === 0 ? 0 : Math.PI / 2);
      });
    }
    edge.dispose();
    if (!any) return;
    this.pathMesh = b.build('paths', { castShadow: false, receiveShadow: true });
    this.root.add(this.pathMesh);
  }

  /**
   * M11：重建排隊道網格：陶磚鋪面＋兩側欄杆（立柱與兩道橫桿），只在前後相連的一側開口。
   * 全部排隊道合併為鋪面、欄杆各 1 個 Draw Call（欄杆投射陰影）；與道路相同，只在建造資料改變時重建。
   */
  private rebuildQueues(buildings: ParkBuildings): void {
    if (this.queueMesh) {
      this.root.remove(this.queueMesh);
      this.queueMesh.traverse((o) => o instanceof THREE.Mesh && o.geometry.dispose());
      this.queueMesh = null;
    }
    const tiles: Placement[] = [];
    for (const p of buildings.all) if (p.def.role === 'queue') tiles.push(p);
    if (!tiles.length) return;
    // 每格開口的方向（排隊道順序；不屬於任何排隊道的地格四面都有欄杆）
    const open = new Map<string, Set<number>>();
    const key = (x: number, z: number) => `${x},${z}`;
    const dirOf = (a: TileCoord, b: TileCoord) => DIR_VECTORS.findIndex((v) => a.x + v.x === b.x && a.z + v.z === b.z);
    for (const line of this.queueSource?.() ?? []) {
      line.tiles.forEach((t, i) => {
        const s = new Set<number>();
        if (i === 0) {
          if (line.inDir >= 0) s.add(line.inDir);
        } else s.add(dirOf(t, line.tiles[i - 1]!));
        if (i < line.tiles.length - 1) s.add(dirOf(t, line.tiles[i + 1]!));
        else if (line.outDir >= 0) s.add(line.outDir);
        open.set(key(t.x, t.z), s);
      });
    }
    const b = new StaticBatcher();
    const rail = new THREE.BoxGeometry(1, 0.022, 0.022);
    const post = new THREE.CylinderGeometry(0.018, 0.022, 0.4, 6);
    post.translate(0, 0.2, 0);
    const { map } = this;
    const H = 0.4;
    for (const p of tiles) {
      const x0 = map.originX + p.x;
      const z0 = map.originZ + p.z;
      b.add(worldPlane(x0 + 0.03, z0 + 0.03, x0 + 0.97, z0 + 0.97, PATH_Y + 0.004), this.lib.queuePaving);
      const gaps = open.get(key(p.x, p.z)) ?? new Set<number>();
      DIR_VECTORS.forEach((v, dir) => {
        if (gaps.has(dir)) return;
        const cx = x0 + 0.5 + v.x * 0.44;
        const cz = z0 + 0.5 + v.z * 0.44;
        const rot = dir % 2 === 0 ? 0 : Math.PI / 2;
        for (const y of [H * 0.48, H * 0.92]) b.addAt(rail, this.lib.ironPaint, cx, PATH_Y + y, cz, rot);
        // 側邊兩端立柱（相鄰側共用位置的立柱重疊，外觀一致）
        const tx = v.z !== 0 ? 0.44 : 0;
        const tz = v.x !== 0 ? 0.44 : 0;
        b.addAt(post, this.lib.ironPaint, cx + tx, PATH_Y, cz + tz, 0);
        b.addAt(post, this.lib.ironPaint, cx - tx, PATH_Y, cz - tz, 0);
      });
    }
    rail.dispose();
    post.dispose();
    this.queueMesh = b.build('queue-paths', { castShadow: true, receiveShadow: true });
    // 鋪面只接收陰影（貼地平面投射陰影只會增加陰影 Draw Call）
    for (const o of this.queueMesh.children) if (o instanceof THREE.Mesh && o.material === this.lib.queuePaving) o.castShadow = false;
    this.root.add(this.queueMesh);
  }

  /** 移動中隱藏原模型 */
  setHidden(id: number | null): void {
    if (this.hiddenId !== null && this.hiddenId !== id) {
      const prev = this.objects.get(this.hiddenId);
      if (prev) prev.obj.visible = true;
      const w = this.warnings.get(this.hiddenId);
      if (w) w.visible = true;
    }
    this.hiddenId = id;
    if (id === null) return;
    const e = this.objects.get(id);
    if (e) e.obj.visible = false;
    const w = this.warnings.get(id);
    if (w) w.visible = false;
  }

  // —— 預覽 ——

  private ghostFor(model: string): THREE.Object3D {
    let g = this.ghosts.get(model);
    if (!g) {
      g = this.models.get(model).object.clone();
      g.name = `ghost-${model}`;
      // 預覽不投射陰影：移除陰影代理
      const proxies: THREE.Object3D[] = [];
      g.traverse((o) => {
        if (o.userData.shadowProxy) proxies.push(o);
      });
      for (const o of proxies) o.removeFromParent();
      g.traverse((o) => {
        if (o instanceof THREE.Mesh) {
          o.material = this.ghostOk;
          o.castShadow = false;
          o.receiveShadow = false;
          o.renderOrder = 6;
        }
      });
      this.ghosts.set(model, g);
    }
    return g;
  }

  private setGhost(obj: THREE.Object3D | null, ok: boolean): void {
    if (this.activeGhost && this.activeGhost !== obj) this.root.remove(this.activeGhost);
    this.activeGhost = obj;
    if (!obj) return;
    if (!obj.parent) this.root.add(obj);
    const mat = ok ? this.ghostOk : this.ghostBad;
    obj.traverse((o) => {
      if (o instanceof THREE.Mesh) o.material = mat;
    });
  }

  private setCells(list: { c: TileCoord; color: THREE.Color }[]): void {
    const m = new THREE.Matrix4();
    const n = Math.min(list.length, this.cells.instanceMatrix.count);
    for (let i = 0; i < n; i++) {
      const { c, color } = list[i];
      m.makeTranslation(this.map.originX + c.x + 0.5, 0, this.map.originZ + c.z + 0.5);
      this.cells.setMatrixAt(i, m);
      this.cells.setColorAt(i, color);
    }
    this.cells.count = n;
    this.cells.instanceMatrix.needsUpdate = true;
    if (this.cells.instanceColor) this.cells.instanceColor.needsUpdate = true;
  }

  private showAccess(def: Placement['def'] | null, x = 0, z = 0, rot: Rotation = 0): void {
    for (const a of this.arrows) a.visible = false;
    if (!def || !needsPathAccess(def)) return;
    const tiles = accessTiles(def, x, z, rot);
    tiles.forEach((t, i) => {
      const arrow = this.arrows[t.kind === 'entrance' ? 0 : 1];
      if (!arrow || (i > 0 && arrow.visible)) return;
      arrow.position.x = this.map.originX + t.tile.x + 0.5;
      arrow.position.z = this.map.originZ + t.tile.z + 0.5;
      // 箭頭指向設施內部（與朝外方向相反）
      const inward = (t.dir + 2) % 4;
      arrow.rotation.y = (-inward * Math.PI) / 2;
      arrow.visible = this.map.inBounds(t.tile.x, t.tile.z);
    });
  }

  setPreview(pv: Preview | null): void {
    if (!pv) {
      this.setGhost(null, true);
      this.footprint.hide();
      this.setCells([]);
      this.showAccess(null);
      return;
    }
    if (pv.kind === 'path') {
      this.setGhost(null, true);
      this.footprint.hide();
      this.showAccess(null);
      this.setCells(
        pv.plan.cells.map((c) => ({
          c,
          color: c.status === 'blocked' ? COLOR_BAD : c.status === 'existing' ? COLOR_NEUTRAL : pv.plan.affordable ? COLOR_OK : COLOR_BAD,
        })),
      );
      return;
    }
    if (pv.kind === 'queue') {
      this.setGhost(null, true);
      this.footprint.hide();
      this.showAccess(null);
      const bad = new Set(pv.plan.blocked.map((c) => `${c.x},${c.z}`));
      this.setCells(
        pv.plan.cells
          .filter((c) => this.map.inBounds(c.x, c.z))
          .map((c) => ({ c, color: bad.has(`${c.x},${c.z}`) || !pv.plan.ok ? COLOR_BAD : COLOR_OK })),
      );
      return;
    }
    const ok = pv.check.ok;
    const ghost = this.ghostFor(pv.def.model);
    this.placeObject(ghost, pv.def, pv.x, pv.z, pv.rot);
    this.setGhost(ghost, ok);
    const s = rotatedSize(pv.def, pv.rot);
    this.footprint.show(this.map, pv.x, pv.z, s.w, s.d, ok ? COLOR_OK : COLOR_BAD, 0.22);
    this.setCells(pv.check.blocked.filter((c) => this.map.inBounds(c.x, c.z)).map((c) => ({ c, color: COLOR_BAD })));
    this.showAccess(pv.def, pv.x, pv.z, pv.rot);
  }

  /** 選取中的設施：金色外框與出入口箭頭 */
  setSelected(p: Placement | null, showAccess: boolean): void {
    if (!p) {
      this.selection.hide();
      if (showAccess) this.showAccess(null);
      return;
    }
    const s = rotatedSize(p.def, p.rot);
    this.selection.show(this.map, p.x, p.z, s.w, s.d, COLOR_SELECT, 0.12);
    if (showAccess) this.showAccess(p.def, p.x, p.z, p.rot);
  }

  /** 射線選取設施模型（高大的設施點擊模型本身也可選取） */
  pick(raycaster: THREE.Raycaster): number | null {
    const targets = [...this.objects.values()].filter((e) => e.obj.visible).map((e) => e.obj);
    const hit = raycaster.intersectObjects(targets, true)[0];
    let o: THREE.Object3D | null = hit?.object ?? null;
    while (o && o.userData.placementId === undefined) o = o.parent;
    return o ? (o.userData.placementId as number) : null;
  }

  /**
   * 遊樂設施動畫（每幀）：以模擬層 anim 的插值套用到可動部件。
   * 只在數值改變時更新矩陣，停止中的設施沒有額外負擔。
   */
  animateRides(rides: Iterable<RideAnimSource>, alpha: number): void {
    for (const r of rides) {
      let e = this.objects.get(r.id);
      if (!e) continue;
      if (r.skin && r.skin !== e.skin) {
        this.swapSkin(r.id, r.skin);
        e = this.objects.get(r.id)!;
      }
      e.parts ??= findRideParts(e.obj, r.model);
      applyRideAnim(e.parts, r.prevAnim + (r.anim - r.prevAnim) * alpha);
    }
  }

  /** 統計：目前場景中的設施模型數 */
  get objectCount(): number {
    return this.objects.size;
  }

  dispose(): void {
    this.models.dispose();
    this.fm.dispose();
    this.warningMat.map?.dispose();
    this.warningMat.dispose();
    this.ghostOk.dispose();
    this.ghostBad.dispose();
  }
}
