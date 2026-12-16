import * as THREE from 'three';
import { BUMPER, CARPET, CUPS, DROP, FLIPPER, MECH_KINDS, newMechPose, OCTO, SWING, TOWER, type MechModel, type MechPose } from '../../rides/mechRides';
import type { Pt } from '../../rides/rideGeometry';
import { StaticBatcher } from '../StaticBatcher';
import { beam, box, cyl, movingGroup, queueRails, sphere, type Ctx } from './modelKit';
import { mechDecor } from './rideDecor';

/**
 * M10 機械式遊樂設施模型（程式生成，寫實微縮模型風）。
 * 可動部件與 rides/mechRides 的公式一一對應：剛體部件為同名群組、重複部件為同名 InstancedMesh（每種材質一個），
 * 由 applyMechPose 以模擬的動畫值（本輪進度 u）同步，乘客座位使用同一份變換，因此不會漂浮或穿模。
 * 所有顏色經外觀主題材質（rideThemes）取得，三種外觀共用同一套幾何。
 */

const TAU = Math.PI * 2;

// —— 共用零件 ——

/** 由多個部件建立重複部件：每種材質合併為一個 InstancedMesh（userData.inst＝部件名稱） */
function instPart(c: Ctx, name: string, count: number, build: (b: StaticBatcher) => void, colorMat?: THREE.Material): void {
  const sb = new StaticBatcher();
  build(sb);
  const g = sb.build(name, { palette: true, separate: colorMat ? new Set([colorMat]) : undefined });
  const color = new THREE.Color();
  for (const child of [...g.children]) {
    const m = child as THREE.Mesh;
    const im = new THREE.InstancedMesh(m.geometry, m.material as THREE.Material, count);
    im.name = `inst-${name}`;
    im.userData.inst = name;
    im.frustumCulled = false;
    im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    if (colorMat && m.material === colorMat) for (let i = 0; i < count; i++) im.setColorAt(i, color.set(c.t.cabinColors[i % c.t.cabinColors.length]));
    c.group.add(im);
  }
}

/** 旋轉體（輪廓點為 [半徑, 高度]） */
function lathe(b: StaticBatcher, mat: THREE.Material, profile: [number, number][], x: number, y: number, z: number, seg = 28): void {
  const g = new THREE.LatheGeometry(
    profile.map(([r, h]) => new THREE.Vector2(r, h)),
    seg,
  );
  b.addAt(g, mat, x, y, z);
  g.dispose();
}

/** 圓環（扁平環形板） */
function annulus(b: StaticBatcher, mat: THREE.Material, rIn: number, rOut: number, h: number, x: number, y: number, z: number, seg = 48): void {
  lathe(b, mat, [[rIn, 0], [rOut, 0], [rOut, h], [rIn, h], [rIn, 0]], x, y, z, seg);
}

function torus(b: StaticBatcher, mat: THREE.Material, R: number, r: number, x: number, y: number, z: number, flat = true, seg = 48): void {
  const g = new THREE.TorusGeometry(R, r, 6, seg);
  if (flat) g.rotateX(Math.PI / 2);
  b.addAt(g, mat, x, y, z);
  g.dispose();
}

/** 圓形護欄（缺口以角度區間表示，角度與 mechRides 相同：atan2(z, x)） */
function fenceCircle(c: Ctx, cx: number, cz: number, r: number, y0: number, gaps: [number, number][], h = 0.2): void {
  const { b, t } = c;
  const inGap = (a: number) => gaps.some(([g0, g1]) => {
    const d = Math.atan2(Math.sin(a - (g0 + g1) / 2), Math.cos(a - (g0 + g1) / 2));
    return Math.abs(d) <= Math.abs(g1 - g0) / 2;
  });
  const n = Math.max(12, Math.round((TAU * r) / 0.32));
  for (let i = 0; i < n; i++) {
    const a0 = (i / n) * TAU;
    const a1 = ((i + 1) / n) * TAU;
    if (inGap(a0) || inGap(a1)) continue;
    const p0 = { x: cx + Math.cos(a0) * r, z: cz + Math.sin(a0) * r };
    const p1 = { x: cx + Math.cos(a1) * r, z: cz + Math.sin(a1) * r };
    beam(b, t.iron, { x: p0.x, y: y0, z: p0.z }, { x: p0.x, y: y0 + h, z: p0.z }, 0.011, 6);
    beam(b, t.brass, { x: p0.x, y: y0 + h, z: p0.z }, { x: p1.x, y: y0 + h, z: p1.z }, 0.008, 5);
    beam(b, t.iron, { x: p0.x, y: y0 + h * 0.5, z: p0.z }, { x: p1.x, y: y0 + h * 0.5, z: p1.z }, 0.005, 4);
    if (!inGap(((i + 2) / n) * TAU) && i === n - 1) beam(b, t.iron, { x: p1.x, y: y0, z: p1.z }, { x: p1.x, y: y0 + h, z: p1.z }, 0.011, 6);
  }
}

/** 直線護欄（兩點之間，含立柱） */
function fenceLine(c: Ctx, a: Pt, e: Pt, y0: number, h = 0.2): void {
  const { b, t } = c;
  const len = Math.hypot(e.x - a.x, e.z - a.z);
  const n = Math.max(1, Math.round(len / 0.32));
  for (let i = 0; i <= n; i++) {
    const x = a.x + ((e.x - a.x) * i) / n;
    const z = a.z + ((e.z - a.z) * i) / n;
    beam(b, t.iron, { x, y: y0, z }, { x, y: y0 + h, z }, 0.011, 6);
  }
  beam(b, t.brass, { x: a.x, y: y0 + h, z: a.z }, { x: e.x, y: y0 + h, z: e.z }, 0.008, 5);
  beam(b, t.iron, { x: a.x, y: y0 + h / 2, z: a.z }, { x: e.x, y: y0 + h / 2, z: e.z }, 0.005, 4);
}

/** 操作亭（含窗戶、屋頂與控制台燈號） */
function booth(c: Ctx, x: number, z: number, rotY: number): void {
  const { b, lib, t } = c;
  const g = new THREE.Group();
  const sb = new StaticBatcher();
  box(sb, t.cream, 0.3, 0.36, 0.26, 0, 0.18, 0, { r: 0.02 });
  box(sb, lib.glass, 0.26, 0.13, 0.01, 0, 0.26, 0.131);
  box(sb, lib.glass, 0.01, 0.13, 0.2, 0.151, 0.26, 0);
  box(sb, t.primary, 0.38, 0.05, 0.34, 0, 0.385, 0, { r: 0.015 });
  box(sb, t.navy, 0.2, 0.03, 0.06, 0, 0.17, 0.15, { r: 0.008 });
  sphere(sb, lib.lampGlass, 0.012, -0.05, 0.19, 0.17);
  sphere(sb, t.primary, 0.012, 0.0, 0.19, 0.17);
  sphere(sb, t.teal, 0.012, 0.05, 0.19, 0.17);
  void g;
  // 依位置與朝向合併到靜態批次
  const built = sb.build('booth');
  const m = new THREE.Matrix4().compose(new THREE.Vector3(x, 0, z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), rotY), new THREE.Vector3(1, 1, 1));
  for (const child of built.children) {
    const mesh = child as THREE.Mesh;
    b.add(mesh.geometry, mesh.material as THREE.Material, m);
    mesh.geometry.dispose();
  }
}

