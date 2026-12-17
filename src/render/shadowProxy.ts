import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/**
 * M11 陰影成本最佳化：陰影代理（shadow proxy）。
 *
 * 陰影 pass 只寫入深度，材質與貼圖不影響結果，但 three.js 仍為每個網格各發出一次 Draw Call。
 * 設施的靜態部件依材質合併後，每個剛體群組仍有 10–25 個網格；此處把同一父節點（同一剛體）下、
 * 會投射陰影的一般網格合併成一個只含位置的「陰影代理」，放在只有陰影相機看得到的圖層（SHADOW_LAYER），
 * 原網格改為不投射陰影。主畫面完全不變（代理不在主相機圖層、不參與射線選取），陰影形狀不變
 * （代理與原網格同一位置、隨同一個父節點移動）。單面／雙面材質分成兩個代理，維持原本的陰影面向規則。
 * InstancedMesh（重複部件、列車）維持原樣。
 */
export const SHADOW_LAYER = 1;

const PROXY_FRONT = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false, side: THREE.FrontSide });
const PROXY_DOUBLE = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false, side: THREE.DoubleSide });
PROXY_FRONT.name = 'shadow-proxy-front';
PROXY_DOUBLE.name = 'shadow-proxy-double';

export interface ProxyStats {
  /** 改由代理投射陰影的網格數 */
  merged: number;
  /** 建立的代理數 */
  proxies: number;
}

/** 讓陰影相機同時看到一般圖層與代理圖層（主相機只看圖層 0） */
export function enableShadowProxyLayer(light: THREE.DirectionalLight): void {
  light.shadow.camera.layers.enable(0);
  light.shadow.camera.layers.enable(SHADOW_LAYER);
}

function castsNormally(o: THREE.Object3D): o is THREE.Mesh {
  const m = o as THREE.Mesh;
  if (!m.isMesh || (m as THREE.InstancedMesh).isInstancedMesh || (m as THREE.SkinnedMesh).isSkinnedMesh) return false;
  if (!m.castShadow || !m.visible || Array.isArray(m.material)) return false;
  const mat = m.material as THREE.Material;
  if (!mat.visible || mat.transparent || mat.alphaTest > 0) return false;
  return !!m.geometry?.attributes.position && m.layers.isEnabled(0);
}

/**
 * 在 root 之下建立陰影代理（root 通常是模型原型；複製原型時代理一起複製並共用幾何）。
 * 同一父節點只有 1 個網格時不需要代理。重複呼叫不會重複建立（已處理的父節點會略過）。
 */
export function bakeShadowProxies(root: THREE.Object3D): ProxyStats {
  const buckets = new Map<THREE.Object3D, { front: THREE.Mesh[]; double: THREE.Mesh[] }>();
  root.traverse((o) => {
    if (!o.parent || o.userData.shadowProxy || !castsNormally(o)) return;
    if (o.parent.userData.hasShadowProxy) return;
    let b = buckets.get(o.parent);
    if (!b) buckets.set(o.parent, (b = { front: [], double: [] }));
    ((o.material as THREE.Material).side === THREE.FrontSide ? b.front : b.double).push(o);
  });
  const stats: ProxyStats = { merged: 0, proxies: 0 };
  for (const [parent, b] of buckets) {
    for (const [list, mat] of [
      [b.front, PROXY_FRONT],
      [b.double, PROXY_DOUBLE],
    ] as const) {
      if (list.length < 2) continue;
      const parts: THREE.BufferGeometry[] = [];
      for (const m of list) {
        if (m.matrixAutoUpdate) m.updateMatrix();
        const g = new THREE.BufferGeometry();
        const src = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry;
        g.setAttribute('position', src.attributes.position.clone());
        if (src !== m.geometry) src.dispose();
        g.applyMatrix4(m.matrix);
        parts.push(g);
      }
      const merged = mergeGeometries(parts, false);
      for (const g of parts) g.dispose();
      if (!merged) continue;
      merged.computeBoundingSphere();
      merged.computeBoundingBox();
      const proxy = new THREE.Mesh(merged, mat);
      proxy.name = 'shadow-proxy';
      proxy.userData.shadowProxy = true;
      proxy.castShadow = true;
      proxy.receiveShadow = false;
      proxy.layers.set(SHADOW_LAYER);
      proxy.matrixAutoUpdate = false;
      proxy.updateMatrix();
      parent.add(proxy);
      for (const m of list) m.castShadow = false;
      stats.merged += list.length;
      stats.proxies++;
    }
    parent.userData.hasShadowProxy = true;
  }
  bakeInstancedProxies(root, stats);
  return stats;
}

