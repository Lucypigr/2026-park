import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import type { MaterialLibrary } from '../art/materials';
import type { EntranceArea } from '../map/parkLayout';
import type { GridMap } from '../map/GridMap';
import type { SceneryLayout } from './sceneryLayout';
import { MEADOW_Y } from './Terrain';
import { StaticBatcher, worldPlane } from './StaticBatcher';

/** 入口大門柱中心與半寬；圍籬在此處斷開 */
export const GATE_PILLAR_X = 2.3;
export const GATE_PILLAR_HALF = 0.3;
export const GATE_GAP_HALF = GATE_PILLAR_X + GATE_PILLAR_HALF + 0.02;
const PAVE_Y = 0.004;

function archShape(halfW: number, yBottom: number, yShoulder: number, yCrown: number): THREE.Shape {
  const s = new THREE.Shape();
  s.moveTo(-halfW, yBottom);
  s.lineTo(halfW, yBottom);
  s.lineTo(halfW, yShoulder);
  s.quadraticCurveTo(0, yCrown + (yCrown - yShoulder), -halfW, yShoulder);
  s.lineTo(-halfW, yBottom);
  return s;
}

/**
 * 固定遊樂園入口（南側土地邊緣中央）：石柱大門、拱形招牌、驗票閘道、
 * 售票亭、旗桿、路燈、入口廣場與外部道路。
 */
