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

  /**
   * 合併為網格群組。
   *  - 預設：每種材質一個網格（原行為）。
   *  - `palette`（M11）：只差在顏色／粗糙度／金屬度的材質合併為一個「調色盤材質」，顏色（sRGB 8 位元，
   *    與材質原本的十六進位色完全相同）與粗糙度／金屬度存為頂點屬性，外觀不變但 Draw Calls 減少。
   *    `separate` 中的材質不合併（例如使用逐實例顏色的車廂外殼）。
   *  - `shadowProxy`（M11）：所有網格另外合併為一個只畫進陰影貼圖的網格（圖層 1），可見網格不再各自投影，
   *    陰影繪製由每種材質一次降為一次。
   */
  build(
    name: string,
    opts: { castShadow?: boolean; receiveShadow?: boolean; palette?: boolean; separate?: ReadonlySet<THREE.Material>; shadowProxy?: boolean } = {},
  ): THREE.Group {
    const group = new THREE.Group();
    group.name = name;
    const cast = opts.castShadow ?? true;
    // 依材質簽章分組（palette 才合併不同顏色的材質）
    const buckets = new Map<string, THREE.Material[]>();
    for (const material of this.groups.keys()) {
      const key = opts.palette && !opts.separate?.has(material) ? paletteKey(material) : null;
      const k = key ?? `#${material.uuid}`;
      const list = buckets.get(k) ?? [];
      list.push(material);
      buckets.set(k, list);
    }
    // 陰影代理依材質面向分開（單面材質的陰影以背面繪製、雙面材質雙面繪製，與原本相同）
    const shadowParts = new Map<THREE.Side, THREE.BufferGeometry[]>();
    for (const [key, mats] of buckets) {
      let merged: THREE.BufferGeometry | null;
      let material: THREE.Material;
      if (mats.length === 1) {
        material = mats[0];
        const list = this.groups.get(material)!;
        merged = mergeGeometries(list, false);
        for (const g of list) g.dispose();
      } else {
        material = paletteMaterial(key, mats[0] as THREE.MeshStandardMaterial);
        const all: THREE.BufferGeometry[] = [];
        for (const m of mats) {
          const list = this.groups.get(m)!;
          const std = m as THREE.MeshStandardMaterial;
          std.color.getRGB(_rgb, THREE.SRGBColorSpace);
          const col = [Math.round(_rgb.r * 255), Math.round(_rgb.g * 255), Math.round(_rgb.b * 255)];
          const rm = [Math.round(std.roughness * 65535), Math.round(std.metalness * 65535)];
          for (const g of list) {
            const n = g.attributes.position.count;
            const c = new Uint8Array(n * 3);
            const r = new Uint16Array(n * 2);
            for (let i = 0; i < n; i++) {
              c[i * 3] = col[0];
              c[i * 3 + 1] = col[1];
              c[i * 3 + 2] = col[2];
              r[i * 2] = rm[0];
              r[i * 2 + 1] = rm[1];
            }
            g.setAttribute('aCol', new THREE.BufferAttribute(c, 3, true));
            g.setAttribute('aRM', new THREE.BufferAttribute(r, 2, true));
            all.push(g);
          }
        }
        merged = mergeGeometries(all, false);
        for (const g of all) g.dispose();
      }
      if (!merged) continue;
      merged.computeBoundingSphere();
      const mesh = new THREE.Mesh(merged, material);
      mesh.castShadow = cast && !opts.shadowProxy;
      mesh.receiveShadow = opts.receiveShadow ?? true;
      if (opts.shadowProxy) mesh.userData.shadowByProxy = true;
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      group.add(mesh);
      if (opts.shadowProxy && cast) {
        const side = material.side === THREE.DoubleSide ? THREE.DoubleSide : material.side;
        const list = shadowParts.get(side) ?? [];
        list.push(merged);
        shadowParts.set(side, list);
      }
    }
    this.groups.clear();
    for (const [side, parts] of shadowParts) group.add(shadowProxyMesh(parts, `${name}-shadow`, side));
    return group;
  }
}

/** 陰影專用圖層：主鏡頭（圖層 0）不畫，只在太陽陰影鏡頭（圖層 0＋1）畫 */
export const SHADOW_ONLY_LAYER = 1;
const _rgb = { r: 0, g: 0, b: 0 };

