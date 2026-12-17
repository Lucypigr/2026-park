import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { mulberry32 } from '../art/noise';
import type { MaterialLibrary } from '../art/materials';
import type { GridMap } from '../map/GridMap';
import type { LandOwnership } from '../map/land';
import { buildBoundary } from './Boundary';
import { GATE_GAP_HALF } from './Entrance';
import type { ChunkMask } from './GridOverlay';
import { landOutline, nearOwned, type FenceSegment } from './landOutline';
import type { SceneryView } from './Scenery';
import type { SceneryLayout, WorldRect } from './sceneryLayout';
import { applyGroundColors } from './Terrain';
import { worldPlane } from './StaticBatcher';

/** 土地管理模式中每個地塊的顯示狀態 */
export type ChunkDisplay = 'owned' | 'buyable' | 'blocked' | 'locked';
const DISPLAY_CODE: Record<ChunkDisplay, number> = { owned: 0, buyable: 1, blocked: 2, locked: 3 };

/**
 * M08-C 土地視圖：已擁有土地的草皮、外框圍籬、圍籬外灌木、未購買土地上的樹木、格線遮罩，
 * 以及土地管理模式的地塊疊加層。只在擁有狀態改變（`land.revision`）時重建草皮與圍籬，
 * 不重建設施、道路或整個園區。
 */
export class LandView {
  readonly root = new THREE.Group();
  readonly mask: ChunkMask;
  /** 土地管理模式的地塊疊加層（一般模式隱藏） */
  readonly overlay: THREE.Mesh;
  private readonly lib: MaterialLibrary;
  private readonly map: GridMap;
  private readonly land: LandOwnership;
  private readonly layout: SceneryLayout;
  private readonly scenery: SceneryView;
  private readonly lawn: THREE.Mesh;
  private boundary: THREE.Group | null = null;
  private readonly stateTex: THREE.DataTexture;
  private readonly overlayMat: THREE.ShaderMaterial;
  private syncedRev = -1;
  private outline: FenceSegment[] = [];
  /** 統計：重建次數（購買土地時只重建一次） */
  rebuilds = 0;

