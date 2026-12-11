import * as THREE from 'three';
import type { GridMap } from '../map/GridMap';

/** 場景提示種類：故障（紅色警示三角）、保養／維修中（琥珀色扳手） */
export type RideAlertKind = 'broken' | 'service';

export interface RideAlert {
  readonly id: number;
  /** 地格座標（入口前緣中央） */
  readonly x: number;
  readonly z: number;
  readonly kind: RideAlertKind;
}

const SIZE = 0.62;
const HEIGHT = 1.25;

/** 以 Canvas 程式生成圖示（不載入外部圖檔） */
function makeIcon(kind: RideAlertKind): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  g.lineJoin = 'round';
  if (kind === 'broken') {
    // 圓角警示三角：紅底、白邊、白色驚嘆號
    g.beginPath();
    g.moveTo(64, 10);
    g.lineTo(120, 112);
    g.lineTo(8, 112);
    g.closePath();
    g.fillStyle = '#c8452c';
    g.strokeStyle = '#fffaf0';
    g.lineWidth = 10;
    g.fill();
    g.stroke();
    g.fillStyle = '#fffaf0';
    g.fillRect(57, 42, 14, 40);
    g.beginPath();
    g.arc(64, 96, 8, 0, Math.PI * 2);
    g.fill();
  } else {
    // 圓形：琥珀底、白邊、深色扳手
    g.beginPath();
    g.arc(64, 64, 54, 0, Math.PI * 2);
    g.fillStyle = '#e0a526';
    g.strokeStyle = '#fffaf0';
    g.lineWidth = 10;
    g.fill();
    g.stroke();
    g.save();
    g.translate(64, 64);
    g.rotate(-Math.PI / 4);
    g.fillStyle = '#2f2a24';
    g.fillRect(-8, -6, 16, 46);
    g.beginPath();
    g.arc(0, -20, 20, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = '#e0a526';
    g.fillRect(-7, -46, 14, 26);
    g.restore();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 2;
  return t;
}

/**
 * M07-B：故障／保養中設施的場景提示（純視覺，邏輯不讀取）。設施入口上方的小型面向鏡頭圖示，
 * 不遮擋設施本體；每座設施最多 1 個 Sprite，材質依種類共用。
 */
export class RideAlertView {
  readonly root = new THREE.Group();
  private readonly map: GridMap;
  private readonly materials: Record<RideAlertKind, THREE.SpriteMaterial>;
  private readonly sprites = new Map<number, THREE.Sprite>();
  private time = 0;

  constructor(map: GridMap) {
    this.map = map;
    this.root.name = 'ride-alerts';
    const mat = (kind: RideAlertKind) => new THREE.SpriteMaterial({ map: makeIcon(kind), transparent: true, depthWrite: false, depthTest: false });
    this.materials = { broken: mat('broken'), service: mat('service') };
  }

  get count(): number {
    return this.sprites.size;
  }

  /** 目前顯示的提示（測試用） */
  kinds(): Record<number, RideAlertKind> {
    const out: Record<number, RideAlertKind> = {};
    for (const [id, s] of this.sprites) out[id] = s.material === this.materials.broken ? 'broken' : 'service';
    return out;
  }

  update(alerts: readonly RideAlert[], dt: number): void {
    this.time += dt;
    const seen = new Set<number>();
    const m = this.map;
    for (const a of alerts) {
      seen.add(a.id);
      let s = this.sprites.get(a.id);
      if (!s) {
        s = new THREE.Sprite(this.materials[a.kind]);
        s.name = `ride-alert-${a.id}`;
        s.renderOrder = 10;
        s.scale.set(SIZE, SIZE, 1);
        this.sprites.set(a.id, s);
        this.root.add(s);
      }
      s.material = this.materials[a.kind];
      // 輕微上下浮動（只有視覺，暫停時 dt 為 0 不動）
      const bob = Math.sin(this.time * 2.4 + a.id) * 0.05;
      s.position.set(m.originX + a.x * m.tileSize, HEIGHT + bob, m.originZ + a.z * m.tileSize);
    }
    for (const [id, s] of this.sprites) {
      if (seen.has(id)) continue;
      this.root.remove(s);
      this.sprites.delete(id);
    }
  }

  dispose(): void {
    for (const k of Object.keys(this.materials) as RideAlertKind[]) {
      this.materials[k].map?.dispose();
      this.materials[k].dispose();
    }
    this.sprites.clear();
  }
}
