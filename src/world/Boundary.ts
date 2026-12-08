import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import type { MaterialLibrary } from '../art/materials';
import { MEADOW_Y } from './Terrain';
import { StaticBatcher } from './StaticBatcher';

/**
 * 園區土地邊界：石材路緣 + 石柱 + 鑄鐵欄杆。
 * 圍籬位於土地外緣（不占用任何地格），南側中央留給入口。
 */
export function buildBoundary(lib: MaterialLibrary, parkHalf: number, gateGapHalf: number): THREE.Group {
  const group = new THREE.Group();
  group.name = 'boundary';
  const curbW = 0.22;
  const line = parkHalf + curbW / 2; // 圍籬中心線
  const curbTop = 0.05;

  const batch = new StaticBatcher();
  // 路緣石（四邊，南側入口處斷開）
  const curbH = curbTop - MEADOW_Y;
  const curbY = MEADOW_Y + curbH / 2;
  const addCurb = (x0: number, z0: number, x1: number, z1: number) => {
    const g = new RoundedBoxGeometry(Math.max(x1 - x0, curbW), curbH, Math.max(z1 - z0, curbW), 2, 0.015);
    batch.addAt(g, lib.curbStone, (x0 + x1) / 2, curbY, (z0 + z1) / 2);
    g.dispose();
  };
  const outer = parkHalf + curbW;
  addCurb(-outer, -outer, outer, -parkHalf); // 北
  addCurb(parkHalf, -outer, outer, outer); // 東
  addCurb(-outer, -outer, -parkHalf, outer); // 西
  addCurb(-outer, parkHalf, -gateGapHalf, outer); // 南（西段）
  addCurb(gateGapHalf, parkHalf, outer, outer); // 南（東段）

  // 欄杆段落定義：[起點, 終點]（沿著邊）
  type Seg = { ax: number; az: number; bx: number; bz: number };
  const segs: Seg[] = [
    { ax: -line, az: -line, bx: line, bz: -line },
    { ax: line, az: -line, bx: line, bz: line },
    { ax: -line, az: -line, bx: -line, bz: line },
    { ax: -line, az: line, bx: -gateGapHalf, bz: line },
    { ax: gateGapHalf, az: line, bx: line, bz: line },
  ];

  const pillarSpacing = 2;
  const pillarPositions: THREE.Vector3[] = [];
  const barPositions: THREE.Vector3[] = [];
  const pillarHalf = 0.09;
  const barSpacing = 0.11;
  const railLow = curbTop + 0.07;
  const railHigh = curbTop + 0.36;
  const railGeo = new THREE.BoxGeometry(1, 0.022, 0.03);

  const seen = new Set<string>();
  const addPillar = (x: number, z: number) => {
    const key = `${x.toFixed(2)},${z.toFixed(2)}`;
    if (seen.has(key)) return;
    seen.add(key);
    pillarPositions.push(new THREE.Vector3(x, curbTop, z));
  };

  for (const s of segs) {
    const len = Math.hypot(s.bx - s.ax, s.bz - s.az);
    const dx = (s.bx - s.ax) / len;
    const dz = (s.bz - s.az) / len;
    const n = Math.max(1, Math.round(len / pillarSpacing));
    const step = len / n;
    const rotY = Math.atan2(-dz, dx);
    for (let i = 0; i <= n; i++) addPillar(s.ax + dx * step * i, s.az + dz * step * i);
    for (let i = 0; i < n; i++) {
      const a = step * i + pillarHalf;
      const b = step * (i + 1) - pillarHalf;
      const span = b - a;
      const cx = s.ax + dx * (a + span / 2);
      const cz = s.az + dz * (a + span / 2);
      batch.addAt(railGeo, lib.ironPaint, cx, railLow, cz, rotY, span, 1, 1);
      batch.addAt(railGeo, lib.ironPaint, cx, railHigh, cz, rotY, span, 1, 1);
      const bars = Math.max(1, Math.floor(span / barSpacing));
      const gap = span / bars;
      for (let k = 0; k < bars; k++) {
        const t = a + gap * (k + 0.5);
        barPositions.push(new THREE.Vector3(s.ax + dx * t, curbTop, s.az + dz * t));
      }
    }
  }
  railGeo.dispose();
  group.add(batch.build('boundary-static'));

  // 石柱（柱身 + 柱帽合併後實例化）
  const shaft = new RoundedBoxGeometry(pillarHalf * 2, 0.46, pillarHalf * 2, 1, 0.02);
  shaft.translate(0, 0.23, 0);
  const cap = new RoundedBoxGeometry(pillarHalf * 2 + 0.05, 0.05, pillarHalf * 2 + 0.05, 1, 0.015);
  cap.translate(0, 0.485, 0);
  const pb = new StaticBatcher();
  pb.add(shaft, lib.sandstone);
  pb.add(cap, lib.sandstone);
  const pillarGeo = (pb.build('tmp').children[0] as THREE.Mesh).geometry;
  shaft.dispose();
  cap.dispose();
  const pillars = new THREE.InstancedMesh(pillarGeo, lib.sandstone, pillarPositions.length);
  const m = new THREE.Matrix4();
  pillarPositions.forEach((p, i) => pillars.setMatrixAt(i, m.makeTranslation(p.x, p.y, p.z)));
  pillars.castShadow = pillars.receiveShadow = true;
  pillars.name = 'fence-pillars';
  pillars.computeBoundingSphere();
  group.add(pillars);

  // 鑄鐵直桿與尖頂
  const barGeo = new THREE.CylinderGeometry(0.011, 0.011, 0.34, 6, 1, true);
  barGeo.translate(0, 0.04 + 0.17, 0);
  const tip = new THREE.ConeGeometry(0.02, 0.05, 6);
  tip.translate(0, 0.04 + 0.34 + 0.025, 0);
  const bb = new StaticBatcher();
  bb.add(barGeo, lib.ironPaint);
  bb.add(tip, lib.ironPaint);
  const barMerged = (bb.build('tmp').children[0] as THREE.Mesh).geometry;
  barGeo.dispose();
  tip.dispose();
  const bars = new THREE.InstancedMesh(barMerged, lib.ironPaint, barPositions.length);
  barPositions.forEach((p, i) => bars.setMatrixAt(i, m.makeTranslation(p.x, p.y, p.z)));
  // 細欄杆小於陰影貼圖解析度，不投射陰影以避免閃爍
  bars.castShadow = false;
  bars.receiveShadow = false;
  bars.name = 'fence-bars';
  bars.computeBoundingSphere();
  group.add(bars);
  return group;
}
