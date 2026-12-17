import { HeatmapView } from './HeatmapView';
import * as THREE from 'three';
import { createMaterialLibrary, type MaterialLibrary } from '../art/materials';
import type { ParkLayout } from '../map/parkLayout';
import { BuildingsView } from './BuildingsView';
import { buildEntrance, entranceBushSpots } from './Entrance';
import { GuestsView } from './GuestsView';
import { LitterView } from './LitterView';
import { RideAlertView } from './RideAlertView';
import { createGridOverlay } from './GridOverlay';
import { LandView } from './LandView';
import { SceneryView } from './Scenery';
import { createSceneryLayout, type SceneryLayout, type WorldRect } from './sceneryLayout';
import { buildTerrain } from './Terrain';
import { TileHighlight } from './TileHighlight';
import { bakeShadowProxies } from '../render/shadowProxy';

/**
 * 組合所有視覺元素。遊戲邏輯只與 GridMap 互動；
 * 此處的模型與材質可整體替換而不影響邏輯。
 */
export class ParkWorld {
  readonly root = new THREE.Group();
  readonly grid: THREE.Mesh;
  readonly hover: TileHighlight;
  readonly selection: TileHighlight;
  readonly scenery: SceneryLayout;
  /** 玩家建造的設施與道路 */
  readonly buildings: BuildingsView;
  /** 遊客人偶 */
  readonly guests: GuestsView;
  /** M07-A：清潔人員與地面垃圾 */
  readonly staff: GuestsView;
  readonly litter: LitterView;
  /** M07-B：故障／保養中設施的提示圖示 */
  readonly alerts: RideAlertView;
  /** M08-C：已擁有土地的草皮、圍籬、樹木與土地管理疊加層 */
  readonly land: LandView;
  /** M11：熱力圖覆蓋層（預設隱藏） */
  readonly heatmap: HeatmapView;
  readonly sceneryView: SceneryView;
  private readonly materials: MaterialLibrary;

  constructor(park: ParkLayout, guestCapacity: number, staffCapacity: number) {
    const { map, entrance, land } = park;
    this.materials = createMaterialLibrary();
    const init = land.rules.initial.map(([cx, cz]) => land.rect(land.id(cx, cz)));
    const initial: WorldRect = {
      x0: map.originX + Math.min(...init.map((r) => r.x0)),
      z0: map.originZ + Math.min(...init.map((r) => r.z0)),
      x1: map.originX + Math.max(...init.map((r) => r.x1)) + 1,
      z1: map.originZ + Math.max(...init.map((r) => r.z1)) + 1,
    };
    this.scenery = createSceneryLayout({ x0: map.minX, z0: map.minZ, x1: map.maxX, z1: map.maxZ }, initial);
    this.root.name = 'park-world';
    this.root.add(buildTerrain(this.materials, this.scenery));
    const gate = buildEntrance(this.materials, map, entrance, this.scenery);
    // M11：入口的靜態網格以陰影代理投射陰影（主畫面不變）
    bakeShadowProxies(gate);
    this.root.add(gate);
    this.sceneryView = new SceneryView(this.materials, this.scenery, entranceBushSpots(map.maxZ));
    this.root.add(this.sceneryView.group);
    this.land = new LandView(this.materials, map, land, this.scenery, this.sceneryView);
    this.root.add(this.land.root);

    this.buildings = new BuildingsView(map, this.materials);
    this.root.add(this.buildings.root);

    this.guests = new GuestsView(map, guestCapacity, entrance.z0 + 0.3);
    this.root.add(this.guests.root);
    this.staff = new GuestsView(map, staffCapacity, entrance.z0 + 0.3, 'janitor');
    this.root.add(this.staff.root);
    this.litter = new LitterView(map);
    this.root.add(this.litter.root);
    this.alerts = new RideAlertView(map);
    this.root.add(this.alerts.root);
    this.heatmap = new HeatmapView(map);
    this.root.add(this.heatmap.mesh);

    this.grid = createGridOverlay(map, this.land.mask);
    this.root.add(this.grid);
    this.hover = new TileHighlight(map, { color: '#fffaf0', fill: 0.16, edge: 0.07, y: 0.034, name: 'hover-highlight' });
    this.selection = new TileHighlight(map, { color: '#f2c14e', fill: 0.24, edge: 0.1, y: 0.036, name: 'selection-highlight' });
    this.root.add(this.hover.mesh, this.selection.mesh);
  }

  /** 初始陰影範圍半寬（原有園區＋外圍；擴建後由 Game 依已擁有土地調整） */
  get extent(): number {
    const r = this.land.ownedRect();
    return Math.max(r.x1 - r.x0, r.z1 - r.z0) / 2 + 8;
  }

  update(time: number): void {
    this.selection.update(time);
    this.land.update(time);
  }

  dispose(): void {
    this.root.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        o.geometry.dispose();
        if (o.material instanceof THREE.ShaderMaterial) o.material.dispose();
      }
    });
    this.buildings.dispose();
    this.guests.dispose();
    this.staff.dispose();
    this.litter.dispose();
    this.alerts.dispose();
    this.land.dispose();
    this.materials.dispose();
  }
}