  constructor(lib: MaterialLibrary, map: GridMap, land: LandOwnership, layout: SceneryLayout, scenery: SceneryView) {
    this.lib = lib;
    this.map = map;
    this.land = land;
    this.layout = layout;
    this.scenery = scenery;
    this.root.name = 'land';
    const { cols, rows, chunkSize } = land.rules;
    const maskTex = new THREE.DataTexture(new Uint8Array(cols * rows * 4), cols, rows, THREE.RGBAFormat);
    maskTex.magFilter = THREE.NearestFilter;
    maskTex.minFilter = THREE.NearestFilter;
    maskTex.flipY = false;
    this.mask = { texture: maskTex, origin: new THREE.Vector2(map.minX, map.minZ), chunk: chunkSize * map.tileSize, cols, rows };

    this.lawn = new THREE.Mesh(new THREE.BufferGeometry(), lib.lawn);
    this.lawn.name = 'park-lawn';
    this.lawn.receiveShadow = true;
    this.root.add(this.lawn);

    // 土地管理疊加層：每個地塊一個像素（R＝狀態、G＝選取、B＝滑鼠／觸控指向）
    this.stateTex = new THREE.DataTexture(new Uint8Array(cols * rows * 4), cols, rows, THREE.RGBAFormat);
    this.stateTex.magFilter = THREE.NearestFilter;
    this.stateTex.minFilter = THREE.NearestFilter;
    this.stateTex.flipY = false;
    const w = map.width * map.tileSize;
    const d = map.depth * map.tileSize;
    const geo = new THREE.PlaneGeometry(w, d);
    geo.rotateX(-Math.PI / 2);
    geo.translate(map.minX + w / 2, 0, map.minZ + d / 2);
    this.overlayMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
      uniforms: {
        uState: { value: this.stateTex },
        uOrigin: { value: this.mask.origin },
        uSize: { value: new THREE.Vector2(cols, rows) },
        uChunk: { value: this.mask.chunk },
        uTime: { value: 0 },
      },
      vertexShader: /* glsl */ `
        varying vec2 vPos;
        uniform vec2 uOrigin;
        uniform float uChunk;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vPos = (wp.xz - uOrigin) / uChunk;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        varying vec2 vPos;
        uniform sampler2D uState;
        uniform vec2 uSize;
        uniform float uTime;
        void main() {
          vec4 s = texture2D(uState, (floor(vPos) + 0.5) / uSize);
          float code = floor(s.r * 255.0 + 0.5);
          float sel = s.g;
          float hov = s.b;
          vec3 col;
          float fill;
          if (code < 0.5) { col = vec3(0.58, 0.82, 0.5); fill = 0.0; }
          else if (code < 1.5) { col = vec3(0.98, 0.78, 0.3); fill = 0.2; }
          else if (code < 2.5) { col = vec3(0.92, 0.5, 0.32); fill = 0.18; }
          else { col = vec3(0.2, 0.22, 0.25); fill = 0.34; }
          // 鎖定地塊：斜線
          vec2 world = vPos * 16.0;
          if (code > 2.5) {
            float h = abs(fract((world.x + world.y) * 0.25) - 0.5);
            fill += (1.0 - smoothstep(0.06, 0.12, h)) * 0.14;
          }
          fill += hov * 0.1 + sel * (0.12 + 0.06 * sin(uTime * 4.0));
          // 地塊邊框（以螢幕導數維持固定粗細）
          vec2 f = fract(vPos);
          vec2 fw = max(fwidth(vPos), vec2(1e-4));
          vec2 e = min(f, 1.0 - f) / fw;
          float edge = 1.0 - smoothstep(1.0, 2.2 + sel * 2.5, min(e.x, e.y));
          vec3 edgeCol = sel > 0.5 ? vec3(1.0, 0.97, 0.86) : col;
          float a = max(fill, edge * (sel > 0.5 ? 0.95 : 0.7));
          vec3 c = mix(col, edgeCol, edge);
          if (a < 0.004) discard;
          gl_FragColor = vec4(c, a);
        }
      `,
    });
    this.overlay = new THREE.Mesh(geo, this.overlayMat);
    this.overlay.name = 'land-overlay';
    this.overlay.position.y = 0.05;
    this.overlay.renderOrder = 3;
    this.overlay.frustumCulled = false;
    this.overlay.visible = false;
    this.root.add(this.overlay);
    this.sync();
  }

  /** 世界座標：已擁有土地的外框矩形 */
  ownedRect(): WorldRect {
    const b = this.land.ownedBounds();
    const m = this.map;
    return { x0: m.originX + b.x0, z0: m.originZ + b.z0, x1: m.originX + b.x1 + 1, z1: m.originZ + b.z1 + 1 };
  }

  /** 外框線段數（測試用） */
  get fenceSegments(): number {
    return this.outline.length;
  }

  /** 擁有狀態改變時重建草皮、圍籬、灌木、樹木與遮罩；回傳是否有重建 */
  sync(): boolean {
    if (this.syncedRev === this.land.revision) return false;
    this.syncedRev = this.land.revision;
    this.rebuilds++;
    const { map, land } = this;
    // 遮罩
    const data = this.mask.texture.image.data as Uint8Array;
    // 貼圖以地塊格位（cz × cols + cx）排列；地塊編號與格位不一定相同（M11 外圍地塊）
    data.fill(0);
    for (let i = 0; i < land.count; i++) {
      const c = land.cell(i);
      data[(c.cz * land.rules.cols + c.cx) * 4] = land.isOwned(i) ? 255 : 0;
    }
    this.mask.texture.needsUpdate = true;
    // 草皮：每個已擁有地塊一塊平面（世界座標連續的雜訊，接縫一致），合併為一個 Mesh
    const parts: THREE.BufferGeometry[] = [];
    const s = land.rules.chunkSize;
    for (const id of land.ownedIds()) {
      const r = land.rect(id);
      const g = worldPlane(map.originX + r.x0, map.originZ + r.z0, map.originX + r.x1 + 1, map.originZ + r.z1 + 1, 0, s, s);
      applyGroundColors(g, 7, () => 1);
      parts.push(g);
    }
    const merged = mergeGeometries(parts, false)!;
    for (const p of parts) p.dispose();
    this.lawn.geometry.dispose();
    this.lawn.geometry = merged;
    // 圍籬
    this.outline = landOutline(land, map.originX, map.originZ);
    if (this.boundary) {
      this.root.remove(this.boundary);
      disposeGroup(this.boundary);
    }
    this.boundary = buildBoundary(this.lib, this.outline, { z: this.layout.southZ, half: GATE_GAP_HALF });
    this.root.add(this.boundary);
    // 圍籬外灌木帶與未購買土地上的樹木
    this.scenery.setFenceBushes(fenceBushes(this.outline, this.layout));
    this.scenery.setTreeVisibility((t) => !nearOwned(land, map.originX, map.originZ, t.x, t.z, 1.3));
    return true;
  }

  /** 進入／離開土地管理模式 */
  setMode(on: boolean): void {
    this.overlay.visible = on;
  }

  get modeOn(): boolean {
    return this.overlay.visible;
  }

  /** 更新疊加層：每個地塊的狀態、選取與指向（-1＝無） */
  setChunkStates(states: readonly ChunkDisplay[], selected: number, hover: number): void {
    const data = this.stateTex.image.data as Uint8Array;
    for (let i = 0; i < states.length; i++) {
      const c = this.land.cell(i);
      const k = (c.cz * this.land.rules.cols + c.cx) * 4;
      data[k] = DISPLAY_CODE[states[i]];
      data[k + 1] = i === selected ? 255 : 0;
      data[k + 2] = i === hover ? 255 : 0;
      data[k + 3] = 255;
    }
    this.stateTex.needsUpdate = true;
  }

  update(time: number): void {
    this.overlayMat.uniforms.uTime.value = time;
  }

  dispose(): void {
    this.lawn.geometry.dispose();
    if (this.boundary) disposeGroup(this.boundary);
    this.overlay.geometry.dispose();
    this.overlayMat.dispose();
    this.stateTex.dispose();
    this.mask.texture.dispose();
  }
}

