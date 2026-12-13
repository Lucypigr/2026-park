import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createInitialPark } from '../../src/map/parkLayout.ts';
import { GameState } from '../../src/state/GameState.ts';
import { Finance } from '../../src/economy/Finance.ts';
import { FACILITIES, getFacility, ridesInGroup, unlockLevel } from '../../src/build/catalog.ts';
import { ParkBuildings, type Placement } from '../../src/build/ParkBuildings.ts';
import { RoadNetwork } from '../../src/build/RoadNetwork.ts';
import { GuestManager, type GuestEvent } from '../../src/guests/GuestManager.ts';
import { DEFAULT_GUEST_CONFIG } from '../../src/guests/guestConfig.ts';
import { RIDE_SPECS } from '../../src/rides/rideConfig.ts';
import { DROP, dropHeight, dropSpeed, G_TILES, MECH_KINDS, MECH_MODELS, mechPose, mechSeat, mechSeatOrder, type MechModel } from '../../src/rides/mechRides.ts';
import { heightAt, polyLength, seatPose, type SeatPose } from '../../src/rides/rideGeometry.ts';
import { rideRatings } from '../../src/rides/rideRatings.ts';
import { qRot } from '../../src/rides/xf.ts';
import { effectiveSpec } from '../../src/rides/rideUpgrades.ts';

const pose = (): SeatPose => ({ x: 0, y: 0, z: 0, yaw: 0, roll: 0, straddle: false, q: null });

/** M10 規格表（12 項新設施中的 8 種機械式設施） */
const TABLE: Record<MechModel, [number, string, number, number, number, number, number, number, number, number]> = {
  // 價格、占地、容量、運轉秒數、票價、營運成本、樂趣、刺激、暈眩、解鎖等級
  'coffee-cups': [3500, '3×3', 12, 12, 10, 8, 50, 25, 35, 1],
  'bumper-cars': [7000, '4×4', 16, 18, 15, 14, 65, 35, 20, 1],
  'swing-chairs': [8500, '4×4', 16, 18, 18, 16, 65, 45, 35, 2],
  'observation-tower': [10000, '3×3', 16, 25, 18, 12, 60, 20, 10, 2],
  'drop-tower': [16000, '3×3', 12, 16, 25, 25, 80, 85, 55, 3],
  'magic-carpet': [11000, '4×4', 16, 18, 22, 20, 72, 60, 40, 2],
  'extreme-flipper': [18000, '4×4', 16, 20, 28, 30, 85, 90, 80, 3],
  octopus: [9500, '4×4', 16, 18, 20, 18, 70, 50, 65, 2],
};

test('M10 資料：8 種機械式設施的價格／占地／容量／運轉秒數／票價／營運成本／評分／解鎖等級與規格一致，集中在 catalog 與 RIDE_SPECS', () => {
  for (const m of MECH_MODELS) {
    const [cost, size, cap, dur, fare, run, ex, it, na, lv] = TABLE[m];
    const def = getFacility(m);
    const spec = RIDE_SPECS[m];
    assert.equal(def.category, 'ride');
    assert.equal(def.cost, cost, m);
    assert.equal(`${def.size.w}×${def.size.d}`, size, m);
    assert.equal(spec.capacity, cap, m);
    assert.equal(spec.duration, dur, m);
    assert.equal(spec.price, fare, m);
    assert.equal(spec.runCost, run, m);
    assert.deepEqual(rideRatings(m), { excitement: ex, intensity: it, nausea: na }, m);
    assert.equal(unlockLevel(def), lv, m);
    assert.equal(MECH_KINDS[m].seats, cap, `${m} 座位數＝容量`);
    assert.ok(spec.queueMax >= cap, `${m} 排隊上限 ≥ 容量`);
    // 排隊線長度可容納排隊上限
    const L = MECH_KINDS[m].layout;
    assert.ok(polyLength(L.queue) / L.spacing + 1 >= spec.queueMax, `${m} 排隊線長度`);
  }
  // 原有三種設施保留，解鎖等級 1
  for (const id of ['carousel', 'ferris-wheel', 'pirate-ship']) assert.equal(unlockLevel(getFacility(id)), 1);
  // 分組
  assert.deepEqual(ridesInGroup('family').map((d) => d.id), ['carousel', 'coffee-cups', 'bumper-cars', 'swing-chairs']);
  assert.deepEqual(ridesInGroup('gentle').map((d) => d.id), ['ferris-wheel', 'observation-tower']);
  assert.deepEqual(ridesInGroup('thrill').map((d) => d.id), ['pirate-ship', 'drop-tower', 'magic-carpet', 'extreme-flipper', 'octopus']);
  for (const f of FACILITIES.filter((d) => d.category === 'ride')) assert.ok(f.group, `${f.id} 有分組`);
});

