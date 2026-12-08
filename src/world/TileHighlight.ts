import * as THREE from 'three';
import type { GridMap, TileCoord } from '../map/GridMap';

const vertexShader = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const fragmentShader = /* glsl */ `
  varying vec2 vUv;
  uniform vec3 uColor;
  uniform float uFill;
  uniform float uEdge;
  uniform float uPulse;
  void main() {
    vec2 p = abs(vUv - 0.5) * 2.0;           // 0 中心 → 1 邊緣
    float d = 1.0 - max(p.x, p.y);            // 至邊緣距離
    float fw = fwidth(d);
    float edge = 1.0 - smoothstep(uEdge, uEdge + fw * 1.5, d);
    // 圓角：角落處淡出
    float corner = smoothstep(0.86, 1.0, min(p.x, p.y));
    edge *= 1.0 - corner * 0.85;
    float a = max(edge, uFill * (0.65 + 0.35 * uPulse));
    if (a < 0.003) discard;
    gl_FragColor = vec4(uColor, a);
  }
`;

/** 地格高亮（滑鼠預覽與選取兩種樣式），模型與邏輯分離，只依賴地格座標 */
export class TileHighlight {
  readonly mesh: THREE.Mesh;
  private readonly material: THREE.ShaderMaterial;
  private coord: TileCoord | null = null;

  constructor(
    private readonly map: GridMap,
    opts: { color: string; fill: number; edge: number; y: number; name: string },
  ) {
    const geo = new THREE.PlaneGeometry(map.tileSize, map.tileSize);
    geo.rotateX(-Math.PI / 2);
    this.material = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
      uniforms: {
        uColor: { value: new THREE.Color(opts.color) },
        uFill: { value: opts.fill },
        uEdge: { value: opts.edge },
        uPulse: { value: 1 },
      },
      vertexShader,
      fragmentShader,
    });
    this.mesh = new THREE.Mesh(geo, this.material);
    this.mesh.name = opts.name;
    this.mesh.position.y = opts.y;
    this.mesh.renderOrder = 3;
    this.mesh.visible = false;
  }

  get current(): TileCoord | null {
    return this.coord;
  }

  set(coord: TileCoord | null): void {
    this.coord = coord;
    if (!coord) {
      this.mesh.visible = false;
      return;
    }
    const c = this.map.tileCenter(coord.x, coord.z);
    this.mesh.position.x = c.x;
    this.mesh.position.z = c.z;
    this.mesh.visible = true;
  }

  update(time: number): void {
    this.material.uniforms.uPulse.value = 0.5 + 0.5 * Math.sin(time * 4);
  }
}
