import * as THREE from 'three';
import type { GridMap } from '../map/GridMap';

/**
 * 建造格線：單一平面 + 著色器繪製反鋸齒線條（1 次 Draw Call）。
 * 線條位置直接由 GridMap 的世界座標計算，與地格選取一致。
 */
export function createGridOverlay(map: GridMap): THREE.Mesh {
  const w = map.width * map.tileSize;
  const d = map.depth * map.tileSize;
  const geo = new THREE.PlaneGeometry(w, d);
  geo.rotateX(-Math.PI / 2);
  geo.translate(map.minX + w / 2, 0, map.minZ + d / 2);
  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    uniforms: {
      uOrigin: { value: new THREE.Vector2(map.minX, map.minZ) },
      uTile: { value: map.tileSize },
      uSize: { value: new THREE.Vector2(map.width, map.depth) },
      uColor: { value: new THREE.Color('#f4f1e6') },
      uOpacity: { value: 0.42 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vCell;
      uniform vec2 uOrigin;
      uniform float uTile;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vCell = (wp.xz - uOrigin) / uTile;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec2 vCell;
      uniform vec2 uSize;
      uniform vec3 uColor;
      uniform float uOpacity;
      void main() {
        vec2 fw = max(fwidth(vCell), vec2(1e-4));
        vec2 g = abs(fract(vCell - 0.5) - 0.5) / fw;
        float minor = 1.0 - min(min(g.x, g.y) / 1.1, 1.0);
        // 每 4 格加強，方便判讀距離
        vec2 g4 = abs(fract(vCell / 4.0 - 0.5) - 0.5) * 4.0 / fw;
        float major = 1.0 - min(min(g4.x, g4.y) / 1.5, 1.0);
        float a = max(minor * 0.75, major) * uOpacity;
        // 縮小時淡化細格線避免雜訊
        float density = clamp(1.6 - max(fw.x, fw.y) * 6.0, 0.25, 1.0);
        a *= mix(density, 1.0, major);
        if (a < 0.003) discard;
        gl_FragColor = vec4(uColor, a);
      }
    `,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'grid-overlay';
  // 高於道路鋪面（y≈0.022），格線在道路上仍可見
  mesh.position.y = 0.03;
  mesh.renderOrder = 2;
  mesh.frustumCulled = false;
  return mesh;
}