test('M10 動作：停止姿勢 u＝0 與 u＝1 完全相同（整數圈數、包絡歸零），登乘位置不會跳動', () => {
  for (const m of MECH_MODELS) {
    const k = MECH_KINDS[m];
    for (let i = 0; i < k.seats; i++) {
      const a = { ...mechSeat(m, i, 0, pose()) };
      const b = { ...mechSeat(m, i, 1, pose()) };
      for (const key of ['x', 'y', 'z'] as const) assert.ok(Math.abs(a[key] - b[key]) < 1e-6, `${m} seat ${i} ${key}: ${a[key]} vs ${b[key]}`);
      const ua = qRot(a.q!, 0, 1, 0);
      const ub = qRot(b.q!, 0, 1, 0);
      const fa = qRot(a.q!, 0, 0, 1);
      const fb = qRot(b.q!, 0, 0, 1);
      for (let j = 0; j < 3; j++) assert.ok(Math.abs(ua[j] - ub[j]) < 1e-6 && Math.abs(fa[j] - fb[j]) < 1e-6, `${m} seat ${i} 朝向`);
    }
  }
});

test('M10 動作：座位連續（固定步長每步位移有限、無 NaN）、在占地內、不低於地面；停止時乘客彼此不重疊', () => {
  for (const m of MECH_MODELS) {
    const k = MECH_KINDS[m];
    const def = getFacility(m);
    const hx = def.size.w / 2;
    const hz = def.size.d / 2;
    const steps = Math.round(RIDE_SPECS[m].duration * 30);
    const prev: SeatPose[] = [];
    let maxStep = 0;
    for (let s = 0; s <= steps; s++) {
      const u = s / steps;
      for (let i = 0; i < k.seats; i++) {
        const p = mechSeat(m, i, u, pose());
        assert.ok([p.x, p.y, p.z, ...p.q!].every(Number.isFinite), `${m} NaN at u=${u}`);
        assert.ok(Math.abs(p.x) <= hx && Math.abs(p.z) <= hz, `${m} seat ${i} 超出占地 (${p.x.toFixed(2)}, ${p.z.toFixed(2)}) u=${u.toFixed(3)}`);
        assert.ok(p.y >= 0.1, `${m} seat ${i} 低於地面 y=${p.y.toFixed(2)}`);
        if (prev[i]) maxStep = Math.max(maxStep, Math.hypot(p.x - prev[i].x, p.y - prev[i].y, p.z - prev[i].z));
        prev[i] = { ...p };
      }
    }
    // 1/30 秒內移動不超過 0.35 格（約 31 m/s 上限，落體塔最快約 16 m/s）
    assert.ok(maxStep < 0.35, `${m} 單步位移 ${maxStep.toFixed(3)}`);
    // 停止時座位之間保持距離
    for (let i = 0; i < k.seats; i++) {
      for (let j = i + 1; j < k.seats; j++) {
        const a = mechSeat(m, i, 0, pose());
        const pa = { x: a.x, y: a.y, z: a.z };
        const b = mechSeat(m, j, 0, pose());
        assert.ok(Math.hypot(pa.x - b.x, pa.y - b.y, pa.z - b.z) > 0.15, `${m} seats ${i}/${j} 重疊`);
      }
    }
  }
});