/** 入口／出口地面標示與排隊欄杆 */
function entryMarks(c: Ctx, model: MechModel, hx: number, hz: number): void {
  const { b, lib } = c;
  const L = MECH_KINDS[model].layout;
  const q0 = L.queue[0];
  const ex = L.exit[L.exit.length - 1];
  box(b, lib.curbStone, 0.5, 0.03, 0.2, q0.x, 0.015, hz - 0.11, { r: 0.01 });
  box(b, lib.curbStone, 0.5, 0.03, 0.2, ex.x, 0.015, hz - 0.11, { r: 0.01 });
  // 入口拱門（小型標示牌）
  for (const s of [-1, 1]) beam(b, c.t.iron, { x: q0.x + s * 0.2, y: 0, z: hz - 0.06 }, { x: q0.x + s * 0.2, y: 0.55, z: hz - 0.06 }, 0.016, 6);
  box(b, c.t.primary, 0.48, 0.12, 0.03, q0.x, 0.55, hz - 0.06, { r: 0.012 });
  box(b, c.t.mustard, 0.4, 0.06, 0.012, q0.x, 0.55, hz - 0.04, { r: 0.006 });
  queueRails(c, L.queue, 0, hx, hz);
}

/** 地面石材底座（圓形） */
function roundBase(c: Ctx, cx: number, cz: number, r: number, h: number): void {
  cyl(c.b, c.lib.curbStone, r, r + 0.03, h, cx, h / 2, cz, 56);
}

// ———————————————— 旋轉咖啡杯 ————————————————
function coffeeCups(c: Ctx): void {
  const { b, t } = c;
  roundBase(c, CUPS.cx, CUPS.cz, CUPS.R + 0.1, 0.08);
  fenceCircle(c, CUPS.cx, CUPS.cz, CUPS.R + 0.08, 0.08, [[1.0, 1.55], [0.35, 0.8]], 0.18);
  // 轉盤（剛體：原點在轉盤頂面中心）
  const tt = new StaticBatcher();
  cyl(tt, t.deck, CUPS.R, CUPS.R, 0.06, 0, -0.03, 0, 64);
  torus(tt, t.brass, CUPS.R, 0.018, 0, 0, 0, true, 64);
  annulus(tt, t.teal, 0.3, 0.44, 0.004, 0, 0.0, 0);
  annulus(tt, t.mustard, 0.86, 0.9, 0.004, 0, 0.0, 0);
  // 中央大茶壺
  lathe(tt, t.cream, [[0, 0], [0.18, 0.0], [0.25, 0.1], [0.27, 0.2], [0.24, 0.31], [0.15, 0.38], [0.07, 0.4], [0, 0.4]], 0, 0, 0, 32);
  lathe(tt, t.primary, [[0, 0.4], [0.09, 0.4], [0.08, 0.45], [0.03, 0.48], [0.035, 0.52], [0, 0.53]], 0, 0, 0, 24);
  torus(tt, t.brass, 0.255, 0.012, 0, 0.2, 0, true, 40);
  const spout = new THREE.TubeGeometry(new THREE.QuadraticBezierCurve3(new THREE.Vector3(0.22, 0.15, 0), new THREE.Vector3(0.38, 0.18, 0), new THREE.Vector3(0.4, 0.34, 0)), 12, 0.03, 8);
  tt.add(spout, t.cream);
  spout.dispose();
  const handle = new THREE.TorusGeometry(0.09, 0.018, 6, 20, Math.PI * 1.1);
  handle.rotateZ(-Math.PI * 0.55);
  tt.addAt(handle, t.cream, -0.27, 0.22, 0);
  handle.dispose();
  for (let k = 0; k < 8; k++) {
    const a = (k / 8) * TAU;
    sphere(tt, c.lib.lampGlass, 0.016, Math.cos(a) * 0.98, 0.012, Math.sin(a) * 0.98);
  }
  const tg = movingGroup('turntable', tt);
  c.group.add(tg);
  // 咖啡杯（重複部件：原點在杯底中心＝轉盤頂面）
  instPart(
    c,
    'cup',
    CUPS.cups,
    (cb) => {
      cyl(cb, t.cream, 0.28, 0.28, 0.025, 0, 0.0125, 0, 32); // 杯碟
      torus(cb, t.brass, 0.28, 0.008, 0, 0.026, 0, true, 32);
      lathe(cb, t.cabinShell, [[0.15, 0.03], [0.2, 0.05], [0.245, 0.14], [0.255, 0.26], [0.235, 0.26], [0.225, 0.15], [0.18, 0.07], [0.0, 0.065]], 0, 0, 0, 32);
      torus(cb, t.brass, 0.248, 0.011, 0, 0.262, 0, true, 32);
      // 杯把手
      const h = new THREE.TorusGeometry(0.06, 0.014, 6, 16, Math.PI);
      h.rotateZ(-Math.PI / 2);
      cb.addAt(h, t.cabinShell, 0, 0.16, 0, Math.PI / 2);
      h.dispose();
      // 座位（兩側長椅）與中央轉盤方向盤
      for (const s of [-1, 1]) {
        box(cb, t.primary, 0.07, 0.05, 0.22, s * 0.13, 0.095, 0, { r: 0.015 });
        box(cb, t.primary, 0.03, 0.12, 0.22, s * 0.19, 0.16, 0, { r: 0.012 });
      }
      cyl(cb, t.steel, 0.012, 0.012, 0.13, 0, 0.13, 0, 8);
      cyl(cb, t.brass, 0.065, 0.065, 0.016, 0, 0.2, 0, 24);
    },
    t.cabinShell,
  );
  booth(c, 1.12, -1.1, -Math.PI / 4);
  entryMarks(c, 'coffee-cups', 1.5, 1.5);
  mechDecor(t, b, { booth: { x: 1.12, z: -1.1, rot: -Math.PI / 4 }, top: { x: 1.12, y: 0.43, z: -1.1 }, ends: [{ x: -1.3, y: 0.2, z: -1.35 }, { x: -1.35, y: 0.2, z: 0.55 }] });
}

