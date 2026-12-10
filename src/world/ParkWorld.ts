import * as THREE from 'three';
import { createMaterialLibrary, type MaterialLibrary } from '../art/materials';
import type { ParkLayout } from '../map/parkLayout';
import { buildBoundary } from './Boundary';
import { BuildingsView } from './BuildingsView';
import { buildEntrance, entranceBushSpots, GATE_GAP_HALF } from './Entrance';
import { GuestsView } from './GuestsView';
import { LitterView } from './LitterView';
import { RideAlertView } from './RideAlertView';
import { createGridOverlay } from './GridOverlay';
import { buildScenery } from './Scenery';
import { createSceneryLayout, type SceneryLayout } from './sceneryLayout';
import { buildTerrain } from './Terrain';
import { TileHighlight } from './TileHighlight';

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
  private readonly materials: MaterialLibrary;

  constructor(park: ParkLayout, guestCapacity: number, staffCapacity: number) {
    const { map, entrance } = park;
    this.materials = createMaterialLibrary();
    this.scenery = createSceneryLayout(map.maxX);
    this.root.name = 'park-world';
    this.root.add(buildTerrain(this.materials, this.scenery));
    this.root.add(buildBoundary(this.materials, map.maxX, GATE_GAP_HALF));
    this.root.add(buildEntrance(this.materials, map, entrance, this.scenery));
    this.root.add(buildScenery(this.materials, this.scenery, entranceBushSpots(map.maxZ)));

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

    this.grid = createGridOverlay(map);
    this.root.add(this.grid);
    this.hover = new TileHighlight(map, { color: '#fffaf0', fill: 0.16, edge: 0.07, y: 0.034, name: 'hover-highlight' });
    this.selection = new TileHighlight(map, { color: '#f2c14e', fill: 0.24, edge: 0.1, y: 0.036, name: 'selection-highlight' });
    this.root.add(this.hover.mesh, this.selection.mesh);
  }

  /** 沙盤半寬（用於鏡頭限制與陰影範圍） */
  get extent(): number {
    return this.scenery.dioramaHalf;
  }

  update(time: number): void {
    this.selection.update(time);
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
    this.materials.dispose();
  }
}
