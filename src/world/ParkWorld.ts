import * as THREE from 'three';
import { createMaterialLibrary, type MaterialLibrary } from '../art/materials';
import type { ParkLayout } from '../map/parkLayout';
import { buildBoundary } from './Boundary';
import { buildEntrance, entranceBushSpots, GATE_GAP_HALF } from './Entrance';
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
  private readonly materials: MaterialLibrary;

  constructor(park: ParkLayout) {
    const { map, entrance } = park;
    this.materials = createMaterialLibrary();
    this.scenery = createSceneryLayout(map.maxX);
    this.root.name = 'park-world';
    this.root.add(buildTerrain(this.materials, this.scenery));
    this.root.add(buildBoundary(this.materials, map.maxX, GATE_GAP_HALF));
    this.root.add(buildEntrance(this.materials, map, entrance, this.scenery));
    this.root.add(buildScenery(this.materials, this.scenery, entranceBushSpots(map.maxZ)));

    this.grid = createGridOverlay(map);
    this.root.add(this.grid);
    this.hover = new TileHighlight(map, { color: '#fffaf0', fill: 0.16, edge: 0.07, y: 0.016, name: 'hover-highlight' });
    this.selection = new TileHighlight(map, { color: '#f2c14e', fill: 0.24, edge: 0.1, y: 0.018, name: 'selection-highlight' });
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
    this.materials.dispose();
  }
}