// ———————————————— 碰碰車 ————————————————
function bumperCars(c: Ctx): void {
  const { b, lib, t } = c;
  const f = BUMPER.floor;
  const w = f.x1 - f.x0;
  const d = f.z1 - f.z0;
  const mx = (f.x0 + f.x1) / 2;
  const mz = (f.z0 + f.z1) / 2;
  box(b, lib.curbStone, w + 0.12, 0.05, d + 0.12, mx, 0.025, mz, { r: 0.02 });
  box(b, t.iron, w, 0.04, d, mx, 0.07, mz, { r: 0.01 });
  // 地板導電鋼板接縫
  for (let x = f.x0 + 0.45; x < f.x1; x += 0.45) box(b, t.steel, 0.008, 0.002, d - 0.04, x, 0.091, mz);
  // 圍欄（橡膠防撞條），前方留出入口與出口
  const rail = (x0: number, z0: number, x1: number, z1: number) => {
    const len = Math.hypot(x1 - x0, z1 - z0);
    box(b, t.navy, len, 0.09, 0.07, (x0 + x1) / 2, 0.14, (z0 + z1) / 2, { r: 0.03, rotY: -Math.atan2(z1 - z0, x1 - x0) });
    box(b, t.mustard, len, 0.02, 0.075, (x0 + x1) / 2, 0.17, (z0 + z1) / 2, { rotY: -Math.atan2(z1 - z0, x1 - x0) });
  };
  rail(f.x0, f.z0, f.x1, f.z0);
  rail(f.x0, f.z0, f.x0, f.z1);
  rail(f.x1, f.z0, f.x1, f.z1);
  rail(f.x0, f.z1, -0.05, f.z1);
  rail(0.45, f.z1, 0.95, f.z1);
  rail(1.45, f.z1, f.x1, f.z1);
  // 屋頂：立柱、導電網格與條紋帆布頂
  const roofY = BUMPER.roofY;
  const cols: [number, number][] = [
    [f.x0 + 0.05, f.z0 + 0.05], [f.x1 - 0.05, f.z0 + 0.05], [f.x0 + 0.05, f.z1 - 0.05], [f.x1 - 0.05, f.z1 - 0.05], [mx, f.z0 + 0.05], [mx, f.z1 - 0.05],
  ];
  for (const [x, z] of cols) {
    beam(b, t.steel, { x, y: 0.09, z }, { x, y: roofY + 0.05, z }, 0.035, 10);
    cyl(b, t.brass, 0.05, 0.05, 0.04, x, 0.11, z, 12);
  }
  for (let x = f.x0 + 0.05; x <= f.x1; x += 0.3) beam(b, t.iron, { x, y: roofY, z: f.z0 + 0.05 }, { x, y: roofY, z: f.z1 - 0.05 }, 0.006, 4);
  for (let z = f.z0 + 0.05; z <= f.z1; z += 0.3) beam(b, t.iron, { x: f.x0 + 0.05, y: roofY, z }, { x: f.x1 - 0.05, y: roofY, z }, 0.006, 4);
  for (const z of [f.z0 + 0.05, f.z1 - 0.05]) beam(b, t.primary, { x: f.x0, y: roofY + 0.05, z }, { x: f.x1, y: roofY + 0.05, z }, 0.03, 8);
  for (const x of [f.x0 + 0.05, f.x1 - 0.05]) beam(b, t.primary, { x, y: roofY + 0.05, z: f.z0 }, { x, y: roofY + 0.05, z: f.z1 }, 0.03, 8);
  // 四周條紋帆布垂簷（中央保留開放的導電網，俯視時可看見車輛）
  const valance = (x0: number, z0: number, x1: number, z1: number) => {
    const len = Math.hypot(x1 - x0, z1 - z0);
    const g = new THREE.PlaneGeometry(len, 0.16, 12, 1);
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) if (p.getY(i) < 0) p.setY(i, p.getY(i) - 0.035 * (1 + Math.cos((p.getX(i) / len) * Math.PI * 24)));
    g.computeVertexNormals();
    b.addAt(g, t.canopy, (x0 + x1) / 2, roofY + 0.02, (z0 + z1) / 2, -Math.atan2(z1 - z0, x1 - x0));
    g.dispose();
  };
  valance(f.x0, f.z0, f.x1, f.z0);
  valance(f.x1, f.z0, f.x1, f.z1);
  valance(f.x1, f.z1, f.x0, f.z1);
  valance(f.x0, f.z1, f.x0, f.z0);
  for (const [x, z] of cols.slice(0, 4)) {
    lathe(b, t.primary, [[0, 0], [0.06, 0], [0.05, 0.08], [0.02, 0.16], [0, 0.2]], x, roofY + 0.08, z, 12);
  }
  // 屋簷燈泡
  for (let x = f.x0 + 0.15; x < f.x1; x += 0.3) sphere(b, lib.lampGlass, 0.018, x, roofY + 0.02, f.z1 + 0.0);
  // 招牌
  box(b, t.primary, 1.2, 0.22, 0.04, 0.2, roofY + 0.18, f.z1 + 0.04, { r: 0.02 });
  box(b, t.mustard, 1.05, 0.1, 0.02, 0.2, roofY + 0.18, f.z1 + 0.07, { r: 0.01 });
  // 碰碰車（重複部件：原點在車底中心）
  instPart(
    c,
    'car',
    16,
    (cb) => {
      box(cb, t.cabinShell, 0.26, 0.1, 0.36, 0, 0.07, 0, { r: 0.045 });
      box(cb, t.cabinShell, 0.24, 0.08, 0.1, 0, 0.15, -0.12, { r: 0.03 });
      const bumper = new THREE.TorusGeometry(1, 0.03, 6, 28);
      bumper.rotateX(Math.PI / 2);
      bumper.scale(0.16, 1, 0.21);
      cb.addAt(bumper, t.navy, 0, 0.045, 0);
      bumper.dispose();
      box(cb, t.primary, 0.17, 0.03, 0.13, 0, 0.115, -0.02, { r: 0.012 }); // 座墊
      box(cb, t.primary, 0.17, 0.12, 0.03, 0, 0.17, -0.09, { r: 0.012 }); // 椅背
      beam(cb, t.steel, { x: 0, y: 0.11, z: 0.1 }, { x: 0, y: 0.19, z: 0.07 }, 0.008, 6);
      torus(cb, t.iron, 0.04, 0.007, 0, 0.195, 0.068, true, 16);
      // 集電桿（垂直到天花板導電網）
      const poleTop = BUMPER.roofY - BUMPER.floorY - 0.02;
      beam(cb, t.steel, { x: 0, y: 0.18, z: -0.16 }, { x: 0, y: poleTop, z: -0.16 }, 0.008, 6);
      sphere(cb, c.lib.lampGlass, 0.018, 0, 0.21, -0.16);
      sphere(cb, t.brass, 0.015, 0, poleTop, -0.16);
      sphere(cb, c.lib.lampGlass, 0.014, -0.08, 0.09, 0.18);
      sphere(cb, c.lib.lampGlass, 0.014, 0.08, 0.09, 0.18);
    },
    t.cabinShell,
  );
  booth(c, 1.65, 1.5, Math.PI);
  entryMarks(c, 'bumper-cars', 2, 2);
  mechDecor(t, b, { booth: { x: 1.65, z: 1.5, rot: Math.PI }, top: { x: 0, y: BUMPER.roofY + 0.4, z: BUMPER.cz }, ends: [{ x: -1.85, y: BUMPER.roofY + 0.05, z: -1.86 }, { x: 1.85, y: BUMPER.roofY + 0.05, z: -1.86 }] });
}