/** 由多個幾何的頂點位置建立只投影的網格（不需要法線／UV） */
export function shadowProxyMesh(parts: readonly THREE.BufferGeometry[], name: string, side: THREE.Side = THREE.FrontSide): THREE.Mesh {
  let n = 0;
  for (const g of parts) n += g.index ? g.index.count : g.attributes.position.count;
  const pos = new Float32Array(n * 3);
  let o = 0;
  for (const g of parts) {
    const p = g.attributes.position;
    const idx = g.index;
    const count = idx ? idx.count : p.count;
    for (let i = 0; i < count; i++) {
      const v = idx ? idx.getX(i) : i;
      pos[o++] = p.getX(v);
      pos[o++] = p.getY(v);
      pos[o++] = p.getZ(v);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.computeBoundingSphere();
  const mesh = new THREE.Mesh(geo, shadowProxyMaterial(side));
  mesh.name = name;
  mesh.castShadow = true;
  mesh.receiveShadow = false;
  mesh.layers.set(SHADOW_ONLY_LAYER);
  mesh.userData.shadowProxy = true;
  mesh.matrixAutoUpdate = false;
  mesh.updateMatrix();
  return mesh;
}

/** 陰影代理的材質（主鏡頭不會畫到；面向與原材質相同，陰影貼圖的繪製方式不變） */
const proxyMats = new Map<THREE.Side, THREE.MeshBasicMaterial>();
export function shadowProxyMaterial(side: THREE.Side): THREE.MeshBasicMaterial {
  let m = proxyMats.get(side);
  if (!m) {
    m = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false, side });
    m.name = `shadow-proxy-${side}`;
    proxyMats.set(side, m);
  }
  return m;
}

/** 可合併到調色盤材質的簽章（null＝不合併）：除顏色／粗糙度／金屬度外的所有外觀參數 */
function paletteKey(m: THREE.Material): string | null {
  const s = m as THREE.MeshStandardMaterial;
  if (!s.isMeshStandardMaterial || (m as THREE.MeshPhysicalMaterial).isMeshPhysicalMaterial) return null;
  if (s.vertexColors || s.roughnessMap || s.metalnessMap || s.envMap || s.lightMap || s.aoMap || s.alphaMap || s.wireframe) return null;
  if (m.onBeforeCompile.toString() !== THREE.Material.prototype.onBeforeCompile.toString()) return null;
  const tex = (t: THREE.Texture | null) => (t ? t.uuid : '-');
  return [
    'std',
    tex(s.map),
    tex(s.normalMap),
    s.normalMap ? `${s.normalScale.x},${s.normalScale.y}` : '',
    tex(s.emissiveMap),
    s.emissive.getHexString(),
    s.emissiveIntensity,
    tex(s.bumpMap),
    s.bumpScale,
    s.side,
    s.transparent ? 1 : 0,
    s.opacity,
    s.alphaTest,
    s.depthWrite ? 1 : 0,
    s.depthTest ? 1 : 0,
    s.flatShading ? 1 : 0,
    s.polygonOffset ? `${s.polygonOffsetFactor},${s.polygonOffsetUnits}` : '',
    s.toneMapped ? 1 : 0,
    s.fog ? 1 : 0,
    s.envMapIntensity,
  ].join('|');
}

const paletteCache = new Map<string, THREE.MeshStandardMaterial>();

/** 調色盤材質：以頂點屬性 aCol（sRGB 8 位元）與 aRM（粗糙度、金屬度）取代材質的顏色與數值（同簽章共用） */
function paletteMaterial(key: string, base: THREE.MeshStandardMaterial): THREE.MeshStandardMaterial {
  const hit = paletteCache.get(key);
  if (hit) return hit;
  const m = base.clone();
  m.name = `palette(${base.name || base.uuid.slice(0, 6)})`;
  m.color.set(1, 1, 1);
  m.roughness = 1;
  m.metalness = 1;
  m.userData.palette = true;
  m.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('void main() {', 'attribute vec3 aCol;\nattribute vec2 aRM;\nvarying vec3 vPalCol;\nvarying vec2 vPalRM;\nvoid main() {\n\tvPalCol = mix( aCol / 12.92, pow( ( aCol + 0.055 ) / 1.055, vec3( 2.4 ) ), step( vec3( 0.04045 ), aCol ) );\n\tvPalRM = aRM;');
    shader.fragmentShader = shader.fragmentShader
      .replace('void main() {', 'varying vec3 vPalCol;\nvarying vec2 vPalRM;\nvoid main() {')
      .replace('vec4 diffuseColor = vec4( diffuse, opacity );', 'vec4 diffuseColor = vec4( diffuse * vPalCol, opacity );')
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\n\troughnessFactor *= vPalRM.x;')
      .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\n\tmetalnessFactor *= vPalRM.y;');
  };
  m.customProgramCacheKey = () => 'tpt-palette-v1';
  paletteCache.set(key, m);
  return m;
}

/** 調色盤材質數（效能統計） */
export function paletteMaterialCount(): number {
  return paletteCache.size;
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