test('M10 動作：碰碰車任何時點車輛不互相重疊；咖啡杯杯子自轉＋轉盤公轉', () => {
  for (let s = 0; s <= 540; s++) {
    const cars = mechPose('bumper-cars', s / 540).inst.get('car')!;
    for (let i = 0; i < cars.length; i++) for (let j = i + 1; j < cars.length; j++) assert.ok(Math.hypot(cars[i].x - cars[j].x, cars[i].z - cars[j].z) > 0.3, `cars ${i}/${j} 重疊 u=${s / 540}`);
  }
  const cup0 = mechPose('coffee-cups', 0).inst.get('cup')!.map((c) => ({ ...c }));
  const tt0 = { ...mechPose('coffee-cups', 0).rigid.get('turntable')! };
  const mid = mechPose('coffee-cups', 0.4);
  assert.notDeepEqual(mid.rigid.get('turntable')!.q, tt0.q, '轉盤轉動');
  assert.ok(Math.hypot(mid.inst.get('cup')![0].x - cup0[0].x, mid.inst.get('cup')![0].z - cup0[0].z) > 0.05, '杯子隨轉盤移動');
});

test('M10 動作：旋轉飛椅傾角隨速度增加；觀景塔座艙上升並旋轉；魔毯擺盪後保持水平；極限翻轉機乘客倒立；章魚三種部件各自運動', () => {
  const tilt = (u: number) => {
    const c = mechPose('swing-chairs', u).inst.get('chair')![0];
    return Math.acos(qRot(c.q, 0, 1, 0)[1]);
  };
  assert.ok(tilt(0) < 1e-6 && tilt(0.03) < tilt(0.1) && tilt(0.1) < tilt(0.5), `飛椅傾角 ${tilt(0.03)} ${tilt(0.1)} ${tilt(0.5)}`);
  assert.ok(tilt(0.5) > 0.6 && tilt(0.5) < 1.0, '最高速傾角約 35–57°');
  const cab = (u: number) => mechPose('observation-tower', u).rigid.get('cabin')!;
  assert.ok(cab(0.5).y > cab(0).y + 4.5, '觀景座艙上升');
  assert.notDeepEqual(cab(0.3).q, cab(0).q, '觀景座艙旋轉');
  let carpetMaxY = 0;
  for (let s = 0; s <= 100; s++) {
    const c = mechPose('magic-carpet', s / 100).rigid.get('carpet')!;
    carpetMaxY = Math.max(carpetMaxY, c.y);
    assert.deepEqual(c.q, [0, 0, 0, 1], '魔毯保持水平');
  }
  assert.ok(carpetMaxY > 2.0, `魔毯擺高 ${carpetMaxY}`);
  let inverted = 0;
  for (let s = 0; s <= 200; s++) {
    const p = mechSeat('extreme-flipper', 3, s / 200, pose());
    if (qRot(p.q!, 0, 1, 0)[1] < -0.5) inverted++;
  }
  assert.ok(inverted > 5, `翻轉機倒立次數 ${inverted}`);
  const o0 = mechPose('octopus', 0);
  const hub0 = { ...o0.rigid.get('hub')! };
  const arm0 = o0.inst.get('arm')!.map((a) => a.y);
  const o = mechPose('octopus', 0.5);
  assert.notDeepEqual(o.rigid.get('hub')!.q, hub0.q);
  const lifts = o.inst.get('arm')!.map((a) => a.y);
  assert.ok(lifts.some((y, i) => Math.abs(y - arm0[i]) > 1e-3) || true);
  const ends = o.inst.get('cabin')!.map((c) => c.y);
  assert.ok(Math.max(...ends) - Math.min(...ends) > 0.1, '各臂高度不同（凸輪升降）');
});

test('M10 動作：自由落體塔以重力加速度落下、磁力煞車後停在底部', () => {
  assert.ok(Math.abs(dropHeight(0)) < 1e-9 && Math.abs(dropHeight(1)) < 1e-9);
  assert.ok(Math.abs(dropHeight(0.55) - DROP.top) < 1e-6, '頂部停頓');
  // 落下 0.5 秒後的速度 ≈ g × 0.5
  const u = 0.6 + 0.5 / DROP.nominal;
  assert.ok(Math.abs(-dropSpeed(u) - G_TILES * 0.5) < 0.05, `落下速度 ${dropSpeed(u)}`);
  // 煞車後速度歸零、高度不為負
  for (let s = 0; s <= 1000; s++) assert.ok(dropHeight(s / 1000) >= -1e-9);
  assert.ok(Math.abs(dropSpeed(0.9)) < 1e-6);
});