// ———————————————— 旋轉飛椅 ————————————————
function swingChairs(c: Ctx): void {
  const { b, lib, t } = c;
  roundBase(c, SWING.cx, SWING.cz, SWING.deckR + 0.12, 0.06);
  cyl(b, t.deck, SWING.deckR, SWING.deckR, 0.04, SWING.cx, 0.08, SWING.cz, 64);
  torus(b, t.brass, SWING.deckR, 0.014, SWING.cx, 0.1, SWING.cz, true, 64);
  fenceCircle(c, SWING.cx, SWING.cz, 1.45, 0, [[1.05, 1.75], [0.55, 0.95]], 0.22);
  // 中柱（漸細，黃銅環帶）與頂飾
  lathe(b, t.cream, [[0.2, 0.1], [0.19, 0.4], [0.15, 0.45], [0.14, SWING.mastH], [0.0, SWING.mastH + 0.02]], SWING.cx, 0, SWING.cz, 28);
  for (const y of [0.42, 0.9, 1.15]) torus(b, t.brass, 0.15, 0.014, SWING.cx, y, SWING.cz, true, 28);
  lathe(b, t.primary, [[0, 0], [0.12, 0.0], [0.1, 0.1], [0.04, 0.22], [0.0, 0.3]], SWING.cx, SWING.mastH, SWING.cz, 20);
  beam(b, t.brass, { x: SWING.cx, y: SWING.mastH + 0.3, z: SWING.cz }, { x: SWING.cx, y: SWING.mastH + 0.5, z: SWING.cz }, 0.01, 6);
  box(b, t.flag, 0.16, 0.09, 0.004, SWING.cx + 0.08, SWING.mastH + 0.45, SWING.cz);
  // 旋轉頂冠（剛體：原點在吊點平面中心，隨營運上升並旋轉）
  const cr = new StaticBatcher();
  cyl(cr, t.navy, 0.2, 0.2, 0.22, 0, 0.04, 0, 24); // 套筒
  const umb = new THREE.ConeGeometry(0.98, 0.34, 32, 1, true);
  cr.addAt(umb, t.canopy, 0, 0.42, 0);
  umb.dispose();
  cyl(cr, t.canopy, 0.98, 0.98, 0.1, 0, 0.2, 0, 48, true);
  torus(cr, t.brass, 0.98, 0.012, 0, 0.25, 0, true, 48);
  torus(cr, t.primary, SWING.crownR, 0.022, 0, 0, 0, true, 48);
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * TAU;
    beam(cr, t.steel, { x: 0, y: 0.1, z: 0 }, { x: Math.cos(a) * SWING.crownR, y: 0, z: Math.sin(a) * SWING.crownR }, 0.01, 5);
    beam(cr, t.steel, { x: Math.cos(a) * 0.2, y: 0.34, z: Math.sin(a) * 0.2 }, { x: Math.cos(a) * SWING.crownR, y: 0.0, z: Math.sin(a) * SWING.crownR }, 0.007, 4);
    sphere(cr, lib.lampGlass, 0.016, Math.cos(a + 0.2) * 0.98, 0.15, Math.sin(a + 0.2) * 0.98);
  }
  c.group.add(movingGroup('crown', cr));
  // 飛椅（重複部件：原點在吊鏈下端，+Y 沿吊鏈向上，+Z 為前進方向）
  instPart(c, 'chair', SWING.chairs, (cb) => {
    box(cb, t.primary, 0.15, 0.025, 0.14, 0, -0.145, 0.0, { r: 0.01 });
    box(cb, t.primary, 0.15, 0.17, 0.02, 0, -0.06, -0.07, { r: 0.01 });
    beam(cb, t.steel, { x: -0.075, y: -0.14, z: 0.07 }, { x: 0.075, y: -0.14, z: 0.07 }, 0.006, 5);
    beam(cb, t.steel, { x: 0, y: -0.15, z: 0.07 }, { x: 0, y: -0.27, z: 0.11 }, 0.005, 4);
    box(cb, t.steel, 0.08, 0.008, 0.04, 0, -0.27, 0.12);
    beam(cb, t.brass, { x: -0.08, y: -0.02, z: 0.05 }, { x: 0.08, y: -0.02, z: 0.05 }, 0.006, 5); // 安全桿
    for (const s of [-1, 1]) beam(cb, t.iron, { x: s * 0.075, y: -0.13, z: 0 }, { x: 0, y: SWING.chain, z: 0 }, 0.0045, 4);
  });
  booth(c, 1.6, -1.6, -Math.PI * 0.75);
  entryMarks(c, 'swing-chairs', 2, 2);
  mechDecor(t, b, { booth: { x: 1.6, z: -1.6, rot: -Math.PI * 0.75 }, top: { x: SWING.cx, y: SWING.mastH + 0.25, z: SWING.cz }, ends: [{ x: -1.85, y: 0.25, z: -1.85 }, { x: 1.85, y: 0.25, z: 0.9 }] });
}

