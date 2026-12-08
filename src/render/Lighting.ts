import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';

export interface LightingRig {
  sun: THREE.DirectionalLight;
  setShadowMapSize(size: number): void;
  dispose(): void;
}

/**
 * 柔和日光：暖色主光（含陰影）+ 天空半球光 + 低強度環境貼圖（讓金屬與石材有自然反射）。
 */
export function createLighting(scene: THREE.Scene, renderer: THREE.WebGLRenderer, extent: number): LightingRig {
  const hemi = new THREE.HemisphereLight('#dfe9f5', '#6f6248', 1.1);
  scene.add(hemi);

  const sun = new THREE.DirectionalLight('#fff0db', 2.6);
  sun.position.set(-22, 38, 14);
  sun.target.position.set(0, 0, 0);
  sun.castShadow = true;
  const cam = sun.shadow.camera;
  cam.left = -extent;
  cam.right = extent;
  cam.top = extent;
  cam.bottom = -extent;
  cam.near = 5;
  cam.far = 90;
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.02;
  sun.shadow.radius = 2;
  scene.add(sun, sun.target);

  const pmrem = new THREE.PMREMGenerator(renderer);
  const env = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  pmrem.dispose();
  scene.environment = env;
  scene.environmentIntensity = 0.32;

  return {
    sun,
    setShadowMapSize(size: number) {
      if (sun.shadow.mapSize.x === size) return;
      sun.shadow.mapSize.set(size, size);
      sun.shadow.map?.dispose();
      sun.shadow.map = null;
    },
    dispose() {
      env.dispose();
      sun.shadow.map?.dispose();
    },
  };
}
