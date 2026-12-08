import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

const KEEP = new Set(['position', 'normal', 'uv']);

/**
 * 依材質合併靜態幾何，以減少 Draw Calls。
 * 只保留 position / normal / uv 屬性，合併前統一轉為非索引幾何。
 */
export class StaticBatcher {
  private readonly groups = new Map<THREE.Material, THREE.BufferGeometry[]>();
  private readonly tmp = new THREE.Matrix4();

  add(geometry: THREE.BufferGeometry, material: THREE.Material, matrix?: THREE.Matrix4): void {
    const g = geometry.index ? geometry.toNonIndexed() : geometry.clone();
    for (const name of Object.keys(g.attributes)) if (!KEEP.has(name)) g.deleteAttribute(name);
    if (!g.attributes.normal) g.computeVertexNormals();
    if (!g.attributes.uv) {
      const count = g.attributes.position.count;
      g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(count * 2), 2));
    }
    g.clearGroups();
    if (matrix) g.applyMatrix4(matrix);
    let list = this.groups.get(material);
    if (!list) this.groups.set(material, (list = []));
    list.push(g);
  }

  /** 以位置、Y 軸旋轉與縮放加入 */
  addAt(
    geometry: THREE.BufferGeometry,
    material: THREE.Material,
    x: number,
    y: number,
    z: number,
    rotY = 0,
    sx = 1,
    sy = 1,
    sz = 1,
  ): void {
    this.tmp.compose(
      new THREE.Vector3(x, y, z),
      new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), rotY),
      new THREE.Vector3(sx, sy, sz),
    );
    this.add(geometry, material, this.tmp);
  }

  build(name: string, opts: { castShadow?: boolean; receiveShadow?: boolean } = {}): THREE.Group {
    const group = new THREE.Group();
    group.name = name;
    for (const [material, list] of this.groups) {
      const merged = mergeGeometries(list, false);
      for (const g of list) g.dispose();
      if (!merged) continue;
      merged.computeBoundingSphere();
      const mesh = new THREE.Mesh(merged, material);
      mesh.castShadow = opts.castShadow ?? true;
      mesh.receiveShadow = opts.receiveShadow ?? true;
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      group.add(mesh);
    }
    this.groups.clear();
    return group;
  }
}

/** 建立平面（XZ）矩形，UV 使用世界座標（單位：世界單位），可配合貼圖 repeat 呈現一致密度 */
export function worldPlane(x0: number, z0: number, x1: number, z1: number, y: number, segX = 1, segZ = 1): THREE.BufferGeometry {
  const w = x1 - x0;
  const d = z1 - z0;
  const g = new THREE.PlaneGeometry(w, d, segX, segZ);
  g.rotateX(-Math.PI / 2);
  g.translate(x0 + w / 2, y, z0 + d / 2);
  const pos = g.attributes.position;
  const uv = g.attributes.uv;
  for (let i = 0; i < pos.count; i++) uv.setXY(i, pos.getX(i), -pos.getZ(i));
  return g;
}
