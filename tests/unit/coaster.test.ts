/**
 * M10 雲霄飛車：藍圖、軌道曲線與框架、驗證、物理測試運轉、評分修正、營運整合與存檔 v9。
 * 所有數值由藍圖重新計算（不讀取模型）；營運以實際固定步長模擬驗證。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createInitialPark } from '../../src/map/parkLayout.ts';
import { GameState } from '../../src/state/GameState.ts';
import { Finance } from '../../src/economy/Finance.ts';
import { GameClock, ParkOps } from '../../src/economy/ParkOps.ts';
import { getFacility, unlockLevel, ridesInGroup } from '../../src/build/catalog.ts';
import { ParkBuildings, type Placement } from '../../src/build/ParkBuildings.ts';
import { RoadNetwork } from '../../src/build/RoadNetwork.ts';
import { GuestManager, type GuestEvent } from '../../src/guests/GuestManager.ts';
import { DEFAULT_GUEST_CONFIG } from '../../src/guests/guestConfig.ts';
import { GROUP_RULES } from '../../src/guests/groups.ts';
import { RIDE_SPECS } from '../../src/rides/rideConfig.ts';
import { seatPose, type SeatPose } from '../../src/rides/rideGeometry.ts';
import { BLUEPRINTS, BLUEPRINT_IDS, COASTER_MODELS, type CoasterBlueprint, type CoasterModel } from '../../src/rides/coaster/blueprints.ts';
import { buildCoaster, coasterLap } from '../../src/rides/coaster/coaster.ts';
import { carOffset, profileS, trainLength, trainSeats, type CoasterStats } from '../../src/rides/coaster/physics.ts';
import { frameAt, newFrame, segTypeAt } from '../../src/rides/coaster/track.ts';
import { TRACK_RULES, validateTrack } from '../../src/rides/coaster/validate.ts';
import { measuredRatings, TRACK_RATING_RULES, trackRatings } from '../../src/rides/coaster/trackRatings.ts';
import { coasterSeatCount, seatSlot } from '../../src/rides/coaster/coasterRides.ts';
import { coasterInfo } from '../../src/rides/coaster/coasterInfo.ts';
import { applyPark, capturePark } from '../../src/save/parkSave.ts';
import { migrate, parseSave, SAVE_FORMAT, SAVE_VERSION, SaveError, type ParkSave, type SaveFile } from '../../src/save/saveFormat.ts';

const pose = (): SeatPose => ({ x: 0, y: 0, z: 0, yaw: 0, roll: 0, straddle: false, q: null });
const kmh = (v: number) => v * 3 * 3.6;

// —— 1. 藍圖與四種雲霄飛車的差異 ——

test('M10 雲霄飛車資料：四種藍圖的價格／占地／容量／票價／營運成本／設計評分／解鎖等級與規格一致；座位數＝容量', () => {
  const T: Record<CoasterModel, [number, string, number, number, number, [number, number, number], number]> = {
    'family-coaster': [12000, '7×6', 12, 20, 20, [70, 35, 20], 1],
    'wooden-coaster': [26000, '10×8', 20, 35, 40, [85, 65, 45], 2],
    'steel-coaster': [38000, '12×10', 24, 45, 60, [92, 85, 65], 3],
    'launch-coaster': [55000, '14×10', 24, 55, 80, [95, 95, 75], 4],
  };
  for (const m of COASTER_MODELS) {
    const [cost, size, cap, fare, run, [ex, it, na], lv] = T[m];
    const def = getFacility(m);
    const bp = BLUEPRINTS[m];
    assert.equal(def.cost, cost, m);
    assert.equal(`${def.size.w}×${def.size.d}`, size, m);
    assert.equal(`${bp.size.w}×${bp.size.d}`, size, `${m} 藍圖占地`);
    assert.equal(RIDE_SPECS[m].capacity, cap, m);
    assert.equal(coasterSeatCount(m), cap, `${m} 列車座位＝容量`);
    assert.equal(trainSeats(bp.train), cap);
    assert.equal(RIDE_SPECS[m].price, fare, m);
    assert.equal(RIDE_SPECS[m].runCost, run, m);
    assert.deepEqual(RIDE_SPECS[m].ratings, { excitement: ex, intensity: it, nausea: na }, m);
    assert.equal(unlockLevel(def), lv, m);
    assert.equal(bp.model, m);
  }
  assert.equal(new Set(BLUEPRINT_IDS).size, 4, '藍圖 id 不重複');
  assert.deepEqual(ridesInGroup('coaster').map((d) => d.id), [...COASTER_MODELS]);
  // 起始資金 $50,000 可負擔家庭迷你雲霄飛車＋道路與服務設施
  assert.ok(50_000 - getFacility('family-coaster').cost - 60 * getFacility('stone-path').cost - getFacility('burger-shop').cost - getFacility('restroom').cost > 20_000);
});

const has = (bp: CoasterBlueprint, t: string) => bp.segments.some((s) => s.type === t);

test('M10 四種雲霄飛車明顯不同：家庭款低矮無翻轉；木製有鏈條／落差／騰空坡／傾斜彎；鋼製至少一個垂直迴環且進站前煞車；彈射款有彈射段、騰空坡、高速彎與終點煞車', () => {
  const st = (m: CoasterModel) => buildCoaster(BLUEPRINTS[m]).lap.stats!;
  const fam = BLUEPRINTS['family-coaster'];
  assert.equal(fam.style, 'family');
  assert.ok(!has(fam, 'loop') && !has(fam, 'launch'));
  assert.equal(st('family-coaster').inversions, 0);
  assert.ok(st('family-coaster').maxHeight < 5, `家庭款最高 ${st('family-coaster').maxHeight}`);
  assert.ok(st('family-coaster').maxSpeed < 30);
  assert.ok(st('family-coaster').minVertG > 0, '家庭款沒有負 G');

  const wood = BLUEPRINTS['wooden-coaster'];
  assert.equal(wood.style, 'wooden');
  for (const t of ['lift', 'drop', 'hill', 'banked']) assert.ok(has(wood, t), `木製有 ${t}`);
  assert.ok(!has(wood, 'loop'));
  assert.equal(st('wooden-coaster').inversions, 0);
  assert.ok(st('wooden-coaster').airtime > 0, '木製有騰空時間');

  const steel = BLUEPRINTS['steel-coaster'];
  assert.equal(steel.style, 'steel');
  assert.ok(has(steel, 'loop') && has(steel, 'banked') && has(steel, 'lift'));
  assert.ok(st('steel-coaster').inversions >= 1);
  const lastLoop = steel.segments.map((s) => s.type).lastIndexOf('loop');
  const lastBrake = steel.segments.map((s) => s.type).lastIndexOf('brake');
  assert.ok(lastBrake > lastLoop, '煞車在迴環之後');
  assert.ok(steel.segments.slice(lastBrake + 1).every((s) => s.type === 'turn' || s.type === 'straight'), '煞車後直接回到車站');

  const launch = BLUEPRINTS['launch-coaster'];
  assert.equal(launch.style, 'launch');
  assert.ok(has(launch, 'launch') && has(launch, 'hill') && has(launch, 'banked') && has(launch, 'brake'));
  assert.ok(!has(launch, 'lift'), '彈射款不使用鏈條');
  assert.ok(st('launch-coaster').airtime > 0);
  const lb = launch.segments.map((s) => s.type).lastIndexOf('brake');
  assert.ok(launch.segments.slice(lb + 1).every((s) => ['turn', 'banked', 'straight'].includes(s.type)), '終點煞車');
  // 速度：家庭 < 木製 < 彈射；鋼製 < 彈射
  assert.ok(st('family-coaster').maxSpeed < st('wooden-coaster').maxSpeed);
  assert.ok(st('wooden-coaster').maxSpeed < st('launch-coaster').maxSpeed);
  assert.ok(st('steel-coaster').maxSpeed < st('launch-coaster').maxSpeed);
});

// —— 2. 軌道曲線、弧長取樣與框架 ——

test('M10 軌道：封閉、方向與坡度一致；弧長等距取樣、無 NaN／跳點；框架正交且連續（迴環內不翻轉）；在占地內、不低於地面', () => {
  for (const m of COASTER_MODELS) {
    const c = buildCoaster(BLUEPRINTS[m]);
    const { centerline: cl, path } = c;
    assert.ok(cl.closeError < 0.06, `${m} 封閉誤差 ${cl.closeError}`);
    assert.ok(cl.headingError < TRACK_RULES.maxHeadingError, `${m} 方向誤差`);
    const n = path.n;
    const hx = BLUEPRINTS[m].size.w / 2;
    const hz = BLUEPRINTS[m].size.d / 2;
    const cos = Math.cos((TRACK_RULES.maxBendStep * Math.PI) / 180);
    let minUp = 1;
    for (let i = 0; i < n; i++) {
      const a = i * 3;
      const b = ((i + 1) % n) * 3;
      const P = path.pos;
      const T = path.tan;
      const U = path.up;
      const R = path.right;
      for (let k = 0; k < 3; k++) assert.ok(Number.isFinite(P[a + k]) && Number.isFinite(T[a + k]) && Number.isFinite(U[a + k]), `${m} NaN @${i}`);
      const d = Math.hypot(P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]);
      assert.ok(d > path.ds * 0.5 && d < path.ds * 1.5, `${m} 取樣間距 ${d} @${i}`);
      const dot = (x: Float64Array, y: Float64Array, i0: number, j0: number) => x[i0] * y[j0] + x[i0 + 1] * y[j0 + 1] + x[i0 + 2] * y[j0 + 2];
      assert.ok(Math.abs(dot(T, T, a, a) - 1) < 1e-6 && Math.abs(dot(U, U, a, a) - 1) < 1e-6 && Math.abs(dot(R, R, a, a) - 1) < 1e-6, `${m} 單位向量 @${i}`);
      assert.ok(Math.abs(dot(T, U, a, a)) < 1e-6 && Math.abs(dot(T, R, a, a)) < 1e-6 && Math.abs(dot(U, R, a, a)) < 1e-6, `${m} 正交 @${i}`);
      assert.ok(dot(U, U, a, b) > cos, `${m} 框架翻轉 @${i}`);
      assert.ok(dot(T, T, a, b) > cos, `${m} 方向突變 @${i}`);
      assert.ok(Math.abs(P[a]) <= hx && Math.abs(P[a + 2]) <= hz, `${m} 超出占地 @${i}`);
      assert.ok(P[a + 1] >= TRACK_RULES.minRailY, `${m} 低於地面 @${i}`);
      minUp = Math.min(minUp, U[a + 1]);
    }
    if (m === 'steel-coaster') assert.ok(minUp < -0.95, '迴環頂端列車倒轉（上方向朝下）');
    else assert.ok(minUp > 0, `${m} 沒有倒轉`);
    // 弧長 0 為車站停車點；s 循環
    assert.equal(segTypeAt(path, 0), 'station');
    const f0 = frameAt(path, 0, newFrame());
    const fL = frameAt(path, path.length, newFrame());
    assert.ok(Math.hypot(f0.x - fL.x, f0.y - fL.y, f0.z - fL.z) < 1e-9, 's＝長度與 s＝0 相同位置');
    assert.deepEqual(validateTrack(c).issues, [], `${m} 驗證通過`);
  }
});

// —— 3. 驗證失敗案例 ——

function variant(bp: CoasterBlueprint, id: string, change: (b: CoasterBlueprint) => Partial<CoasterBlueprint>): CoasterBlueprint {
  return { ...bp, id: `test-${id}`, ...change(bp) };
}
const codes = (bp: CoasterBlueprint, occ?: (x: number, z: number) => boolean) => validateTrack(buildCoaster(bp), occ).issues.map((i) => i.code);

test('M10 軌道驗證：未封閉、車站過短、零長度段、超出占地、與其他建築重疊、列車無法跑完一圈都會被拒絕並說明原因', () => {
  const fam = BLUEPRINTS['family-coaster'];
  const longer = variant(fam, 'open', (b) => ({ segments: b.segments.map((s, i) => (i === 3 ? { ...s, len: (s.len ?? 0) + 1.2 } : s)) }));
  assert.ok(codes(longer).includes('closure'), `未封閉 ${codes(longer)}`);
  const shortSt = variant(fam, 'short', (b) => ({ segments: b.segments.map((s, i) => (i === 0 ? { ...s, len: 1 } : s)) }));
  assert.ok(codes(shortSt).includes('station'), '車站過短');
  const zero = variant(fam, 'zero', (b) => ({ segments: [...b.segments.slice(0, 2), { type: 'straight', len: 0 }, ...b.segments.slice(2)] }));
  assert.ok(codes(zero).includes('segment'), '零長度段');
  const small = variant(fam, 'small', (b) => ({ size: { w: b.size.w - 2, d: b.size.d } }));
  assert.ok(codes(small).includes('bounds'), '超出占地');
  assert.ok(codes(fam, () => false).includes('building'), '軌道經過不屬於此設施的地格');
  assert.deepEqual(codes(fam, () => true), [], '占地都屬於此設施時通過');
  // 摩擦極大：列車停在半途（無法跑完一圈）
  const stuck = variant(fam, 'stuck', (b) => ({ physics: { ...b.physics, friction: 0.6 } }));
  const sc = buildCoaster(stuck);
  assert.equal(sc.lap.ok, false);
  assert.ok(sc.lap.reason, '列出失敗原因');
  assert.ok(codes(stuck).includes('lap'));
  for (const i of validateTrack(sc).issues) assert.ok(i.message.length > 4 && /[一-鿿]/.test(i.message), '原因為繁體中文');
});

// —— 4. 物理測試運轉 ——

test('M10 物理：四座雲霄飛車都能跑完一圈（固定步長、可重現）；弧長單調增加、速度有限；運轉＋上下車接近規格週期；營運效率縮短出發檢查與車站段', () => {
  const cycle: Record<CoasterModel, number> = { 'family-coaster': 25, 'wooden-coaster': 35, 'steel-coaster': 40, 'launch-coaster': 35 };
  for (const m of COASTER_MODELS) {
    const bp = BLUEPRINTS[m];
    const c = buildCoaster(bp);
    const lap = c.lap;
    assert.ok(lap.ok, `${m}: ${lap.reason}`);
    for (let i = 1; i < lap.s.length; i++) {
      assert.ok(lap.s[i] >= lap.s[i - 1] - 1e-6, `${m} 弧長倒退 @${i}`);
      assert.ok(lap.v[i] >= 0 && lap.v[i] < 25, `${m} 速度 ${lap.v[i]}`);
    }
    assert.ok(Math.abs(lap.s[lap.s.length - 1] - c.path.length) < 0.05, `${m} 回到車站停車點`);
    assert.equal(lap.v[lap.v.length - 1] < 0.05, true, `${m} 停在車站`);
    // 每輪運轉秒數＋上下車（約 6 秒）接近規格週期 ±4 秒
    const total = lap.duration + 6;
    assert.ok(Math.abs(total - cycle[m]) <= 4, `${m} 週期 ${total.toFixed(1)} vs ${cycle[m]}`);
    assert.equal(RIDE_SPECS[m].capacity, trainSeats(bp.train));
    // 可重現
    const again = coasterLap({ ...bp, id: `${bp.id}-again` }, 0);
    assert.equal(again.duration, lap.duration);
    // 營運效率（M08-B 升級）：出發檢查縮短、車站／鏈條加快 → 總時間較短
    const fast = coasterLap(bp, 0.2);
    assert.ok(fast.ok && fast.duration < lap.duration, `${m} 效率升級 ${fast.duration} < ${lap.duration}`);
    assert.ok(fast.hold < lap.hold);
    // 統計合理
    const s = lap.stats!;
    assert.ok(s.length > 40 && s.length < 200, `${m} 長度 ${s.length}`);
    assert.ok(s.maxVertG < 4.6 && s.minVertG > -1.3 && s.maxLatG < 1.6, `${m} G 值 ${s.minVertG}..${s.maxVertG} / ${s.maxLatG}`);
    assert.ok(Math.abs(kmh(Math.max(...lap.v)) - s.maxSpeed) < 3, `${m} 最高速 ${s.maxSpeed}`);
    // 列車沿弧長排列：相鄰車廂相距 spacing
    for (let k = 1; k < bp.train.cars; k++) assert.ok(Math.abs(carOffset(bp.train, k) - carOffset(bp.train, k - 1) - bp.train.spacing) < 1e-9);
    assert.ok(trainLength(bp.train) + 0.35 <= (bp.segments[0].len ?? 0), `${m} 車站可容納整列車`);
  }
});

test('M10 乘客座位跟隨車廂：同排兩座距離固定、位置連續、坐在軌道上方；停在車站時座位在月台旁', () => {
  for (const m of COASTER_MODELS) {
    const bp = BLUEPRINTS[m];
    const lap = buildCoaster(bp).lap;
    const n = coasterSeatCount(m);
    let prev: SeatPose[] = [];
    const step = 1 / 30;
    for (let t = 0; t <= lap.duration; t += step) {
      const s = profileS(lap, t);
      const cur: SeatPose[] = [];
      for (let i = 0; i < n; i++) {
        const p = seatPose(m, i, s, pose());
        assert.ok([p.x, p.y, p.z, ...p.q!].every(Number.isFinite), `${m} NaN`);
        assert.ok(p.y > 0.2, `${m} 座位高度 ${p.y}`);
        if (prev[i]) assert.ok(Math.hypot(p.x - prev[i].x, p.y - prev[i].y, p.z - prev[i].z) < 0.7, `${m} 座位跳動 t=${t}`);
        cur.push({ ...p });
      }
      // 同排相鄰座位距離＝seatGap（剛體）
      for (let i = 0; i + 1 < n; i++) {
        const a = seatSlot(m, i);
        const b = seatSlot(m, i + 1);
        if (a.car === b.car && a.row === b.row) assert.ok(Math.abs(Math.hypot(cur[i].x - cur[i + 1].x, cur[i].y - cur[i + 1].y, cur[i].z - cur[i + 1].z) - bp.train.seatGap) < 1e-6);
      }
      prev = cur;
    }
    // 停在車站：所有座位都在車站 x 範圍內，緊鄰月台
    for (let i = 0; i < n; i++) {
      const p = seatPose(m, i, 0, pose());
      assert.ok(p.x >= bp.station.x0 - 0.05 && p.x <= bp.station.x1 + 0.05, `${m} seat ${i} 在車站內`);
      assert.ok(Math.abs(p.z - bp.station.z) < 0.25);
    }
  }
});

// —— 5. 評分修正 ——

test('M10 評分：設計值依軌道實測統計修正（每項最多 ±12、限制 0–100）；速度越快不會無限提高樂趣度；兒童只能搭乘刺激度 ≤ 40 的家庭款', () => {
  const R = TRACK_RATING_RULES;
  for (const m of COASTER_MODELS) {
    const design = RIDE_SPECS[m].ratings;
    const r = trackRatings(design, buildCoaster(BLUEPRINTS[m]).lap.stats!);
    for (const k of ['excitement', 'intensity', 'nausea'] as const) {
      assert.ok(r[k] >= 0 && r[k] <= 100, `${m} ${k}`);
      assert.ok(Math.abs(r[k] - design[k]) <= R.maxCorrection + 1e-9, `${m} ${k} 修正 ${r[k]} vs ${design[k]}`);
    }
  }
  // 極端數據：仍在範圍內，樂趣度不因速度無限上升
  const base = buildCoaster(BLUEPRINTS['launch-coaster']).lap.stats!;
  const crazy: CoasterStats = { ...base, maxSpeed: 400, avgSpeed: 200, maxVertG: 9, minVertG: -4, maxLatG: 5, inversions: 15, sharpTurns: 40, airtime: 30, length: 2000, maxDrop: 300, maxHeight: 300 };
  const mc = measuredRatings(crazy);
  const mb = measuredRatings(base);
  assert.ok(mc.excitement < mb.excitement, `過度刺激會降低樂趣度 ${mc.excitement} < ${mb.excitement}`);
  const capped = trackRatings({ excitement: 99, intensity: 99, nausea: 99 }, crazy);
  for (const v of Object.values(capped)) assert.ok(v <= 100 && v >= 0);
  const low = trackRatings({ excitement: 2, intensity: 2, nausea: 2 }, { ...base, maxSpeed: 0, avgSpeed: 0, maxVertG: 1, minVertG: 1, maxLatG: 0, inversions: 0, sharpTurns: 0, airtime: 0, length: 0, maxDrop: 0, maxHeight: 0 });
  for (const v of Object.values(low)) assert.ok(v >= 0);
  // 兒童刺激度上限
  const childCap = GROUP_RULES.ages.child.maxIntensityCap;
  const corrected = (m: CoasterModel) => trackRatings(RIDE_SPECS[m].ratings, buildCoaster(BLUEPRINTS[m]).lap.stats!).intensity;
  assert.ok(corrected('family-coaster') <= childCap, `家庭款刺激度 ${corrected('family-coaster')} ≤ ${childCap}`);
  for (const m of ['wooden-coaster', 'steel-coaster', 'launch-coaster'] as const) assert.ok(corrected(m) > childCap, `${m} 兒童不能搭乘`);
});

// —— 6. 營運整合 ——

function world(seed = 7) {
  const layout = createInitialPark();
  const state = new GameState();
  state.credit(200_000);
  const clock = new GameClock();
  const finance = new Finance(state, clock);
  const buildings = new ParkBuildings(layout.map, layout.entrance, finance);
  const network = new RoadNetwork(layout.map, layout.entrance, buildings);
  const guests = new GuestManager(buildings, network, layout.entrance, { ...DEFAULT_GUEST_CONFIG, spawnInterval: 1.5, maxGuests: 40 }, seed);
  buildings.subscribe(() => {
    network.recompute();
    guests.worldChanged();
  });
  const ops = new ParkOps(clock, state, finance, guests);
  ops.attachLand(layout.land);
  const events: GuestEvent[] = [];
  guests.subscribe((e) => events.push(e));
  const path = getFacility('stone-path');
  const env = { map: layout.map, entrance: layout.entrance };
  return { layout, env, state, clock, finance, buildings, network, guests, ops, events, path, land: layout.land };
}
type World = ReturnType<typeof world>;
const run = (w: World, sec: number) => {
  const h = w.guests.config.fixedStep;
  for (let t = 0; t < sec; t += h) w.guests.step(h);
};
const file = (park: ParkSave): SaveFile => ({ format: SAVE_FORMAT, version: SAVE_VERSION, gameVersion: '0.5.0', savedAt: '2026-12-14T00:00:00.000Z', revision: 1, saveId: 'test', park });

function famPark(seed = 7, road = true) {
  const w = world(seed);
  const p = w.buildings.place(getFacility('family-coaster'), 0, 12, 0);
  assert.ok(p.ok, p.ok ? '' : p.reason);
  if (road) {
    assert.ok(w.buildings.buildPath(w.path, { x: 15, z: 29 }, { x: 15, z: 18 }).ok);
    assert.ok(w.buildings.buildPath(w.path, { x: 0, z: 18 }, { x: 15, z: 18 }).ok);
  }
  return { w, p: p.ok ? p.placement : (null as never as Placement) };
}

test('M10 營運：未測試不接待遊客；未連接道路的測試會說明原因；空車測試不收費、不扣營運成本、不磨損、不能移動；通過後依實測修正評分', () => {
  const { w, p } = famPark(7, false);
  const rs = w.guests.rides;
  const r = rs.get(p.id)!;
  assert.equal(rs.status(r), 'untested');
  assert.equal(rs.accepting(r), false);
  const bad = w.guests.testCoaster(p.id);
  assert.equal(bad.ok, false);
  assert.ok(bad.issues!.some((s) => s.includes('道路')), bad.reason);
  assert.equal(coasterInfo(r)!.testState, 'failed');
  assert.ok(w.buildings.buildPath(w.path, { x: 15, z: 29 }, { x: 15, z: 18 }).ok);
  assert.ok(w.buildings.buildPath(w.path, { x: 0, z: 18 }, { x: 15, z: 18 }).ok);
  w.guests.setSpawning(true);
  run(w, 60);
  assert.equal(r.served, 0, '未測試不接待');
  assert.equal(r.queue.length, 0);
  w.guests.setSpawning(false);
  run(w, 90);
  const money = w.state.money;
  const ledger = w.finance.count;
  const ok = w.guests.testCoaster(p.id);
  assert.ok(ok.ok, ok.reason);
  assert.equal(r.phase, 'testing');
  assert.ok(w.guests.lockReason(p.id)?.includes('測試'), '測試中不能移動或拆除');
  assert.equal(w.buildings.move(p.id, 1, 12, 0).ok, false);
  const dur = r.durability;
  let maxAnim = 0;
  for (let t = 0; t < 40 && r.phase === 'testing'; t += 1 / 30) {
    w.guests.step(1 / 30);
    maxAnim = Math.max(maxAnim, r.anim);
  }
  assert.equal(r.phase, 'idle');
  assert.ok(maxAnim > buildCoaster(BLUEPRINTS['family-coaster']).path.length * 0.95, '空車跑完一圈');
  assert.equal(w.state.money, money, '測試不收費也不扣成本');
  assert.equal(w.finance.count, ledger, '測試沒有財務紀錄');
  assert.equal(r.runs, 0);
  assert.equal(r.durability, dur, '測試不磨損');
  assert.equal(r.coaster!.tested, true);
  assert.equal(rs.status(r), 'idle');
  const stats = r.coaster!.result!.stats!;
  assert.deepEqual(rs.ratings(r), trackRatings(RIDE_SPECS['family-coaster'].ratings, stats));
  assert.ok(w.events.some((e) => e.type === 'coaster-tested' && e.ok));
});

test('M10 營運：通過測試後 FIFO 排隊、登乘付款、每輪扣一次營運成本、乘客坐在座位上；營運效率升級縮短每輪時間；移動後需重新測試', () => {
  const { w, p } = famPark(9);
  const rs = w.guests.rides;
  const r = rs.get(p.id)!;
  assert.ok(w.guests.testCoaster(p.id).ok);
  run(w, 30);
  assert.equal(r.coaster!.tested, true);
  w.guests.setSpawning(true);
  let seenRiders = 0;
  const h = w.guests.config.fixedStep;
  for (let t = 0; t < 600; t += h) {
    w.guests.step(h);
    if (r.phase === 'running') {
      let n = 0;
      for (let i = 0; i < r.seats.length; i++) {
        const g = r.seats[i];
        if (!g) continue;
        assert.equal(g.state, 'riding');
        assert.equal(g.seat, i);
        n++;
      }
      seenRiders = Math.max(seenRiders, n);
    }
  }
  assert.ok(r.runs >= 4, `運轉 ${r.runs}`);
  assert.ok(seenRiders >= 2, `同時乘客 ${seenRiders}`);
  assert.equal(r.cost, r.runs * r.spec.runCost);
  assert.equal(w.finance.totalOf('ride-cost'), r.cost);
  assert.equal(w.finance.totalOf('ride-fare'), r.revenue);
  assert.equal(w.finance.countOf('ride-fare'), r.served, '每位乘客一筆票價');
  assert.ok(r.durability < 100, '營運會磨損');
  // 每輪時間＝物理運轉表
  assert.equal(rs.runDuration(r), coasterLap(BLUEPRINTS['family-coaster'], 0).duration);
  // 營運效率升級
  const ratings = rs.ratings(r);
  w.guests.setSpawning(false);
  run(w, 120);
  assert.ok(rs.setUpgrades(p.id, { speed: 2, structure: 0, comfort: 0 }));
  assert.ok(rs.runDuration(r) < coasterLap(BLUEPRINTS['family-coaster'], 0).duration);
  assert.equal(r.spec.duration, Math.round(rs.runDuration(r) * 10) / 10);
  assert.deepEqual(rs.ratings(r), ratings, '升級不改變評分');
  // 移動後重新測試
  assert.equal(rs.occupancy(p.id), 0);
  const mv = w.buildings.move(p.id, 1, 12, 0);
  assert.ok(mv.ok, mv.reason ?? '');
  assert.equal(r.coaster!.tested, false);
  assert.equal(rs.status(r), 'untested');
});

// —— 7. 存檔 v9 ——

test('M10 存檔 v9：只保存藍圖 id 與測試狀態（不保存軌道、列車、統計）；讀檔後評分與運轉表由藍圖重新計算；錯誤藍圖被拒絕；八個舊版真實存檔遷移後 coaster＝null', () => {
  assert.equal(SAVE_VERSION, 10); // M11 起為 v10（園區容量等）；v9 內容的檢查不變
  const { w, p } = famPark(11);
  const wp = w.buildings.place(getFacility('wooden-coaster'), 16, 10, 0);
  assert.ok(wp.ok, wp.ok ? '' : wp.reason);
  assert.ok(w.guests.testCoaster(p.id).ok);
  run(w, 30);
  const raw = JSON.stringify(file(capturePark(w as never)));
  const parsed = JSON.parse(raw) as { park: { rides: { id: number; coaster: unknown }[] } };
  const byId = new Map(parsed.park.rides.map((r) => [r.id, r.coaster]));
  assert.deepEqual(byId.get(p.id), { blueprint: 'bp-family-meadow', tested: true });
  assert.deepEqual(byId.get(wp.ok ? wp.placement.id : -1), { blueprint: BLUEPRINTS['wooden-coaster'].id, tested: false });
  assert.ok(!/"stats"|"pos"|"lap"|"segments"/.test(raw), '不保存軌道與統計');
  const w2 = world();
  applyPark(w2 as never, parseSave(raw, w2.env).park);
  const r2 = w2.guests.rides.get(p.id)!;
  assert.equal(r2.coaster!.tested, true);
  assert.deepEqual(w2.guests.rides.ratings(r2), w.guests.rides.ratings(w.guests.rides.get(p.id)!));
  assert.equal(w2.guests.rides.status(r2), 'idle');
  assert.equal(w2.guests.rides.get(wp.ok ? wp.placement.id : -1)!.coaster!.tested, false);
  // 錯誤藍圖、非雲霄飛車帶 coaster 資料 → 拒絕
  const bad1 = JSON.parse(raw);
  bad1.park.rides.find((r: { id: number }) => r.id === p.id).coaster.blueprint = 'bp-unknown';
  assert.throws(() => parseSave(JSON.stringify(bad1), w2.env), SaveError);
  const bad2 = JSON.parse(raw);
  bad2.park.rides.find((r: { id: number }) => r.id === p.id).coaster = null;
  assert.throws(() => parseSave(JSON.stringify(bad2), w2.env), SaveError);
  // 舊版真實存檔
  const FIX = ['save-v0.1.0-day3.json', 'save-v0.1.0-browser-day1.json', 'save-m07a-day3.json', 'save-v0.2.0-day4.json', 'save-m08a-day4.json', 'save-m08b-day4.json', 'save-v0.3.0-day4.json', 'save-v0.4.0-day4.json'];
  for (const name of FIX) {
    const text = readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8');
    const v8 = migrate(JSON.parse(text), undefined, 8) as { park: { rides: Record<string, unknown>[] } };
    const v9 = migrate(JSON.parse(text), undefined, 9) as { version: number; park: { rides: Record<string, unknown>[] } };
    assert.equal(v9.version, 9, name);
    assert.equal(v9.park.rides.length, v8.park.rides.length);
    v9.park.rides.forEach((r, i) => {
      assert.equal(r.coaster, null, name);
      const { coaster: _c, ...rest } = r;
      assert.deepEqual(rest, v8.park.rides[i], `${name} 其他欄位不變`);
    });
    const w3 = world();
    const park = parseSave(text, w3.env).park;
    applyPark(w3 as never, park);
    assert.equal([...w3.guests.rides.all].length, park.rides.length, name);
  }
});

test('M10 存檔：v0.4.0 真實存檔（v8、群組報表）遷移到 v9 只補 coaster: null，讀取後再存檔不遺失資料', () => {
  const text = readFileSync(new URL('../fixtures/save-v0.4.0-day4.json', import.meta.url), 'utf8');
  const orig = JSON.parse(text) as { version: number; gameVersion: string; park: Record<string, unknown> & { rides: Record<string, unknown>[] } };
  assert.equal(orig.version, 8);
  assert.equal(orig.gameVersion, '0.4.0');
  const v9 = migrate(JSON.parse(text), undefined, 9) as typeof orig;
  assert.equal(v9.version, 9);
  // 設施以外的資料完全不變；設施只多 coaster: null
  const { rides: r8, ...rest8 } = orig.park;
  const { rides: r9, ...rest9 } = v9.park;
  assert.deepEqual(rest9, rest8);
  assert.deepEqual(r9.map(({ coaster, ...r }) => (assert.equal(coaster, null), r)), r8);
  // 讀取 → 擷取：資金、報表（含群組統計）、聲望、土地、員工、設施升級與外觀保留
  const w = world();
  const park = parseSave(text, w.env).park;
  applyPark(w as never, park);
  const again = capturePark(w as never);
  assert.equal(again.money, park.money);
  assert.deepEqual(again.ops.reports, park.ops.reports);
  assert.ok(park.ops.reports.every((r) => r.groups !== null), 'v0.4.0 報表有群組統計');
  assert.deepEqual(again.ops.reputation, park.ops.reputation);
  assert.deepEqual(again.land, park.land);
  assert.deepEqual(again.staff, park.staff);
  assert.deepEqual(again.rides, park.rides);
  assert.deepEqual(again.finance, park.finance);
});
