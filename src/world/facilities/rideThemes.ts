import * as THREE from 'three';
import type { MaterialLibrary } from '../../art/materials';
import { createStripeTexture } from '../../art/textures';
import type { RideSkin } from '../../rides/rideUpgrades';
import darkPlanksColor from '../../assets/textures/dark-planks-color.jpg';
import darkPlanksNormal from '../../assets/textures/dark-planks-normal.jpg';
import paintedWoodDetail from '../../assets/textures/painted-wood-detail.jpg';
import wornMetalDetail from '../../assets/textures/worn-metal-detail.jpg';
import type { FacilityMaterials } from './facilityMaterials';

/**
 * M08-B 遊樂設施外觀主題的材質組。模型 builder 只透過這些角色取用材質，
 * 因此同一套幾何（占地、出入口、座位、可動部件）可換成不同主題的配色與質感。
 *  - 經典原版：直接沿用既有的共用材質（不建立新的 GPU 資源）。
 *  - 海濱度假／蒸氣工業：第一次使用時建立一次，所有同主題的設施共用（貼圖亦共用）。
 * 外部貼圖（CC0，ambientCG）見 src/assets/textures/LICENSE.md。
 */
export interface RideThemeMats {
  readonly skin: RideSkin;
  /** 主色漆（座椅、頂飾、木馬鞍） */
  readonly primary: THREE.Material;
  /** 淺色漆（中柱、白色木馬、車廂頂） */
  readonly cream: THREE.Material;
  /** 輪圈等次要色 */
  readonly teal: THREE.Material;
  /** 支架／輪轂深色金屬 */
  readonly navy: THREE.Material;
  /** 飾帶 */
  readonly mustard: THREE.Material;
  /** 鋼構（摩天輪支架、輪輻、海盜船吊臂） */
  readonly steel: THREE.Material;
  /** 木材（深色木馬、桅杆） */
  readonly wood: THREE.Material;
  /** 平台木地板 */
  readonly deck: THREE.Material;
  readonly hull: THREE.Material;
  readonly sail: THREE.Material;
  /** 旋轉木馬頂棚（條紋帆布） */
  readonly canopy: THREE.Material;
  /** 欄杆、立柱與金屬飾件 */
  readonly brass: THREE.Material;
  readonly iron: THREE.Material;
  readonly flag: THREE.Material;
  readonly cabinShell: THREE.Material;
  readonly cabinColors: readonly string[];
  /** 主題裝飾用：強調色（救生圈紅帶／銅管）與繩索 */
  readonly accent: THREE.Material;
  readonly rope: THREE.Material;
}

const loader = new THREE.TextureLoader();
/** 載入中的外部貼圖數（縮圖等待貼圖載入完成後才渲染，避免黑色材質） */
let loadingTextures = 0;