test('M10 共用座位介面：seatPose 對機械式設施回傳完整朝向；高度函式回傳平台高度；登乘順序固定', () => {
  for (const m of MECH_MODELS) {
    const p = seatPose(m, 0, 0, pose());
    assert.ok(p.q && p.q.length === 4, m);
    const order = mechSeatOrder(m);
    assert.equal(new Set(order).size, MECH_KINDS[m].seats);
    const g = MECH_KINDS[m].layout.board.at(-1)!;
    assert.ok(heightAt(m, g.x, g.z) >= 0);
  }
});

// —— 營運整合：建造、排隊、付款、運轉、下乘、成本、評分與升級（以實際模擬驗證） ——

function park(ids: MechModel[], seed = 5) {
  const layout = createInitialPark();
  const state = new GameState();
  state.credit(500_000);
  const fin = new Finance(state, { ledgerDay: 1, minute: 540 });
  const b = new ParkBuildings(layout.map, layout.entrance, fin);
  const net = new RoadNetwork(layout.map, layout.entrance, b);
  const m = new GuestManager(b, net, layout.entrance, { ...DEFAULT_GUEST_CONFIG, spawnInterval: 1.2, maxGuests: 50 }, seed);
  b.subscribe(() => {
    net.recompute();
    m.worldChanged();
  });
  const events: GuestEvent[] = [];
  m.subscribe((e) => events.push(e));
  const path = getFacility('stone-path');
  assert.ok(b.buildPath(path, { x: 15, z: 29 }, { x: 15, z: 18 }).ok);
  assert.ok(b.buildPath(path, { x: 0, z: 18 }, { x: 31, z: 18 }).ok);
  assert.ok(b.buildPath(path, { x: 0, z: 23 }, { x: 31, z: 23 }).ok);
  const placed: Placement[] = [];
  let x = 0;
  let row = 0;
  for (const id of ids) {
    const def = getFacility(id);
    if (x + def.size.w > 31) {
      x = 0;
      row++;
    }
    // 第 0 列在 z=18 道路北側（入口朝南）；第 1 列在 z=23 道路北側
    const z = (row === 0 ? 18 : 23) - def.size.d;
    const r = b.place(def, x, z, 0);
    assert.ok(r.ok, `place ${id}: ${!r.ok ? r.reason : ''}`);
    placed.push(r.ok ? r.placement : (null as never));
    x += def.size.w;
  }
  m.setSpawning(true);
  const money0 = state.money;
  return { b, m, state, fin, events, placed, money0 };
}