// ———————————————— 高空觀景塔 ————————————————
function observationTower(c: Ctx): void {
  const { b, lib, t } = c;
  const { cx, cz } = TOWER;
  roundBase(c, cx, cz, TOWER.baseR, 0.12);
  fenceCircle(c, cx, cz, TOWER.baseR + 0.06, 0.0, [[0.7, 1.75]], 0.2);
  // 塔身：圓柱＋環帶、導軌與頂部瞭望冠
  cyl(b, t.cream, TOWER.columnR, TOWER.columnR + 0.03, TOWER.height, cx, TOWER.height / 2, cz, 28);
  for (let y = 0.8; y < TOWER.height - 0.4; y += 0.8) torus(b, t.brass, TOWER.columnR + 0.005, 0.012, cx, y, cz, true, 28);
  for (const a of [0, Math.PI / 2, Math.PI, Math.PI * 1.5]) {
    beam(b, t.steel, { x: cx + Math.cos(a) * (TOWER.columnR + 0.03), y: 0.12, z: cz + Math.sin(a) * (TOWER.columnR + 0.03) }, { x: cx + Math.cos(a) * (TOWER.columnR + 0.03), y: TOWER.height - 0.3, z: cz + Math.sin(a) * (TOWER.columnR + 0.03) }, 0.012, 5);
  }
  lathe(b, t.primary, [[0.2, 0], [0.42, 0.1], [0.46, 0.24], [0.3, 0.34], [0.12, 0.42], [0, 0.46]], cx, TOWER.height, cz, 32);
  torus(b, lib.lampGlass, 0.44, 0.02, cx, TOWER.height + 0.16, cz, true, 32);
  beam(b, t.iron, { x: cx, y: TOWER.height + 0.4, z: cz }, { x: cx, y: TOWER.height + 1.0, z: cz }, 0.015, 6);
  sphere(b, t.primary, 0.035, cx, TOWER.height + 1.0, cz);
  // 地面機房與登乘月台
  box(b, t.navy, 0.5, 0.3, 0.3, cx + 0.9, 0.15, cz - 1.0, { r: 0.02 });
  // 觀景座艙（剛體：原點在座艙地板中心，沿塔身上升並旋轉）
  const cab = new StaticBatcher();
  annulus(cab, t.deck, TOWER.cabinIn, TOWER.cabinOut, 0.05, 0, -0.05, 0, 48);
  annulus(cab, t.navy, TOWER.cabinIn, TOWER.cabinOut + 0.02, 0.06, 0, -0.11, 0, 48);
  cyl(cab, lib.glass, TOWER.cabinOut, TOWER.cabinOut, 0.4, 0, 0.25, 0, 48, true);
  cyl(cab, t.navy, TOWER.cabinIn, TOWER.cabinIn, 0.52, 0, 0.24, 0, 32, true);
  annulus(cab, t.primary, TOWER.cabinIn, TOWER.cabinOut + 0.05, 0.06, 0, 0.46, 0, 48);
  torus(cab, t.brass, TOWER.cabinOut + 0.05, 0.012, 0, 0.49, 0, true, 48);
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * TAU;
    const ox = Math.cos(a);
    const oz = Math.sin(a);
    const yaw = Math.atan2(ox, oz);
    box(cab, t.primary, 0.11, 0.035, 0.1, ox * TOWER.seatR, 0.12, oz * TOWER.seatR, { r: 0.01, rotY: yaw });
    box(cab, t.primary, 0.11, 0.14, 0.02, ox * (TOWER.seatR - 0.07), 0.19, oz * (TOWER.seatR - 0.07), { r: 0.008, rotY: yaw });
    beam(cab, t.steel, { x: ox * TOWER.cabinOut, y: 0, z: oz * TOWER.cabinOut }, { x: ox * TOWER.cabinOut, y: 0.45, z: oz * TOWER.cabinOut }, 0.008, 4);
  }
  torus(cab, t.steel, TOWER.cabinOut - 0.04, 0.008, 0, 0.3, 0, true, 48);
  c.group.add(movingGroup('cabin', cab));
  booth(c, -1.15, -1.15, Math.PI / 4);
  entryMarks(c, 'observation-tower', 1.5, 1.5);
  mechDecor(t, b, { booth: { x: -1.15, z: -1.15, rot: Math.PI / 4 }, top: { x: TOWER.cx, y: 2.2, z: TOWER.cz }, ends: [{ x: 1.35, y: 0.22, z: -1.35 }, { x: -1.35, y: 0.22, z: 0.6 }] });
}

// ———————————————— 自由落體塔 ————————————————
function dropTower(c: Ctx): void {
  const { b, lib, t } = c;
  const { cx, cz } = DROP;
  roundBase(c, cx, cz, 1.02, 0.12);
  fenceCircle(c, cx, cz, 1.08, 0, [[0.75, 1.75]], 0.22);
  // 桁架塔身：四角鋼管、水平環與斜撐
  const m = DROP.mast;
  const corners: [number, number][] = [[-m, -m], [m, -m], [m, m], [-m, m]];
  for (const [x, z] of corners) beam(b, t.steel, { x: cx + x, y: 0.12, z: cz + z }, { x: cx + x, y: DROP.height, z: cz + z }, 0.03, 8);
  for (let y = 0.6, k = 0; y < DROP.height - 0.2; y += 0.6, k++) {
    for (let i = 0; i < 4; i++) {
      const [x0, z0] = corners[i];
      const [x1, z1] = corners[(i + 1) % 4];
      beam(b, t.iron, { x: cx + x0, y, z: cz + z0 }, { x: cx + x1, y, z: cz + z1 }, 0.01, 5);
      beam(b, t.iron, { x: cx + x0, y: y - 0.6, z: cz + z0 }, { x: cx + x1, y, z: cz + z1 }, 0.007, 4);
    }
    void k;
  }
  // 磁力煞車片（下段）與頂部機房
  for (const [x, z] of corners) box(b, t.mustard, 0.05, 1.4, 0.05, cx + x * 1.25, 0.9, cz + z * 1.25);
  box(b, t.primary, 0.72, 0.42, 0.72, cx, DROP.height + 0.21, cz, { r: 0.04 });
  box(b, t.navy, 0.8, 0.06, 0.8, cx, DROP.height + 0.45, cz, { r: 0.02 });
  for (const [x, z] of corners) sphere(b, lib.lampGlass, 0.035, cx + x * 1.55, DROP.height + 0.5, cz + z * 1.55);
  beam(b, t.iron, { x: cx, y: DROP.height + 0.48, z: cz }, { x: cx, y: DROP.height + 1.1, z: cz }, 0.015, 6);
  sphere(b, t.primary, 0.04, cx, DROP.height + 1.1, cz);
  // 座椅環（剛體：原點在座椅環底部中心）
  const g = new StaticBatcher();
  annulus(g, t.navy, 0.3, DROP.ringR, 0.06, 0, 0, 0, 36);
  cyl(g, t.primary, 0.34, 0.34, 0.5, 0, 0.3, 0, 24, true);
  torus(g, t.brass, 0.34, 0.012, 0, 0.56, 0, true, 28);
  for (let i = 0; i < DROP.seats; i++) {
    const a = (i / DROP.seats) * TAU + Math.PI / DROP.seats;
    const ox = Math.cos(a);
    const oz = Math.sin(a);
    const yaw = Math.atan2(ox, oz);
    const sx = ox * DROP.seatR;
    const sz = oz * DROP.seatR;
    box(g, t.cabinShell, 0.12, 0.04, 0.11, sx, DROP.hip - 0.03, sz, { r: 0.012, rotY: yaw });
    box(g, t.cabinShell, 0.12, 0.3, 0.03, ox * (DROP.seatR - 0.07), DROP.hip + 0.1, oz * (DROP.seatR - 0.07), { r: 0.012, rotY: yaw });
    // 肩扣安全桿（U 形，往前下壓）
    for (const s of [-1, 1]) {
      const px = -oz * s * 0.045;
      const pz = ox * s * 0.045;
      beam(g, t.mustard, { x: ox * (DROP.seatR - 0.05) + px, y: DROP.hip + 0.27, z: oz * (DROP.seatR - 0.05) + pz }, { x: ox * (DROP.seatR + 0.06) + px, y: DROP.hip + 0.06, z: oz * (DROP.seatR + 0.06) + pz }, 0.01, 5);
    }
    beam(g, t.steel, { x: ox * 0.3, y: 0.03, z: oz * 0.3 }, { x: sx, y: DROP.hip - 0.05, z: sz }, 0.01, 4);
  }
  c.group.add(movingGroup('gondola', g));
  booth(c, 1.15, -1.15, -Math.PI / 4);
  entryMarks(c, 'drop-tower', 1.5, 1.5);
  mechDecor(t, b, { booth: { x: 1.15, z: -1.15, rot: -Math.PI / 4 }, top: { x: DROP.cx, y: 2.0, z: DROP.cz }, ends: [{ x: -1.35, y: 0.22, z: -1.35 }, { x: -1.4, y: 0.22, z: 0.6 }] });
}