function tex(url: string, repeat: number, srgb = true): THREE.Texture {
  loadingTextures++;
  const done = () => loadingTextures--;
  const t = loader.load(url, done, undefined, done);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(repeat, repeat);
  t.anisotropy = 4;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export class RideThemeLibrary {
  private readonly lib: MaterialLibrary;
  private readonly fm: FacilityMaterials;
  private readonly themes = new Map<RideSkin, RideThemeMats>();
  private readonly owned: THREE.Material[] = [];
  private readonly textures: THREE.Texture[] = [];

  constructor(lib: MaterialLibrary, fm: FacilityMaterials) {
    this.lib = lib;
    this.fm = fm;
  }

  get(skin: RideSkin): RideThemeMats {
    let t = this.themes.get(skin);
    if (!t) {
      t = skin === 'seaside' ? this.seaside() : skin === 'steam' ? this.steam() : this.classic();
      this.themes.set(skin, t);
    }
    return t;
  }

  /** 主題貼圖是否已全部載入 */
  get ready(): boolean {
    return loadingTextures === 0;
  }

  /** 目前已建立的主題材質數（效能統計） */
  get materialCount(): number {
    return this.owned.length;
  }

  private classic(): RideThemeMats {
    const { fm, lib } = this;
    return {
      skin: 'classic',
      primary: fm.paintRed,
      cream: fm.paintCream,
      teal: fm.paintTeal,
      navy: fm.paintNavy,
      mustard: fm.paintMustard,
      steel: fm.steelWhite,
      wood: fm.woodBench,
      deck: fm.woodDeck,
      hull: fm.hull,
      sail: fm.sail,
      canopy: fm.canopyRed,
      brass: lib.brass,
      iron: lib.ironPaint,
      flag: lib.flagRed,
      cabinShell: fm.cabinShell,
      cabinColors: ['#9c4338', '#3f7371', '#c39a45', '#4f6478'],
      accent: fm.paintRed,
      rope: fm.woodBench,
    };
  }

  private std(p: THREE.MeshStandardMaterialParameters): THREE.MeshStandardMaterial {
    const m = new THREE.MeshStandardMaterial(p);
    this.owned.push(m);
    return m;
  }

  private texture(url: string, repeat: number, srgb = true): THREE.Texture {
    const t = tex(url, repeat, srgb);
    this.textures.push(t);
    return t;
  }

  private stripe(a: string, b: string, repeat: number): THREE.Texture {
    const t = createStripeTexture(a, b, 2);
    t.repeat.set(repeat, 1);
    this.textures.push(t);
    return t;
  }

  /** 海濱度假：海軍藍漆鋼構與船身、奶油白漆、木棧道色木材（細節貼圖上色）、麻繩與救生圈紅 */
  private seaside(): RideThemeMats {
    const wood = this.texture(paintedWoodDetail, 2);
    const metal = this.texture(wornMetalDetail, 2);
    return {
      skin: 'seaside',
      primary: this.std({ color: '#3f6f98', roughness: 0.55, metalness: 0.05, map: wood }),
      cream: this.std({ color: '#f1ebdc', roughness: 0.6, map: wood }),
      teal: this.std({ color: '#7fb0c6', roughness: 0.45, metalness: 0.15, map: metal }),
      navy: this.std({ color: '#2d4c6c', roughness: 0.45, metalness: 0.3, map: metal }),
      mustard: this.std({ color: '#e1d2aa', roughness: 0.65 }),
      steel: this.std({ color: '#3f6a92', roughness: 0.42, metalness: 0.3, map: metal }),
      wood: this.std({ color: '#b79a76', roughness: 0.75, map: wood }),
      deck: this.std({ color: '#c8ac84', roughness: 0.82, map: wood }),
      hull: this.std({ color: '#36628c', roughness: 0.6, metalness: 0.05, map: wood }),
      sail: this.std({ color: '#f6f1e3', roughness: 0.85, side: THREE.DoubleSide }),
      canopy: this.std({ map: this.stripe('#3f6f98', '#f1ebdc', 12), roughness: 0.75, side: THREE.DoubleSide }),
      brass: this.std({ color: '#cbbd98', roughness: 0.45, metalness: 0.5 }),
      iron: this.std({ color: '#e9e7e0', roughness: 0.45, metalness: 0.4, map: metal }),
      flag: this.std({ color: '#3f6f98', roughness: 0.8, side: THREE.DoubleSide }),
      cabinShell: this.std({ color: '#ffffff', roughness: 0.55, metalness: 0.1, side: THREE.DoubleSide }),
      cabinColors: ['#3f6f98', '#b5493d', '#7fb0c6', '#d9b56a'],
      accent: this.std({ color: '#b5493d', roughness: 0.55 }),
      rope: this.std({ color: '#c8b48a', roughness: 0.9 }),
    };
  }

  /** 蒸氣工業：黃銅、深色金屬與深色木材（CC0 木紋＋法線）、暗紅與銅色 */
  private steam(): RideThemeMats {
    const planks = this.texture(darkPlanksColor, 1.5);
    const planksN = this.texture(darkPlanksNormal, 1.5, false);
    const metal = this.texture(wornMetalDetail, 2);
    const darkWood = (color: string) => this.std({ color, roughness: 0.72, map: planks, normalMap: planksN, normalScale: new THREE.Vector2(0.6, 0.6) });
    return {
      skin: 'steam',
      primary: this.std({ color: '#6a3328', roughness: 0.5, metalness: 0.25, map: metal }),
      cream: this.std({ color: '#b48a4a', roughness: 0.32, metalness: 0.85, map: metal }),
      teal: this.std({ color: '#3a3f3c', roughness: 0.4, metalness: 0.7, map: metal }),
      navy: this.std({ color: '#2a2b2e', roughness: 0.42, metalness: 0.7, map: metal }),
      mustard: this.std({ color: '#a8803f', roughness: 0.3, metalness: 0.9, map: metal }),
      steel: this.std({ color: '#55575a', roughness: 0.38, metalness: 0.75, map: metal }),
      wood: darkWood('#d8c8b6'),
      deck: darkWood('#e6d8c6'),
      hull: darkWood('#c8b29c'),
      sail: this.std({ color: '#8c7b5c', roughness: 0.9, side: THREE.DoubleSide }),
      canopy: this.std({ map: this.stripe('#5e2c24', '#a8803f', 12), roughness: 0.6, metalness: 0.2, side: THREE.DoubleSide }),
      brass: this.std({ color: '#c29a4f', roughness: 0.28, metalness: 0.95, map: metal }),
      iron: this.std({ color: '#232426', roughness: 0.4, metalness: 0.75, map: metal }),
      flag: this.std({ color: '#5e2c24', roughness: 0.8, side: THREE.DoubleSide }),
      cabinShell: this.std({ color: '#ffffff', roughness: 0.45, metalness: 0.45, side: THREE.DoubleSide, map: metal }),
      cabinColors: ['#6a3328', '#3a3f3c', '#8a6a3a', '#2f3a44'],
      accent: this.std({ color: '#a8643a', roughness: 0.3, metalness: 0.9, map: metal }),
      rope: this.std({ color: '#4a3a2c', roughness: 0.85 }),
    };
  }

  dispose(): void {
    for (const m of this.owned) m.dispose();
    for (const t of this.textures) t.dispose();
    this.owned.length = 0;
    this.textures.length = 0;
    this.themes.clear();
  }
}