function disposeGroup(g: THREE.Object3D): void {
  g.traverse((o) => {
    if (o instanceof THREE.Mesh) o.geometry.dispose();
  });
}

/** 圍籬外側灌木帶：沿外框線段、固定亂數種子（同一外框結果相同），避開南側入口廣場 */
export function fenceBushes(outline: readonly FenceSegment[], layout: SceneryLayout): { x: number; z: number; scale: number; rot: number; tint: number }[] {
  const out: { x: number; z: number; scale: number; rot: number; tint: number }[] = [];
  for (const f of outline) {
    const rnd = mulberry32(Math.round(f.line * 131 + f.a * 17 + f.b * 7 + (f.axis === 'h' ? 3 : 11) + f.out * 5) >>> 0);
    const len = f.b - f.a;
    const n = Math.round(len * 0.55);
    for (let i = 0; i < n; i++) {
      const t = f.a + 0.5 + rnd() * (len - 1);
      const off = f.line + f.out * (0.55 + rnd() * 0.35);
      const [x, z] = f.axis === 'h' ? [t, off] : [off, t];
      const scale = 0.35 + rnd() * 0.25;
      const rot = rnd() * 6.28;
      const tint = 0.85 + rnd() * 0.25;
      if (f.axis === 'h' && f.out > 0 && Math.abs(f.line - layout.southZ) < 1e-6 && Math.abs(x) < layout.plaza.x1 + 0.8) continue;
      out.push({ x, z, scale, rot, tint });
    }
  }
  return out;
}
