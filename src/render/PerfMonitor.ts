import type * as THREE from 'three';

export interface PerfSnapshot {
  fps: number;
  frameMs: number;
  drawCalls: number;
  triangles: number;
  geometries: number;
  textures: number;
  pixelRatio: number;
  width: number;
  height: number;
}

/** 渲染統計：FPS 以 0.5 秒區間平均，其餘數值取自最近一幀 */
export class PerfMonitor {
  private frames = 0;
  private elapsed = 0;
  private worst = 0;
  private snap: PerfSnapshot = {
    fps: 0, frameMs: 0, drawCalls: 0, triangles: 0, geometries: 0, textures: 0, pixelRatio: 1, width: 0, height: 0,
  };

  /** 回傳 true 表示快照已更新 */
  sample(dt: number, renderer: THREE.WebGLRenderer): boolean {
    this.frames++;
    this.elapsed += dt;
    this.worst = Math.max(this.worst, dt);
    const info = renderer.info;
    this.snap.drawCalls = info.render.calls;
    this.snap.triangles = info.render.triangles;
    if (this.elapsed < 0.5) return false;
    this.snap.fps = this.frames / this.elapsed;
    this.snap.frameMs = (this.elapsed / this.frames) * 1000;
    this.snap.geometries = info.memory.geometries;
    this.snap.textures = info.memory.textures;
    this.snap.pixelRatio = renderer.getPixelRatio();
    const size = renderer.domElement;
    this.snap.width = size.width;
    this.snap.height = size.height;
    this.frames = 0;
    this.elapsed = 0;
    this.worst = 0;
    return true;
  }

  /** 頁面恢復可見時重新計算，避免背景期間的時間拉低 FPS */
  restart(): void {
    this.frames = 0;
    this.elapsed = 0;
    this.worst = 0;
  }

  get snapshot(): Readonly<PerfSnapshot> {
    return this.snap;
  }
}
