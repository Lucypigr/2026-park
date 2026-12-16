import * as THREE from 'three';
import type { GridMap } from '../map/GridMap';
import type { HeatmapMode, HeatmapStats } from '../economy/HeatmapStats';

/**
 * M11 熱區覆蓋層：最大地圖範圍的一張 DataTexture（每格一個像素）貼在地面上方。
 * 只在統計取樣（revision）或模式改變時重寫貼圖，不逐影格重建；關閉時不繪製（0 Draw Call）。
 * 色階：單一色相（藍）由淺到深，數值 0 完全透明。
 */
/** 單一色相藍色序列（淺 → 深），與圖例共用 */
export const HEAT_RAMP = ['#b6d5f8', '#84b9f3', '#519ced', '#257de0', '#1b64be', '#0f4a96', '#0e3d7e'];

export class HeatmapView {
  readonly mesh: THREE.Mesh;
  private readonly tex: THREE.DataTexture;
  private readonly data: Uint8Array;
  private readonly ramp: [number, number, number][];
  private mode: HeatmapMode | null = null;
  private drawnRev = -1;
  private drawnMode: HeatmapMode | null = null;
  /** 貼圖更新次數（測試：確認不逐影格重建） */
  updates = 0;

  constructor(map: GridMap) {
    const w = map.width;
    const d = map.depth;
    this.data = new Uint8Array(w * d * 4);
    this.tex = new THREE.DataTexture(this.data, w, d, THREE.RGBAFormat);
    this.tex.magFilter = THREE.NearestFilter;
    this.tex.minFilter = THREE.NearestFilter;
    this.tex.colorSpace = THREE.SRGBColorSpace;
    this.tex.flipY = false;
    this.tex.needsUpdate = true;
    const geo = new THREE.PlaneGeometry(w, d);
    geo.rotateX(-Math.PI / 2);
    // 平面 UV：v=1 在北（-Z），DataTexture 第 0 列對應 v=0 → 反轉 v 讓第 0 列（最北）在北側
    const uv = geo.getAttribute('uv') as THREE.BufferAttribute;
    for (let i = 0; i < uv.count; i++) uv.setY(i, 1 - uv.getY(i));
    const mat = new THREE.MeshBasicMaterial({ map: this.tex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.name = 'heatmap';
    this.mesh.position.set(map.originX + map.x0 + w / 2, 0.06, map.originZ + map.z0 + d / 2);
    this.mesh.renderOrder = 3;
    this.mesh.visible = false;
    this.ramp = HEAT_RAMP.map((h) => {
      const c = new THREE.Color(h);
      return [Math.round(c.r * 255), Math.round(c.g * 255), Math.round(c.b * 255)] as [number, number, number];
    });
  }

  get activeMode(): HeatmapMode | null {
    return this.mode;
  }

  setMode(mode: HeatmapMode | null): void {
    this.mode = mode;
    this.mesh.visible = mode !== null;
  }

  /** 每影格呼叫：只有統計有新取樣或模式改變時才重寫貼圖 */
  sync(stats: HeatmapStats): void {
    const mode = this.mode;
    if (!mode) return;
    if (stats.revision === this.drawnRev && mode === this.drawnMode) return;
    this.drawnRev = stats.revision;
    this.drawnMode = mode;
    const layer = stats.layer(mode);
    const max = stats.scaleMax(mode);
    const n = this.ramp.length;
    for (let i = 0; i < layer.length; i++) {
      const v = layer[i]!;
      const o = i * 4;
      if (v <= 0) {
        this.data[o + 3] = 0;
        continue;
      }
      const t = Math.min(1, v / max);
      const c = this.ramp[Math.min(n - 1, Math.floor(t * (n - 1) + 0.5))]!;
      this.data[o] = c[0];
      this.data[o + 1] = c[1];
      this.data[o + 2] = c[2];
      this.data[o + 3] = Math.round(255 * (0.35 + 0.5 * t));
    }
    this.tex.needsUpdate = true;
    this.updates++;
  }

  dispose(): void {
    this.tex.dispose();
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}
