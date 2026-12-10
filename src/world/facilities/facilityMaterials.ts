import * as THREE from 'three';
import { createStripeTexture } from '../../art/textures';

/** 設施模型專用材質（共用實例，低飽和寫實色調） */
export interface FacilityMaterials {
  paintRed: THREE.MeshStandardMaterial;
  paintCream: THREE.MeshStandardMaterial;
  paintTeal: THREE.MeshStandardMaterial;
  paintMustard: THREE.MeshStandardMaterial;
  paintNavy: THREE.MeshStandardMaterial;
  binGreen: THREE.MeshStandardMaterial;
  steelWhite: THREE.MeshStandardMaterial;
  woodBench: THREE.MeshStandardMaterial;
  woodDeck: THREE.MeshStandardMaterial;
  hull: THREE.MeshStandardMaterial;
  sail: THREE.MeshStandardMaterial;
  stoneWall: THREE.MeshStandardMaterial;
  slateRoof: THREE.MeshStandardMaterial;
  bun: THREE.MeshStandardMaterial;
  patty: THREE.MeshStandardMaterial;
  lettuce: THREE.MeshStandardMaterial;
  stripeRed: THREE.MeshStandardMaterial;
  stripeTeal: THREE.MeshStandardMaterial;
  canopyRed: THREE.MeshStandardMaterial;
  /** 摩天輪車廂外殼（白色底，以實例顏色上色） */
  cabinShell: THREE.MeshStandardMaterial;
  dispose(): void;
}

export function createFacilityMaterials(): FacilityMaterials {
  const std = (p: THREE.MeshStandardMaterialParameters) => new THREE.MeshStandardMaterial(p);
  const stripeRedTex = createStripeTexture('#a2443a', '#ece2cb', 2);
  stripeRedTex.repeat.set(4, 1);
  const stripeTealTex = createStripeTexture('#3d7372', '#ece2cb', 2);
  stripeTealTex.repeat.set(4, 1);
  const canopyTex = createStripeTexture('#a2443a', '#ece2cb', 2);
  canopyTex.repeat.set(12, 1);
  const mats = {
    paintRed: std({ color: '#9c4338', roughness: 0.55, metalness: 0.1 }),
    paintCream: std({ color: '#e7ddc6', roughness: 0.6 }),
    paintTeal: std({ color: '#3f7371', roughness: 0.55, metalness: 0.1 }),
    paintMustard: std({ color: '#c39a45', roughness: 0.55, metalness: 0.1 }),
    paintNavy: std({ color: '#33445c', roughness: 0.5, metalness: 0.25 }),
    binGreen: std({ color: '#2f4a3c', roughness: 0.5, metalness: 0.3 }),
    steelWhite: std({ color: '#dedbd3', roughness: 0.4, metalness: 0.45 }),
    woodBench: std({ color: '#8b6443', roughness: 0.75 }),
    woodDeck: std({ color: '#9a7a58', roughness: 0.8 }),
    hull: std({ color: '#6a4930', roughness: 0.7 }),
    sail: std({ color: '#ece5d3', roughness: 0.85, side: THREE.DoubleSide }),
    stoneWall: std({ color: '#bfae93', roughness: 0.85 }),
    slateRoof: std({ color: '#4e5458', roughness: 0.7 }),
    bun: std({ color: '#c88f4d', roughness: 0.65 }),
    patty: std({ color: '#5a3a28', roughness: 0.8 }),
    lettuce: std({ color: '#6f8f3e', roughness: 0.7 }),
    stripeRed: std({ map: stripeRedTex, roughness: 0.8, side: THREE.DoubleSide }),
    stripeTeal: std({ map: stripeTealTex, roughness: 0.8, side: THREE.DoubleSide }),
    canopyRed: std({ map: canopyTex, roughness: 0.75, side: THREE.DoubleSide }),
    cabinShell: std({ color: '#ffffff', roughness: 0.55, metalness: 0.1, side: THREE.DoubleSide }),
  };
  return {
    ...mats,
    dispose() {
      for (const m of Object.values(mats)) {
        m.map?.dispose();
        m.dispose();
      }
    },
  };
}
