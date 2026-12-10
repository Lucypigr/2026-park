import * as THREE from 'three';
import type { GridMap } from '../map/GridMap';
import type { CleaningSystem } from '../staff/CleaningSystem';

/**
 * 地面垃圾與垃圾桶溢出（純視覺，邏輯不得讀取此處狀態）。
 *  - 每格最多顯示 MAX_PER_TILE 件（同格多件合併顯示），位置與種類由垃圾編號決定，畫面穩定不跳動。
 *  - 垃圾桶：使用量 ≥ 75% 時桶口露出少量垃圾，滿載時桶旁堆出溢出垃圾。
 *  - 單一 InstancedMesh（紙團／紙杯／包裝紙共用一個低面數幾何，以實例顏色與比例區分），只在 `revision` 變動時重建。
 */

const MAX_PER_TILE = 5;
const MAX_INSTANCES = 3000;
// 微縮模型風略為放大（實際比例下在預設鏡頭幾乎看不見）；以白紙為主，少量紙杯紅與包裝黃
const COLORS = ['#f4f1e8', '#c4553c', '#e0b84a', '#ebe6da', '#f4f1e8', '#7c9fb8'];

function hash(n: number): number {
  let h = (n ^ 0x9e3779b9) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

export class LitterView {
  readonly root = new THREE.Group();
  private readonly map: GridMap;
  private readonly mesh: THREE.InstancedMesh;
  private readonly geometry: THREE.BufferGeometry;
  private readonly material: THREE.MeshStandardMaterial;
  private rev = -1;
  private shown = 0;
  private readonly m = new THREE.Matrix4();
  private readonly p = new THREE.Vector3();
  private readonly q = new THREE.Quaternion();
  private readonly s = new THREE.Vector3();
  private readonly e = new THREE.Euler();
  private readonly color = new THREE.Color();

  constructor(map: GridMap) {
    this.map = map;
    this.root.name = 'litter';
    // 揉皺的紙團：低細分的二十面體，壓扁後像紙屑／杯子
    this.geometry = new THREE.IcosahedronGeometry(0.055, 0);
    this.material = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.9, flatShading: true });
    this.mesh = new THREE.InstancedMesh(this.geometry, this.material, MAX_INSTANCES);
    this.mesh.name = 'litter-pieces';
    this.mesh.count = 0;
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = true;
    this.mesh.frustumCulled = false;
    this.mesh.setColorAt(0, this.color.set('#ffffff'));
    this.root.add(this.mesh);
  }

  /** 顯示中的垃圾件數（含垃圾桶溢出） */
  get count(): number {
    return this.shown;
  }

  update(cleaning: CleaningSystem): void {
    if (cleaning.revision === this.rev) return;
    this.rev = cleaning.revision;
    let i = 0;
    const ts = this.map.tileSize;
    const w = this.map.width;
    for (const [tile, ids] of cleaning.tiles) {
      const tx = tile % w;
      const tz = (tile - tx) / w;
      const n = Math.min(ids.length, MAX_PER_TILE);
      for (let k = 0; k < n && i < MAX_INSTANCES; k++) {
        const h = hash(ids[k]);
        const ox = ((h & 0xff) / 255 - 0.5) * 0.6;
        const oz = (((h >>> 8) & 0xff) / 255 - 0.5) * 0.6;
        this.place(i++, this.map.minX + (tx + 0.5 + ox) * ts, 0.012, this.map.minZ + (tz + 0.5 + oz) * ts, h);
      }
    }
    // 垃圾桶：接近滿載露出桶口、滿載時桶旁溢出
    for (const b of cleaning.allBins) {
      const cap = cleaning.capacity;
      if (b.fill < cap * 0.75) continue;
      const cx = this.map.minX + (b.placement.x + 0.5) * ts;
      const cz = this.map.minZ + (b.placement.z + 0.5) * ts;
      const full = b.fill >= cap;
      const top = full ? 4 : 2;
      for (let k = 0; k < top && i < MAX_INSTANCES; k++) {
        const h = hash(b.id * 131 + k);
        const a = (k / top) * Math.PI * 2;
        this.place(i++, cx + Math.cos(a) * 0.05, 0.47 + (h & 3) * 0.01, cz + Math.sin(a) * 0.05, h);
      }
      if (!full) continue;
      for (let k = 0; k < 5 && i < MAX_INSTANCES; k++) {
        const h = hash(b.id * 977 + k);
        const a = (h & 0xff) / 255 * Math.PI * 2;
        const r = 0.2 + ((h >>> 8) & 0xff) / 255 * 0.12;
        this.place(i++, cx + Math.cos(a) * r, 0.012, cz + Math.sin(a) * r, h);
      }
    }
    this.shown = i;
    this.mesh.count = i;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }

  private place(i: number, x: number, y: number, z: number, h: number): void {
    const kind = (h >>> 16) % 3; // 0 紙團、1 扁平包裝紙、2 紙杯（直立）
    if (kind === 1) this.s.set(1.5, 0.35, 1.1);
    else if (kind === 2) this.s.set(0.8, 1.5, 0.8);
    else this.s.set(1, 0.8, 1);
    this.e.set(0, ((h >>> 20) & 0xff) / 255 * Math.PI * 2, 0);
    this.q.setFromEuler(this.e);
    this.p.set(x, y + 0.055 * this.s.y * 0.6, z);
    this.m.compose(this.p, this.q, this.s);
    this.mesh.setMatrixAt(i, this.m);
    this.mesh.setColorAt(i, this.color.set(COLORS[(h >>> 24) % COLORS.length]));
  }

  dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
    this.mesh.dispose();
  }
}