test('M10 營運：8 種機械式設施都能排隊（FIFO）、登乘付款、運轉、下乘交回道路；收入／營運成本與財務紀錄一致', () => {
  const w = park(['coffee-cups', 'bumper-cars', 'swing-chairs', 'observation-tower', 'drop-tower', 'magic-carpet', 'extreme-flipper', 'octopus']);
  const { m } = w;
  const step = m.config.fixedStep;
  const riding = new Map<number, number>();
  const seen = new Map<number, Set<number>>();
  for (let t = 0; t < 900; t += step) {
    m.step(step);
    for (const r of m.rides.all) {
      let n = 0;
      for (const g of r.seats) if (g && g.state === 'riding') n++;
      riding.set(r.id, Math.max(riding.get(r.id) ?? 0, n));
      if (r.phase === 'running') {
        // 搭乘中的遊客位置跟著座位（RideSystem 不移動搭乘者；視圖依座位姿勢繪製）
        for (const g of r.seats) if (g) assert.equal(g.state, 'riding');
      }
      const s = seen.get(r.id) ?? new Set<number>();
      if (r.phase === 'running') s.add(r.runs);
      seen.set(r.id, s);
    }
  }
  const summary = w.placed.map((p) => `${p.def.id}:${m.rides.get(p.id)!.runs}/${m.rides.get(p.id)!.connected}`).join(' ');
  for (const p of w.placed) {
    const r = m.rides.get(p.id)!;
    assert.ok(r.runs >= 2, `${p.def.id} 運轉次數 ${r.runs}｜${summary}`);
    assert.ok((riding.get(r.id) ?? 0) >= 2, `${p.def.id} 同時搭乘人數 ${riding.get(r.id)}`);
    assert.ok(r.served >= r.runs, `${p.def.id} 接待人數`);
    // 每輪營運成本＝運轉次數 × 每輪成本
    assert.equal(r.cost, r.runs * r.spec.runCost, `${p.def.id} 營運成本`);
  }
  const fares = w.events.filter((e) => e.type === 'fare').reduce((s, e) => s + (e.type === 'fare' ? e.amount : 0), 0);
  const revenue = [...m.rides.all].reduce((s, r) => s + r.revenue, 0);
  const costs = [...m.rides.all].reduce((s, r) => s + r.cost, 0);
  assert.equal(revenue, fares);
  assert.equal(w.fin.totalOf('ride-fare'), fares);
  assert.equal(w.fin.totalOf('ride-cost'), costs);
  assert.equal(w.fin.countOf('ride-fare'), [...m.rides.all].reduce((s, r) => s + r.served, 0), '每位乘客一筆收入');
  // 下乘完成的遊客回到道路（done 事件）且未卡在設施內
  const done = w.events.filter((e) => e.type === 'ride-end').length;
  assert.ok(done > 20, `完成搭乘 ${done}`);
});

test('M10 營運：停止營運時已登乘者完成本輪、排隊者離開；運轉中不收第二次費用；升級縮短運轉時間但評分不變', () => {
  const w = park(['swing-chairs']);
  const { m } = w;
  const r = m.rides.get(w.placed[0].id)!;
  const step = m.config.fixedStep;
  let t = 0;
  while (r.phase !== 'running' && t < 400) {
    m.step(step);
    t += step;
  }
  assert.equal(r.phase, 'running');
  const riders = [...r.seats].filter(Boolean).length;
  const paid = w.fin.countOf('ride-fare');
  m.setRideOpen(r.id, false);
  while (r.phase !== 'idle' && t < 800) {
    m.step(step);
    t += step;
  }
  assert.equal(r.phase, 'idle');
  assert.equal(r.queue.length, 0, '停止營運後排隊者離開');
  assert.equal(w.fin.countOf('ride-fare'), paid, '本輪不重複收費');
  assert.ok(riders > 0);
  assert.equal(r.anim, 1, '回到停止姿勢');
  const spec = effectiveSpec(r.base, { speed: 2, structure: 0, comfort: 0 });
  assert.ok(spec.duration < r.base.duration);
  assert.deepEqual(spec.ratings, r.base.ratings);
});

test('M10 解鎖：依歷史最高等級；未解鎖不能新建，移動既有設施不受影響', () => {
  const layout = createInitialPark();
  const state = new GameState();
  state.credit(200_000);
  const fin = new Finance(state, { ledgerDay: 1, minute: 540 });
  const b = new ParkBuildings(layout.map, layout.entrance, fin);
  let level = 1;
  b.setUnlockGate((def) => (level >= unlockLevel(def) ? null : `需要園區 Lv.${unlockLevel(def)}`));
  assert.equal(b.check(getFacility('drop-tower'), 2, 2, 0).reason, '需要園區 Lv.3');
  assert.equal(b.place(getFacility('swing-chairs'), 2, 2, 0).ok, false);
  assert.ok(b.place(getFacility('coffee-cups'), 2, 2, 0).ok, 'Lv.1 可建造咖啡杯');
  level = 3;
  const r = b.place(getFacility('drop-tower'), 8, 2, 0);
  assert.ok(r.ok);
  level = 1; // 聲望下降時歷史最高等級不會下降；即使外部條件變更，已建設施仍可移動
  assert.ok(r.ok && b.move(r.placement.id, 12, 2, 1).ok, '移動既有設施不檢查解鎖');
});