/**
 * 重複部件（InstancedMesh：咖啡杯、車輛、列車車廂、摩天輪吊廂…）每種材質各一個網格、共用同一組實例矩陣；
 * 陰影代理把同一部件的各材質合併成一個 InstancedMesh，並「共用」來源的實例矩陣屬性，
 * 動畫每影格寫入來源矩陣時代理自動跟著更新，不需要額外計算。
 */
function bakeInstancedProxies(root: THREE.Object3D, stats: ProxyStats): void {
  const buckets = new Map<string, { parent: THREE.Object3D; list: THREE.InstancedMesh[] }>();
  const ids = new Map<THREE.Object3D, number>();
  root.traverse((o) => {
    const im = o as THREE.InstancedMesh;
    if (!im.isInstancedMesh || !o.parent || o.userData.shadowProxy || !im.castShadow || !im.visible || Array.isArray(im.material)) return;
    const mat = im.material as THREE.Material;
    if (!mat.visible || mat.transparent || mat.alphaTest > 0 || !im.layers.isEnabled(0)) return;
    const part = (o.userData.inst as string | undefined) ?? (o.userData.coasterPart as string | undefined) ?? o.name;
    if (!ids.has(o.parent)) ids.set(o.parent, ids.size);
    const key = `${ids.get(o.parent)}|${part}|${im.count}|${mat.side === THREE.FrontSide ? 'f' : 'd'}`;
    let b = buckets.get(key);
    if (!b) buckets.set(key, (b = { parent: o.parent, list: [] }));
    b.list.push(im);
  });
  for (const { parent, list } of buckets.values()) {
    if (list.length < 2) continue;
    const src = list[0];
    const parts: THREE.BufferGeometry[] = [];
    for (const m of list) {
      if (m.matrixAutoUpdate) m.updateMatrix();
      const g = new THREE.BufferGeometry();
      const geo = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry;
      g.setAttribute('position', geo.attributes.position.clone());
      if (geo !== m.geometry) geo.dispose();
      g.applyMatrix4(m.matrix);
      parts.push(g);
    }
    const merged = mergeGeometries(parts, false);
    for (const g of parts) g.dispose();
    if (!merged) continue;
    merged.computeBoundingSphere();
    const side = (src.material as THREE.Material).side === THREE.FrontSide ? PROXY_FRONT : PROXY_DOUBLE;
    const proxy = new THREE.InstancedMesh(merged, side, src.count);
    proxy.instanceMatrix = src.instanceMatrix;
    proxy.name = 'shadow-proxy-inst';
    proxy.userData.shadowProxy = true;
    proxy.userData.instSource = parent.children.indexOf(src);
    proxy.castShadow = true;
    proxy.receiveShadow = false;
    proxy.frustumCulled = false;
    proxy.layers.set(SHADOW_LAYER);
    proxy.matrixAutoUpdate = false;
    proxy.updateMatrix();
    parent.add(proxy);
    for (const m of list) m.castShadow = false;
    stats.merged += list.length;
    stats.proxies++;
  }
}

/** 複製原型後重新連結：重複部件代理共用複本自己的實例矩陣（clone 會複製出獨立的矩陣屬性） */
export function relinkInstancedProxies(root: THREE.Object3D): void {
  root.traverse((o) => {
    const idx = o.userData.instSource as number | undefined;
    if (idx === undefined || !o.parent) return;
    const src = o.parent.children[idx] as THREE.InstancedMesh | undefined;
    if (src?.isInstancedMesh) (o as THREE.InstancedMesh).instanceMatrix = src.instanceMatrix;
  });
}