// ———————————————— 魔毯飛船 ————————————————
function magicCarpet(c: Ctx): void {
  const { b, lib, t } = c;
  const d = CARPET.deck;
  box(b, lib.curbStone, d.x1 - d.x0 + 0.1, 0.08, d.z1 - d.z0 + 0.1, 0, 0.04, (d.z0 + d.z1) / 2, { r: 0.02 });
  box(b, t.deck, d.x1 - d.x0, 0.08, d.z1 - d.z0, 0, 0.12, (d.z0 + d.z1) / 2, { r: 0.015 });
  // 兩座 A 字塔架與機房
  for (const s of [-1, 1]) {
    const x = s * CARPET.towerX;
    for (const dz of [-0.75, 0.75]) beam(b, t.navy, { x: x + s * 0.12, y: 0, z: CARPET.pz + dz }, { x, y: CARPET.pivotY + 0.05, z: CARPET.pz }, 0.05, 10);
    beam(b, t.navy, { x: x + s * 0.08, y: 0.55, z: CARPET.pz - 0.5 }, { x: x + s * 0.08, y: 0.55, z: CARPET.pz + 0.5 }, 0.025, 8);
    box(b, t.primary, 0.14, 0.3, 0.3, x + s * 0.06, CARPET.pivotY, CARPET.pz, { r: 0.03 });
    beam(b, t.brass, { x: x - s * 0.1, y: CARPET.pivotY, z: CARPET.pz }, { x: x - s * 0.04, y: CARPET.pivotY, z: CARPET.pz }, 0.09, 20);
  }
  // 支臂（剛體：原點在轉軸，兩側各一支，含配重）
  const arm = new StaticBatcher();
  for (const s of [-1, 1]) {
    const x = s * 0.88;
    beam(arm, t.steel, { x, y: 0.35, z: 0 }, { x, y: -CARPET.arm, z: 0 }, 0.035, 10);
    box(arm, t.navy, 0.1, 0.22, 0.2, x, 0.35, 0, { r: 0.02 });
    beam(arm, t.brass, { x: x - 0.04, y: 0, z: 0 }, { x: x + 0.04, y: 0, z: 0 }, 0.07, 16);
  }
  c.group.add(movingGroup('arm', arm));
  // 飛毯（剛體：原點在毯面中心，保持水平）
  const cp = new StaticBatcher();
  box(cp, t.primary, 1.45, 0.07, 1.0, 0, -0.035, 0, { r: 0.03 });
  box(cp, t.mustard, 1.49, 0.02, 1.04, 0, -0.075, 0, { r: 0.01 });
  for (const s of [-1, 1]) {
    // 流蘇
    for (let k = 0; k < 9; k++) beam(cp, t.mustard, { x: -0.64 + k * 0.16, y: -0.08, z: s * 0.51 }, { x: -0.64 + k * 0.16, y: -0.16, z: s * 0.53 }, 0.008, 4);
    // 側欄與連接支臂的吊架
    beam(cp, t.steel, { x: s * 0.72, y: 0.0, z: -0.48 }, { x: s * 0.72, y: 0.0, z: 0.48 }, 0.015, 6);
    beam(cp, t.steel, { x: s * 0.72, y: 0.0, z: 0 }, { x: s * 0.88, y: CARPET.pivotY - CARPET.arm - CARPET.carpetY, z: 0 }, 0.025, 8);
    beam(cp, t.brass, { x: s * 0.72, y: 0.2, z: -0.48 }, { x: s * 0.72, y: 0.2, z: 0.48 }, 0.01, 6);
    for (const z of [-0.48, 0, 0.48]) beam(cp, t.steel, { x: s * 0.72, y: 0, z }, { x: s * 0.72, y: 0.2, z }, 0.01, 5);
  }
  for (const z of CARPET.rows) {
    box(cp, t.cream, 1.25, 0.05, 0.12, 0, 0.075, z, { r: 0.015 });
    box(cp, t.cream, 1.25, 0.14, 0.025, 0, 0.16, z - 0.075, { r: 0.01 });
    beam(cp, t.brass, { x: -0.62, y: 0.2, z: z + 0.075 }, { x: 0.62, y: 0.2, z: z + 0.075 }, 0.008, 5);
  }
  c.group.add(movingGroup('carpet', cp));
  booth(c, 1.55, -1.65, -Math.PI * 0.75);
  fenceLine(c, { x: -1.9, z: -1.9 }, { x: 1.2, z: -1.9 }, 0);
  fenceLine(c, { x: -1.9, z: -1.9 }, { x: -1.9, z: 0.95 }, 0);
  fenceLine(c, { x: 1.9, z: -1.4 }, { x: 1.9, z: 0.95 }, 0);
  entryMarks(c, 'magic-carpet', 2, 2);
  mechDecor(t, b, { booth: { x: 1.55, z: -1.65, rot: -Math.PI * 0.75 }, top: { x: -CARPET.towerX, y: CARPET.pivotY + 0.2, z: CARPET.pz }, ends: [{ x: -1.88, y: 0.22, z: -1.88 }, { x: -1.88, y: 0.22, z: 0.9 }] });
}

