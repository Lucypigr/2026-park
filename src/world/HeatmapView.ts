import * as THREE from 'three';
import type { GridMap } from '../map/GridMap';

/**
 * M11：熱力圖覆蓋層。整張最大地圖一個平面＋一張 DataTexture（每格一個像素，最近取樣），
 * 開啟時 1 個 Draw Call、不投射陰影；只在資料版本或圖層改變時更新貼圖（不逐影格重建）。
 */
export class HeatmapView {
  readonly mesh: THREE.Mesh;
  private readonly map: GridMap;
  private readonly data: Uint8Array;
  private readonly texture: THREE.DataTexture;
  private updates = 0;

  constructor(map: GridMap) {
    this.map = map;
    const w = map.width;
    const d = map.depth;
    this.data = new Uint8Array(w * d * 4);
    this.texture = new THREE.DataTexture(this.data, w, d, THREE.RGBAFormat);
    this.texture.magFilter = THREE.NearestFilter;
    this.texture.minFilter = THREE.NearestFilter;
    this.texture.generateMipmaps = false;
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.needsUpdate = true;
    const geo = new THREE.PlaneGeometry(w, d);
    geo.rotateX(-Math.PI / 2);
    const x0 = map.originX + map.x0;
    const z0 = map.originZ + map.z0;
    geo.translate(x0 + w / 2, 0.04, z0 + d / 2);
    const mat = new THREE.MeshBasicMaterial({ map: this.texture, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.name = 'heatmap';
    this.mesh.renderOrder = 5;
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = false;
    this.mesh.visible = false;
    this.mesh.matrixAutoUpdate = false;
    this.mesh.updateMatrix();
  }

  get visible(): boolean {
    return this.mesh.visible;
  }

  set visible(on: boolean) {
    this.mesh.visible = on;
  }

  /** 貼圖更新次數（測試確認不逐影格重建） */
  get updateCount(): number {
    return this.updates;
  }

  /**
   * 以數值更新貼圖：0 為透明；其餘依 value／scale（上限 1）由淡黃 → 橘 → 深紅，透明度隨數值增加。
   * 平面 v＝1 在北側（z0），DataTexture 第 0 列為南側。
   */
  update(values: Float32Array, scale: number): void {
    const { map, data } = this;
    const w = map.width;
    const d = map.depth;
    const s = scale > 0 ? 1 / scale : 0;
    for (let lz = 0; lz < d; lz++) {
      const row = d - 1 - lz;
      for (let lx = 0; lx < w; lx++) {
        const v = values[lz * w + lx]!;
        const o = (row * w + lx) * 4;
        if (!(v > 0)) {
          data[o + 3] = 0;
          continue;
        }
        const t = Math.min(1, v * s);
        const [r, g, b] = heatColor(t);
        data[o] = r;
        data[o + 1] = g;
        data[o + 2] = b;
        data[o + 3] = Math.round(255 * (0.38 + 0.44 * t));
      }
    }
    this.texture.needsUpdate = true;
    this.updates++;
  }
}

/** 色階（sRGB）：淡黃 → 橘 → 深紅；也供圖例使用 */
export const HEAT_STOPS: readonly [number, number, number][] = [
  [244, 227, 161],
  [232, 145, 58],
  [180, 40, 60],
];

export function heatColor(t: number): [number, number, number] {
  const k = Math.max(0, Math.min(1, t)) * (HEAT_STOPS.length - 1);
  const i = Math.min(HEAT_STOPS.length - 2, Math.floor(k));
  const f = k - i;
  const a = HEAT_STOPS[i]!;
  const b = HEAT_STOPS[i + 1]!;
  return [Math.round(a[0] + (b[0] - a[0]) * f), Math.round(a[1] + (b[1] - a[1]) * f), Math.round(a[2] + (b[2] - a[2]) * f)];
}
