import * as THREE from 'three';
import type { Quality } from '../state/Settings';
import { createLighting, type LightingRig } from './Lighting';

export interface QualityProfile {
  maxPixelRatio: number;
  shadowMapSize: number;
}

/** 低／高畫質設定：低畫質降低渲染解析度與陰影貼圖尺寸 */
export const QUALITY_PROFILES: Record<Quality, QualityProfile> = {
  low: { maxPixelRatio: 1, shadowMapSize: 1024 },
  high: { maxPixelRatio: 2, shadowMapSize: 2048 },
};

export class WebGLUnavailableError extends Error {}

/** 檢查瀏覽器是否支援 WebGL 2（three.js 目前版本的需求） */
export function isWebGL2Available(): boolean {
  try {
    const c = document.createElement('canvas');
    return !!c.getContext('webgl2');
  } catch {
    return false;
  }
}

export class RenderSystem {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly lighting: LightingRig;
  private quality: Quality = 'high';
  private width = 1;
  private height = 1;

  constructor(container: HTMLElement, shadowExtent: number) {
    if (!isWebGL2Available()) throw new WebGLUnavailableError('WebGL2 unavailable');
    try {
      this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance', stencil: false });
    } catch (err) {
      throw new WebGLUnavailableError(String(err));
    }
    const r = this.renderer;
    r.outputColorSpace = THREE.SRGBColorSpace;
    r.toneMapping = THREE.AgXToneMapping;
    r.toneMappingExposure = 1.05;
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFShadowMap;
    r.info.autoReset = true;
    r.domElement.className = 'game-canvas';
    r.domElement.setAttribute('aria-label', '遊樂園場景');
    container.appendChild(r.domElement);

    this.scene.background = new THREE.Color('#d5cfc4');
    this.lighting = createLighting(this.scene, r, shadowExtent);
  }

  get canvas(): HTMLCanvasElement {
    return this.renderer.domElement;
  }

  get pixelRatio(): number {
    return this.renderer.getPixelRatio();
  }

  get size(): { width: number; height: number } {
    return { width: this.width, height: this.height };
  }

  setQuality(q: Quality): void {
    this.quality = q;
    const profile = QUALITY_PROFILES[q];
    this.lighting.setShadowMapSize(profile.shadowMapSize);
    this.applyPixelRatio();
  }

  get currentQuality(): Quality {
    return this.quality;
  }

  resize(width: number, height: number): void {
    this.width = Math.max(1, Math.floor(width));
    this.height = Math.max(1, Math.floor(height));
    this.applyPixelRatio();
  }

  private applyPixelRatio(): void {
    const dpr = window.devicePixelRatio || 1;
    this.renderer.setPixelRatio(Math.min(dpr, QUALITY_PROFILES[this.quality].maxPixelRatio));
    this.renderer.setSize(this.width, this.height, false);
  }

  render(camera: THREE.Camera): void {
    this.renderer.render(this.scene, camera);
  }
}