// ———————————————— 極限翻轉機 ————————————————
function extremeFlipper(c: Ctx): void {
  const { b, lib, t } = c;
  const d = FLIPPER.deck;
  box(b, lib.curbStone, 2.9, 0.08, 2.2, 0, 0.04, FLIPPER.pz, { r: 0.02 });
  box(b, t.deck, d.x1 - d.x0, 0.08, d.z1 - d.z0, 0, 0.12, (d.z0 + d.z1) / 2, { r: 0.015 });
  for (let x = d.x0 + 0.2; x < d.x1; x += 0.24) box(b, t.mustard, 0.12, 0.004, 0.04, x, 0.162, d.z1 - 0.04);
  for (const s of [-1, 1]) {
    const x = s * FLIPPER.towerX;
    for (const dz of [-0.85, 0.85]) beam(b, t.steel, { x: x + s * 0.15, y: 0, z: FLIPPER.pz + dz }, { x, y: FLIPPER.pivotY + 0.08, z: FLIPPER.pz }, 0.06, 12);
    beam(b, t.steel, { x: x + s * 0.1, y: 0.7, z: FLIPPER.pz - 0.55 }, { x: x + s * 0.1, y: 0.7, z: FLIPPER.pz + 0.55 }, 0.03, 8);
    box(b, t.navy, 0.2, 0.42, 0.42, x + s * 0.04, FLIPPER.pivotY, FLIPPER.pz, { r: 0.04 });
    beam(b, t.brass, { x: x - s * 0.12, y: FLIPPER.pivotY, z: FLIPPER.pz }, { x: x - s * 0.06, y: FLIPPER.pivotY, z: FLIPPER.pz }, 0.12, 20);
    sphere(b, lib.lampGlass, 0.03, x + s * 0.15, FLIPPER.pivotY + 0.25, FLIPPER.pz);
  }
  // 雙主臂（剛體：原點在主軸）
  const arms = new StaticBatcher();
  for (const s of [-1, 1]) {
    const x = s * FLIPPER.armX;
    beam(arms, t.primary, { x, y: 0.42, z: 0 }, { x, y: -FLIPPER.arm, z: 0 }, 0.055, 12);
    box(arms, t.navy, 0.14, 0.3, 0.26, x, 0.48, 0, { r: 0.03 }); // 配重
    beam(arms, t.brass, { x: x - 0.04, y: 0, z: 0 }, { x: x + 0.04, y: 0, z: 0 }, 0.09, 16);
    beam(arms, t.brass, { x: x - 0.04, y: -FLIPPER.arm, z: 0 }, { x: x + 0.04, y: -FLIPPER.arm, z: 0 }, 0.07, 16);
  }
  c.group.add(movingGroup('arms', arms));
  // 座艙（剛體：原點在座艙轉軸，可獨立翻轉）
  const g = new StaticBatcher();
  beam(g, t.steel, { x: -FLIPPER.armX, y: 0, z: 0 }, { x: FLIPPER.armX, y: 0, z: 0 }, 0.04, 12);
  box(g, t.navy, 2.0, 0.05, 0.5, 0, -0.1, -0.02, { r: 0.02 });
  box(g, t.mustard, 2.0, 0.015, 0.06, 0, -0.05, 0.22);
  for (let k = 0; k < 16; k++) {
    const row = FLIPPER.rows[Math.floor(k / 8)];
    const x = FLIPPER.cols[k % 8];
    box(g, t.cabinShell, 0.2, 0.04, 0.12, x, row.y - 0.03, row.z, { r: 0.012 });
    box(g, t.cabinShell, 0.2, 0.3, 0.03, x, row.y + 0.11, row.z - 0.075, { r: 0.012 });
    // 肩扣安全桿
    for (const s of [-1, 1]) beam(g, t.mustard, { x: x + s * 0.05, y: row.y + 0.26, z: row.z - 0.05 }, { x: x + s * 0.05, y: row.y + 0.06, z: row.z + 0.08 }, 0.009, 5);
    box(g, t.steel, 0.12, 0.01, 0.05, x, row.y - 0.2, row.z + 0.12);
    beam(g, t.steel, { x, y: -0.08, z: row.z }, { x, y: row.y - 0.05, z: row.z }, 0.012, 5);
  }
  for (const s of [-1, 1]) box(g, t.primary, 0.06, 0.4, 0.56, s * 1.0, 0.08, -0.02, { r: 0.02 });
  c.group.add(movingGroup('gondola', g));
  booth(c, -1.65, -1.65, Math.PI * 0.75);
  fenceLine(c, { x: -1.92, z: -1.92 }, { x: 1.92, z: -1.92 }, 0);
  fenceLine(c, { x: -1.92, z: -1.4 }, { x: -1.92, z: 1.0 }, 0);
  fenceLine(c, { x: 1.92, z: -1.92 }, { x: 1.92, z: 1.0 }, 0);
  entryMarks(c, 'extreme-flipper', 2, 2);
  mechDecor(t, b, { booth: { x: -1.65, z: -1.65, rot: Math.PI * 0.75 }, top: { x: FLIPPER.towerX, y: FLIPPER.pivotY + 0.3, z: FLIPPER.pz }, ends: [{ x: 1.9, y: 0.22, z: -1.9 }, { x: 1.9, y: 0.22, z: 0.95 }] });
}