export function buildEntrance(
  lib: MaterialLibrary,
  map: GridMap,
  entrance: EntranceArea,
  layout: SceneryLayout,
): THREE.Group {
  const group = new THREE.Group();
  group.name = 'entrance';
  const b = new StaticBatcher();
  const edgeZ = map.maxZ;

  // —— 地面鋪面 ——
  const ex0 = map.originX + entrance.x0 * map.tileSize;
  const ex1 = map.originX + (entrance.x1 + 1) * map.tileSize;
  const ez0 = map.originZ + entrance.z0 * map.tileSize;
  b.add(worldPlane(ex0, ez0, ex1, edgeZ, PAVE_Y), lib.paving);
  const p = layout.plaza;
  b.add(worldPlane(-GATE_GAP_HALF, edgeZ, GATE_GAP_HALF, p.z0, PAVE_Y), lib.paving);
  b.add(worldPlane(p.x0, p.z0, p.x1, p.z1, PAVE_Y), lib.paving);
  // 廣場兩側石材收邊
  const edgeH = PAVE_Y + 0.012 - MEADOW_Y;
  const pEdge = new RoundedBoxGeometry(0.14, edgeH, p.z1 - p.z0, 2, 0.01);
  b.addAt(pEdge, lib.curbStone, p.x0 - 0.07, MEADOW_Y + edgeH / 2, (p.z0 + p.z1) / 2);
  b.addAt(pEdge, lib.curbStone, p.x1 + 0.07, MEADOW_Y + edgeH / 2, (p.z0 + p.z1) / 2);
  const pEdge2 = new RoundedBoxGeometry(p.x1 - GATE_GAP_HALF, edgeH, 0.14, 2, 0.01);
  b.addAt(pEdge2, lib.curbStone, -(GATE_GAP_HALF + p.x1) / 2, MEADOW_Y + edgeH / 2, p.z0 - 0.02);
  b.addAt(pEdge2, lib.curbStone, (GATE_GAP_HALF + p.x1) / 2, MEADOW_Y + edgeH / 2, p.z0 - 0.02);

  // —— 外部道路 ——
  const r = layout.road;
  const dr = layout.diorama;
  const roadY = MEADOW_Y + 0.008;
  b.add(worldPlane(dr.x0, r.z0, dr.x1, r.z1, roadY), lib.asphalt);
  const roadCurb = new RoundedBoxGeometry(dr.x1 - dr.x0, 0.05, 0.12, 2, 0.01);
  b.addAt(roadCurb, lib.curbStone, (dr.x0 + dr.x1) / 2, MEADOW_Y + 0.02, r.z0 - 0.02);
  b.addAt(roadCurb, lib.curbStone, (dr.x0 + dr.x1) / 2, MEADOW_Y + 0.02, r.z1 + 0.06);
  const dash = worldPlane(-0.45, -0.035, 0.45, 0.035, 0);
  // 虛線以 x = 0 為基準對齊（與原有沙盤相同的相位）
  for (let x = dr.x0 + 0.8 + ((((-dr.x0 - 24) % 1.8) + 1.8) % 1.8); x < dr.x1 - 0.5; x += 1.8) if (Math.abs(x) > 2.2) b.addAt(dash, lib.roadPaint, x, roadY + 0.002, (r.z0 + r.z1) / 2);
  // 斑馬線
  const stripe = worldPlane(-0.12, -0.5, 0.12, 0.5, 0);
  for (let i = -4; i <= 4; i++) b.addAt(stripe, lib.roadPaint, i * 0.4, roadY + 0.002, (r.z0 + r.z1) / 2, 0, 1, 1, (r.z1 - r.z0 - 0.5) / 1);

  // —— 大門石柱 ——
  const pillarH = 1.75;
  const base = new RoundedBoxGeometry(GATE_PILLAR_HALF * 2 + 0.1, 0.22, GATE_PILLAR_HALF * 2 + 0.1, 3, 0.03);
  const shaft = new RoundedBoxGeometry(GATE_PILLAR_HALF * 2, pillarH, GATE_PILLAR_HALF * 2, 3, 0.04);
  const band = new RoundedBoxGeometry(GATE_PILLAR_HALF * 2 + 0.05, 0.06, GATE_PILLAR_HALF * 2 + 0.05, 2, 0.02);
  const cap = new RoundedBoxGeometry(GATE_PILLAR_HALF * 2 + 0.14, 0.12, GATE_PILLAR_HALF * 2 + 0.14, 3, 0.04);
  const lanternPost = new THREE.CylinderGeometry(0.035, 0.05, 0.2, 12);
  const lantern = new THREE.SphereGeometry(0.13, 20, 14);
  const lanternTop = new THREE.ConeGeometry(0.1, 0.08, 16);
  for (const sx of [-1, 1]) {
    const x = sx * GATE_PILLAR_X;
    const z = edgeZ + 0.12;
    b.addAt(base, lib.curbStone, x, 0.11, z);
    b.addAt(shaft, lib.sandstone, x, pillarH / 2 + 0.05, z);
    b.addAt(band, lib.curbStone, x, 0.65, z);
    b.addAt(cap, lib.curbStone, x, pillarH + 0.08, z);
    b.addAt(lanternPost, lib.ironPaint, x, pillarH + 0.24, z);
    b.addAt(lantern, lib.lampGlass, x, pillarH + 0.44, z);
    b.addAt(lanternTop, lib.ironPaint, x, pillarH + 0.58, z);
  }

  // —— 拱形招牌 ——
  const archHalf = GATE_PILLAR_X - GATE_PILLAR_HALF + 0.08;
  const arch = new THREE.ExtrudeGeometry(archShape(archHalf, 1.28, 1.78, 2.02), {
    depth: 0.1,
    bevelEnabled: true,
    bevelThickness: 0.02,
    bevelSize: 0.02,
    bevelSegments: 2,
    curveSegments: 28,
  });
  arch.translate(0, 0, -0.05);
  b.addAt(arch, lib.roofGreen, 0, 0, edgeZ + 0.12);
  const signFace = new THREE.PlaneGeometry(3.4, 0.425);
  b.addAt(signFace, lib.signBoard, 0, 1.53, edgeZ + 0.12 + 0.071);
  b.addAt(signFace, lib.signBoard, 0, 1.53, edgeZ + 0.12 - 0.071, Math.PI);
  // 招牌下方鑄鐵橫桿
  const crossBar = new THREE.CylinderGeometry(0.025, 0.025, archHalf * 2, 10);
  crossBar.rotateZ(Math.PI / 2);
  b.addAt(crossBar, lib.ironPaint, 0, 1.2, edgeZ + 0.12);

  // —— 驗票閘道（低矮欄杆分隔四條通道） ——
  const post = new THREE.CylinderGeometry(0.025, 0.03, 0.32, 10);
  const rail = new THREE.CylinderGeometry(0.014, 0.014, 0.9, 8);
  rail.rotateX(Math.PI / 2);
  const turnstile = new RoundedBoxGeometry(0.14, 0.26, 0.3, 2, 0.03);
  for (const x of [-1.5, -0.5, 0.5, 1.5]) {
    for (const z of [edgeZ - 0.35, edgeZ + 0.55]) b.addAt(post, lib.ironPaint, x, 0.16, z);
    b.addAt(rail, lib.ironPaint, x, 0.3, edgeZ + 0.1);
  }
  for (const x of [-1, 0, 1]) b.addAt(turnstile, lib.brass, x + 0.3, 0.13, edgeZ + 0.1);

  // —— 售票亭 ——
  const boothBody = new RoundedBoxGeometry(1.1, 0.78, 0.9, 3, 0.05);
  const boothBase = new RoundedBoxGeometry(1.2, 0.1, 1.0, 2, 0.03);
  const roof = new THREE.ConeGeometry(0.98, 0.42, 4, 1);
  roof.rotateY(Math.PI / 4);
  roof.scale(1, 1, 0.84);
  const eave = new RoundedBoxGeometry(1.42, 0.05, 1.22, 2, 0.02);
  const finial = new THREE.SphereGeometry(0.05, 14, 10);
  const windowG = new THREE.PlaneGeometry(0.6, 0.34);
  const sill = new RoundedBoxGeometry(0.7, 0.04, 0.12, 2, 0.015);
  for (const sx of [-1, 1]) {
    const x = sx * 4.1;
    const z = edgeZ + 1.6;
    b.addAt(boothBase, lib.curbStone, x, 0.05, z);
    b.addAt(boothBody, lib.plaster, x, 0.49, z);
    b.addAt(eave, lib.roofGreen, x, 0.905, z);
    b.addAt(roof, lib.roofGreen, x, 1.14, z, 0, 1, 1, 1);
    b.addAt(finial, lib.brass, x, 1.38, z);
    // 窗戶朝向廣場中央
    const wx = x - sx * 0.553;
    b.addAt(windowG, lib.glass, wx, 0.58, z, -sx * (Math.PI / 2));
    b.addAt(sill, lib.plaster, wx - sx * 0.04, 0.39, z, Math.PI / 2);
  }

  // —— 旗桿 ——
  const pole = new THREE.CylinderGeometry(0.022, 0.03, 2.6, 10);
  const poleTop = new THREE.SphereGeometry(0.04, 12, 8);
  const flag = new THREE.PlaneGeometry(0.62, 0.38, 12, 4);
  {
    const pos = flag.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const fx = pos.getX(i) + 0.31;
      pos.setZ(i, Math.sin(fx * 7) * 0.035 * fx);
    }
    flag.computeVertexNormals();
  }
  for (const sx of [-1, 1]) {
    const x = sx * 3.05;
    const z = edgeZ + 0.75;
    b.addAt(pole, lib.ironPaint, x, 1.3, z);
    b.addAt(poleTop, lib.brass, x, 2.62, z);
    b.addAt(flag, sx < 0 ? lib.flagRed : lib.flagCream, x + 0.32, 2.3, z, 0.25);
  }

  // —— 路燈 ——
  const lampPole = new THREE.CylinderGeometry(0.022, 0.035, 1.25, 10);
  const lampHead = new THREE.SphereGeometry(0.075, 16, 12);
  const lampCap = new THREE.ConeGeometry(0.09, 0.07, 14);
  for (const sx of [-1, 1]) {
    for (const z of [edgeZ + 1.2, p.z1 - 0.35]) {
      const x = sx * (p.x1 - 0.35);
      b.addAt(lampPole, lib.ironPaint, x, 0.625, z);
      b.addAt(lampHead, lib.lampGlass, x, 1.3, z);
      b.addAt(lampCap, lib.ironPaint, x, 1.39, z);
    }
  }

  // —— 花台（石材） ——
  const planter = new THREE.CylinderGeometry(0.42, 0.38, 0.26, 28);
  const soilTop = new THREE.CylinderGeometry(0.37, 0.37, 0.02, 28);
  for (const sx of [-1, 1]) {
    b.addAt(planter, lib.curbStone, sx * 5.4, 0.13, edgeZ + 1.0);
    b.addAt(soilTop, lib.bark, sx * 5.4, 0.27, edgeZ + 1.0);
  }

  group.add(b.build('entrance-static', { palette: true, shadowProxy: true }));
  for (const g of [pEdge, pEdge2, roadCurb, dash, stripe, base, shaft, band, cap, lanternPost, lantern, lanternTop, arch, signFace, crossBar,
    post, rail, turnstile, boothBody, boothBase, roof, eave, finial, windowG, sill, pole, poleTop, flag, lampPole, lampHead, lampCap, planter, soilTop]) {
    g.dispose();
  }
  return group;
}

/** 入口周邊的花台灌木位置（交給景觀實例化繪製） */
export function entranceBushSpots(edgeZ: number): { x: number; z: number; y: number; scale: number }[] {
  return [
    { x: -5.4, z: edgeZ + 1.0, y: 0.27, scale: 0.42 },
    { x: 5.4, z: edgeZ + 1.0, y: 0.27, scale: 0.42 },
  ];
}
