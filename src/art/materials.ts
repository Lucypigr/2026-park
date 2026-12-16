import * as THREE from 'three';
import {
  createAsphaltTexture,
  createGrassTextures,
  createPavingTextures,
  createSignTexture,
  createSoilTexture,
  createWoodTexture,
} from './textures';

/**
 * 共用材質庫。所有模型透過名稱取得材質，重複物件共用同一材質實例，
 * 未來可在此替換為正式美術貼圖而不影響遊戲邏輯。
 */
export interface MaterialLibrary {
  lawn: THREE.MeshStandardMaterial;
  meadow: THREE.MeshStandardMaterial;
  paving: THREE.MeshStandardMaterial;
  asphalt: THREE.MeshStandardMaterial;
  curbStone: THREE.MeshStandardMaterial;
  sandstone: THREE.MeshStandardMaterial;
  plaster: THREE.MeshStandardMaterial;
  ironPaint: THREE.MeshStandardMaterial;
  brass: THREE.MeshStandardMaterial;
  roofGreen: THREE.MeshStandardMaterial;
  glass: THREE.MeshStandardMaterial;
  lampGlass: THREE.MeshStandardMaterial;
  bark: THREE.MeshStandardMaterial;
  foliage: THREE.MeshStandardMaterial;
  plinthWood: THREE.MeshStandardMaterial;
  soil: THREE.MeshStandardMaterial;
  table: THREE.MeshStandardMaterial;
  signBoard: THREE.MeshStandardMaterial;
  plaque: THREE.MeshStandardMaterial;
  flagRed: THREE.MeshStandardMaterial;
  flagCream: THREE.MeshStandardMaterial;
  roadPaint: THREE.MeshStandardMaterial;
  /** M11 專用排隊道路鋪面（紅褐色、與公共道路區分） */
  queueGround: THREE.MeshStandardMaterial;
  /** M11 排隊欄杆（霧面鋼管） */
  queueRail: THREE.MeshStandardMaterial;
  dispose(): void;
}

export function createMaterialLibrary(): MaterialLibrary {
  const lawnTex = createGrassTextures({ seed: 4, light: '#8aa35a', dark: '#5f7d3c', dry: '#a59a5c' });
  lawnTex.map.repeat.set(1 / 3, 1 / 3);
  lawnTex.normalMap.repeat.set(1 / 3, 1 / 3);
  const meadowTex = createGrassTextures({ seed: 9, light: '#7c8f4c', dark: '#4f6531', dry: '#9b8c55' });
  meadowTex.map.repeat.set(1 / 3, 1 / 3);
  meadowTex.normalMap.repeat.set(1 / 3, 1 / 3);
  const paveTex = createPavingTextures();
  paveTex.map.repeat.set(1 / 1.2, 1 / 1.2);
  paveTex.normalMap.repeat.set(1 / 1.2, 1 / 1.2);
  const asphaltTex = createAsphaltTexture();
  asphaltTex.repeat.set(1 / 3, 1 / 3);
  const woodTex = createWoodTexture();
  woodTex.repeat.set(1 / 6, 1);
  const soilTex = createSoilTexture();
  soilTex.repeat.set(1 / 6, 1);
  const signTex = createSignTexture({
    width: 1024,
    height: 256,
    bg: '#1f3b33',
    fg: '#efe6cf',
    border: '#b9975b',
    lines: [{ text: 'TINY PARK', size: 118, weight: '700', spacing: 14 }],
  });
  const plaqueTex = createSignTexture({
    width: 1024,
    height: 160,
    bg: '#a8874f',
    fg: '#2b2216',
    lines: [{ text: 'TINY PARK TYCOON  ·  EST. 2026', size: 64, weight: '600', spacing: 6 }],
  });

  const std = (p: THREE.MeshStandardMaterialParameters) => new THREE.MeshStandardMaterial(p);
  const nScale = new THREE.Vector2(0.6, 0.6);

  const lib: Omit<MaterialLibrary, 'dispose'> = {
    lawn: std({ map: lawnTex.map, normalMap: lawnTex.normalMap, normalScale: nScale, roughness: 0.95, vertexColors: true }),
    meadow: std({ map: meadowTex.map, normalMap: meadowTex.normalMap, normalScale: nScale, roughness: 0.97, vertexColors: true }),
    paving: std({ map: paveTex.map, normalMap: paveTex.normalMap, normalScale: new THREE.Vector2(0.8, 0.8), roughness: 0.85 }),
    asphalt: std({ map: asphaltTex, roughness: 0.92, color: '#d6d6d6' }),
    curbStone: std({ color: '#b5ad9f', roughness: 0.8 }),
    sandstone: std({ color: '#cbbb9c', roughness: 0.78 }),
    plaster: std({ color: '#e4dccb', roughness: 0.85 }),
    ironPaint: std({ color: '#262b29', roughness: 0.45, metalness: 0.6 }),
    brass: std({ color: '#b08d57', roughness: 0.35, metalness: 0.9 }),
    roofGreen: std({ color: '#3f5d4e', roughness: 0.6, metalness: 0.2 }),
    glass: std({ color: '#2d3d45', roughness: 0.12, metalness: 0.3 }),
    lampGlass: std({ color: '#f3e6c4', roughness: 0.3, emissive: '#5a4a28', emissiveIntensity: 0.4 }),
    bark: std({ color: '#5b4635', roughness: 0.95 }),
    foliage: std({ color: '#ffffff', roughness: 0.92, vertexColors: true }),
    plinthWood: std({ map: woodTex, roughness: 0.55, color: '#f0e6dc' }),
    soil: std({ map: soilTex, roughness: 1 }),
    table: std({ color: '#cfc8bc', roughness: 0.9 }),
    signBoard: std({ map: signTex, roughness: 0.55 }),
    plaque: std({ map: plaqueTex, roughness: 0.35, metalness: 0.6 }),
    flagRed: std({ color: '#9c3b33', roughness: 0.8, side: THREE.DoubleSide }),
    flagCream: std({ color: '#e8dfc8', roughness: 0.8, side: THREE.DoubleSide }),
    roadPaint: std({ color: '#e9e4d6', roughness: 0.7 }),
    queueGround: std({ map: asphaltTex, color: '#b9876c', roughness: 0.9 }),
    queueRail: std({ color: '#9aa0a3', roughness: 0.38, metalness: 0.75 }),
  };
  const textures = [
    lawnTex.map, lawnTex.normalMap, meadowTex.map, meadowTex.normalMap, paveTex.map, paveTex.normalMap,
    asphaltTex, woodTex, soilTex, signTex, plaqueTex,
  ];
  return {
    ...lib,
    dispose() {
      for (const m of Object.values(lib)) m.dispose();
      for (const t of textures) t.dispose();
    },
  };
}