// ———————————————— 章魚旋轉機 ————————————————
function octopus(c: Ctx): void {
  const { b, lib, t } = c;
  const { cx, cz } = OCTO;
  roundBase(c, cx, cz, OCTO.deckR + 0.05, 0.06);
  cyl(b, t.deck, OCTO.deckR, OCTO.deckR, 0.04, cx, 0.08, cz, 64);
  torus(b, t.brass, OCTO.deckR, 0.015, cx, 0.1, cz, true, 64);
  annulus(b, t.teal, 0.5, 0.62, 0.004, cx, 0.1, cz);
  // 中央轉動頭部（剛體：原點在地面中心）
  const hub = new StaticBatcher();
  lathe(hub, t.primary, [[0.42, 0.1], [0.4, 0.3], [0.3, 0.36], [0.24, 0.5], [0.22, 1.15], [0.3, 1.22], [0.34, 1.4]], 0, 0, 0, 32);
  // 章魚頭（圓頂）與眼睛
  lathe(hub, t.teal, [[0.34, 1.4], [0.46, 1.55], [0.48, 1.75], [0.4, 1.95], [0.22, 2.08], [0, 2.12]], 0, 0, 0, 32);
  for (const s of [-1, 1]) {
    sphere(hub, t.cream, 0.07, s * 0.16, 1.72, 0.41);
    sphere(hub, t.navy, 0.035, s * 0.16, 1.72, 0.47);
  }
  torus(hub, lib.lampGlass, 0.35, 0.018, 0, 1.38, 0, true, 32);
  for (let i = 0; i < OCTO.arms; i++) {
    const a = (i / OCTO.arms) * TAU;
    box(hub, t.navy, 0.12, 0.18, 0.12, Math.cos(a) * OCTO.pivotR, OCTO.hubY, Math.sin(a) * OCTO.pivotR, { rotY: -a, r: 0.02 });
    // 液壓缸（固定在頭部，示意）
    beam(hub, t.steel, { x: Math.cos(a) * 0.24, y: 0.5, z: Math.sin(a) * 0.24 }, { x: Math.cos(a) * 0.45, y: OCTO.hubY - 0.05, z: Math.sin(a) * 0.45 }, 0.02, 6);
  }
  c.group.add(movingGroup('hub', hub));
  // 觸手臂（重複部件：原點在臂根，沿 +Z 延伸）
  instPart(c, 'arm', OCTO.arms, (ab) => {
    const tube = new THREE.CylinderGeometry(0.035, 0.06, OCTO.arm, 12);
    tube.rotateX(Math.PI / 2);
    ab.addAt(tube, t.teal, 0, 0, OCTO.arm / 2);
    tube.dispose();
    for (let k = 1; k < 5; k++) sphere(ab, t.cream, 0.025, 0, -0.045, k * 0.2);
    cyl(ab, t.brass, 0.05, 0.05, 0.06, 0, 0, OCTO.arm, 12);
    beam(ab, t.steel, { x: 0, y: 0, z: OCTO.arm }, { x: 0, y: -0.12, z: OCTO.arm }, 0.02, 6);
  });
  // 座艙（重複部件：原點在座艙地板中心，可自轉）
  instPart(
    c,
    'cabin',
    OCTO.arms,
    (cb) => {
      lathe(cb, t.cabinShell, [[0.0, 0.0], [0.2, 0.0], [0.24, 0.06], [0.245, 0.2], [0.225, 0.2], [0.215, 0.07], [0.0, 0.05]], 0, 0, 0, 28);
      torus(cb, t.brass, 0.243, 0.01, 0, 0.2, 0, true, 28);
      box(cb, t.cream, 0.32, 0.05, 0.14, 0, 0.09, -0.03, { r: 0.015 });
      box(cb, t.cream, 0.32, 0.14, 0.03, 0, 0.15, -0.11, { r: 0.012 });
      beam(cb, t.brass, { x: -0.16, y: 0.19, z: 0.08 }, { x: 0.16, y: 0.19, z: 0.08 }, 0.008, 5);
      beam(cb, t.steel, { x: 0, y: 0.05, z: -0.16 }, { x: 0, y: OCTO.hang, z: -0.16 }, 0.014, 6);
      beam(cb, t.steel, { x: 0, y: OCTO.hang, z: -0.16 }, { x: 0, y: OCTO.hang, z: 0 }, 0.014, 6);
      const roof = new THREE.ConeGeometry(0.27, 0.12, 24, 1, true);
      cb.addAt(roof, t.cabinShell, 0, 0.52, 0);
      roof.dispose();
      beam(cb, t.steel, { x: 0, y: 0.46, z: -0.16 }, { x: 0, y: 0.46, z: 0 }, 0.01, 5);
    },
    t.cabinShell,
  );
  booth(c, 1.65, -1.65, -Math.PI * 0.75);
  entryMarks(c, 'octopus', 2, 2);
  mechDecor(t, b, { booth: { x: 1.65, z: -1.65, rot: -Math.PI * 0.75 }, top: { x: 1.65, y: 0.43, z: -1.65 }, ends: [{ x: -1.9, y: 0.2, z: -1.95 }, { x: 1.9, y: 0.2, z: 0.9 }] });
}

export const MECH_BUILDERS: Readonly<Record<MechModel, (c: Ctx) => void>> = {
  'coffee-cups': coffeeCups,
  'bumper-cars': bumperCars,
  'swing-chairs': swingChairs,
  'observation-tower': observationTower,
  'drop-tower': dropTower,
  'magic-carpet': magicCarpet,
  'extreme-flipper': extremeFlipper,
  octopus,
};

// —— 動畫：以模擬的動畫值同步部件 ——

export interface MechParts {
  readonly model: MechModel;
  readonly rigid: Map<string, THREE.Object3D>;
  readonly inst: Map<string, THREE.InstancedMesh[]>;
  readonly pose: MechPose;
}

export function findMechParts(obj: THREE.Object3D, model: MechModel): MechParts {
  const rigid = new Map<string, THREE.Object3D>();
  const inst = new Map<string, THREE.InstancedMesh[]>();
  const k = MECH_KINDS[model];
  for (const name of k.rigid) {
    const o = obj.getObjectByName(name);
    if (o) rigid.set(name, o);
  }
  obj.traverse((o) => {
    const im = o as THREE.InstancedMesh;
    if (im.isInstancedMesh && typeof im.userData.inst === 'string') {
      const list = inst.get(im.userData.inst) ?? [];
      list.push(im);
      inst.set(im.userData.inst, list);
    }
  });
  return { model, rigid, inst, pose: newMechPose() };
}

const mtx = new THREE.Matrix4();
const pos = new THREE.Vector3();
const quat = new THREE.Quaternion();
const one = new THREE.Vector3(1, 1, 1);

export function applyMechPose(parts: MechParts, u: number): void {
  MECH_KINDS[parts.model].pose(u, parts.pose);
  for (const [name, o] of parts.rigid) {
    const x = parts.pose.rigid.get(name);
    if (!x) continue;
    o.position.set(x.x, x.y, x.z);
    o.quaternion.set(x.q[0], x.q[1], x.q[2], x.q[3]);
  }
  for (const [name, meshes] of parts.inst) {
    const list = parts.pose.inst.get(name);
    if (!list) continue;
    for (let i = 0; i < list.length; i++) {
      const x = list[i];
      mtx.compose(pos.set(x.x, x.y, x.z), quat.set(x.q[0], x.q[1], x.q[2], x.q[3]), one);
      for (const m of meshes) if (i < m.count) m.setMatrixAt(i, mtx);
    }
    for (const m of meshes) m.instanceMatrix.needsUpdate = true;
  }
}
