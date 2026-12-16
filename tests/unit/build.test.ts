import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createInitialPark } from '../../src/map/parkLayout.ts';
import { GameState, STARTING_MONEY } from '../../src/state/GameState.ts';
import { FACILITIES, getFacility, CATEGORY_ORDER, facilitiesIn, DEMOLISH_REFUND_RATE } from '../../src/build/catalog.ts';
import { accessTiles, footprintCells, originFromPointer, pathLine, rotatedSize, type Rotation } from '../../src/build/footprint.ts';
import { ParkBuildings } from '../../src/build/ParkBuildings.ts';
import { RoadNetwork } from '../../src/build/RoadNetwork.ts';
import { BuildController } from '../../src/build/BuildController.ts';

function setup() {
  const park = createInitialPark();
  const state = new GameState();
  const b = new ParkBuildings(park.map, park.entrance, state);
  const net = new RoadNetwork(park.map, park.entrance, b);
  b.subscribe(() => net.recompute());
  return { park, state, b, net };
}

const path = getFacility('stone-path');

// —— 資料定義 ——
test('建造清單：數值與規格一致', () => {
  const expected: Record<string, [number, number, number]> = {
    'stone-path': [50, 1, 1],
    carousel: [6000, 4, 4],
    'ferris-wheel': [12000, 5, 3],
    'pirate-ship': [9000, 5, 3],
    'burger-shop': [2500, 2, 2],
    'drink-shop': [1500, 2, 2],
    restroom: [1000, 2, 2],
    bench: [100, 2, 1],
    'trash-bin': [75, 1, 1],
    'staff-room': [1200, 2, 2],
    'park-tree': [150, 1, 1],
    // M10 新增遊樂設施
    'coffee-cups': [3500, 3, 3],
    'bumper-cars': [7000, 4, 4],
    'swing-chairs': [8500, 4, 4],
    'observation-tower': [10000, 3, 3],
    'drop-tower': [16000, 3, 3],
    'magic-carpet': [11000, 4, 4],
    'extreme-flipper': [18000, 4, 4],
    octopus: [9500, 4, 4],
    // M10 雲霄飛車
    'family-coaster': [12000, 7, 6],
    'wooden-coaster': [26000, 10, 8],
    'steel-coaster': [38000, 12, 10],
    'launch-coaster': [55000, 14, 10],
    // M11 專用排隊道路（每格）
    'queue-path': [75, 1, 1],
  };
  assert.equal(FACILITIES.length, Object.keys(expected).length);
  for (const f of FACILITIES) {
    const e = expected[f.id];
    assert.ok(e, `unexpected ${f.id}`);
    assert.deepEqual([f.cost, f.size.w, f.size.d], e, f.id);
    assert.ok(f.name && f.model, f.id);
  }
  assert.equal(new Set(FACILITIES.map((f) => f.id)).size, FACILITIES.length, 'id 唯一');
  for (const c of CATEGORY_ORDER) assert.ok(facilitiesIn(c).length > 0, `分類 ${c} 有項目`);
  assert.equal(DEMOLISH_REFUND_RATE, 0.5);
});

test('出入口位於占地邊緣、方向朝外', () => {
  for (const f of FACILITIES) {
    for (const rot of [0, 1, 2, 3] as Rotation[]) {
      const cells = footprintCells(f, 10, 10, rot);
      const inside = new Set(cells.map((c) => `${c.x},${c.z}`));
      for (const a of accessTiles(f, 10, 10, rot)) {
        assert.ok(inside.has(`${a.cell.x},${a.cell.z}`), `${f.id} r${rot} 出入口在占地內`);
        assert.ok(!inside.has(`${a.tile.x},${a.tile.z}`), `${f.id} r${rot} 連接格在占地外`);
      }
    }
  }
});

// —— 占地與旋轉 ——
test('旋轉 90 度交換寬深並維持格數', () => {
  const wheel = getFacility('ferris-wheel');
  assert.deepEqual(rotatedSize(wheel, 0), { w: 5, d: 3 });
  assert.deepEqual(rotatedSize(wheel, 1), { w: 3, d: 5 });
  assert.deepEqual(rotatedSize(wheel, 2), { w: 5, d: 3 });
  const cells = footprintCells(wheel, 2, 4, 1);
  assert.equal(cells.length, 15);
  const xs = cells.map((c) => c.x);
  const zs = cells.map((c) => c.z);
  assert.deepEqual([Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)], [2, 4, 4, 8]);
});

test('旋轉後出入口方向：南 → 西 → 北 → 東', () => {
  const shop = getFacility('burger-shop');
  const dirs = ([0, 1, 2, 3] as Rotation[]).map((r) => accessTiles(shop, 5, 5, r)[0].dir);
  assert.deepEqual(dirs, [2, 3, 0, 1]);
  // 旋轉 1：入口格 (0,1) → (0,0)，朝西 → 連接格 (4,5)
  assert.deepEqual(accessTiles(shop, 5, 5, 1)[0].tile, { x: 4, z: 5 });
});

test('以指標為中心計算占地原點', () => {
  const carousel = getFacility('carousel');
  assert.deepEqual(originFromPointer(carousel, 0, 10, 10), { x: 9, z: 9 });
  const wheel = getFacility('ferris-wheel');
  assert.deepEqual(originFromPointer(wheel, 0, 10, 10), { x: 8, z: 9 });
  assert.deepEqual(originFromPointer(wheel, 1, 10, 10), { x: 9, z: 8 });
});

// —— 建造驗證與資金 ——
test('建造成功才扣款，費用正確', () => {
  const { b, state } = setup();
  // M10 起所有項目合計超過起始資金：先補足資金（只檢查每次建造扣除的金額）
  const total = FACILITIES.reduce((s, f) => s + f.cost, 0);
  if (total > STARTING_MONEY) state.credit(total - STARTING_MONEY);
  let money = Math.max(STARTING_MONEY, total);
  let x = 0;
  let z = 0;
  let rowD = 0;
  const rides: number[] = [];
  // M11：專用排隊道路必須接在遊樂設施入口外側（隊首格），最後再建造
  for (const f of [...FACILITIES.filter((d) => !d.queue), ...FACILITIES.filter((d) => d.queue)]) {
    if (f.queue) {
      const rideId = rides.find((id) => {
        const t = b.queueHead(id)!;
        return b.check(f, t.x, t.z, 0, { link: id }).ok;
      });
      assert.ok(rideId !== undefined, '有入口外側空著的遊樂設施');
      const h = b.queueHead(rideId)!;
      const q = b.place(f, h.x, h.z, 0);
      assert.ok(q.ok, `${f.id}: ${!q.ok && q.reason}`);
      money -= f.cost;
      assert.equal(state.money, money, f.id);
      continue;
    }
    if (x + f.size.w > 30) {
      x = 0;
      z += rowD;
      rowD = 0;
    }
    const r = b.place(f, x, z, 0);
    if (r.ok && f.category === 'ride') rides.push(r.placement.id);
    assert.ok(r.ok, `${f.id}: ${!r.ok && r.reason}`);
    money -= f.cost;
    assert.equal(state.money, money, f.id);
    x += f.size.w;
    rowD = Math.max(rowD, f.size.d);
  }
});

test('重疊、越界、入口與入口通道不可建造，且不扣款', () => {
  const { b, state, park } = setup();
  const carousel = getFacility('carousel');
  assert.ok(b.place(carousel, 4, 4, 0).ok);
  const after = state.money;
  const overlap = b.check(carousel, 6, 6, 0);
  assert.equal(overlap.ok, false);
  assert.match(overlap.reason!, /重疊/);
  assert.equal(b.place(carousel, 6, 6, 0).ok, false);
  // M08-C：原有土地外但在最大地圖內＝尚未擁有；最大地圖外＝超出範圍（M11 起最大地圖 96×96：x −32..63、z −64..31）
  assert.match(b.check(carousel, 30, 5, 0).reason!, /尚未擁有/);
  assert.match(b.check(carousel, -1, 5, 0).reason!, /尚未擁有/);
  assert.match(b.check(carousel, 46, 5, 0).reason!, /尚未擁有/);
  assert.match(b.check(carousel, -17, 5, 0).reason!, /尚未擁有/);
  assert.match(b.check(carousel, 5, -33, 0).reason!, /尚未擁有/);
  assert.match(b.check(carousel, 62, 5, 0).reason!, /超出/);
  assert.match(b.check(carousel, -33, 5, 0).reason!, /超出/);
  assert.match(b.check(carousel, 5, -65, 0).reason!, /超出/);
  assert.match(b.check(getFacility('stone-path'), 5, 32, 0).reason!, /超出/);
  const e = park.entrance;
  assert.match(b.check(getFacility('park-tree'), e.x0, e.z0, 0).reason!, /入口/);
  // 入口內側通道只能鋪道路
  assert.match(b.check(getFacility('park-tree'), e.x0, e.z0 - 1, 0).reason!, /入口通道/);
  assert.ok(b.check(path, e.x0, e.z0 - 1, 0).ok);
  assert.equal(state.money, after, '失敗不扣款');
});

test('資金不足不可建造，且資金不變', () => {
  const park = createInitialPark();
  const state = new GameState();
  state.spend(STARTING_MONEY - 11_999);
  const b = new ParkBuildings(park.map, park.entrance, state);
  const wheel = getFacility('ferris-wheel');
  const c = b.check(wheel, 2, 2, 0);
  assert.equal(c.ok, false);
  assert.match(c.reason!, /資金不足/);
  assert.equal(b.place(wheel, 2, 2, 0).ok, false);
  assert.equal(state.money, 11_999);
  assert.ok(b.place(getFacility('pirate-ship'), 2, 2, 0).ok);
  assert.equal(state.money, 2_999);
});

test('多格占地旋轉後占用正確地格', () => {
  const { b } = setup();
  const ship = getFacility('pirate-ship');
  assert.ok(b.place(ship, 10, 10, 1).ok); // 3×5
  assert.ok(b.occupantAt(12, 14));
  assert.equal(b.occupantAt(13, 10), undefined);
  assert.equal(b.occupantAt(10, 15), undefined);
});

// —— 移動 ——
test('移動不收費；失敗保留原位置', () => {
  const { b, state } = setup();
  const shop = getFacility('drink-shop');
  const tree = getFacility('park-tree');
  const p = (b.place(shop, 3, 3, 0) as { placement: { id: number } }).placement;
  b.place(tree, 10, 10, 0);
  const money = state.money;
  const fail = b.move(p.id, 9, 9, 0); // 與樹重疊
  assert.equal(fail.ok, false);
  const kept = b.get(p.id)!;
  assert.deepEqual([kept.x, kept.z, kept.rot], [3, 3, 0]);
  assert.ok(b.occupantAt(3, 3));
  assert.ok(b.move(p.id, 4, 3, 2).ok, '可移動到與自身原占地重疊的位置');
  assert.ok(b.move(p.id, 20, 20, 1).ok);
  assert.equal(b.occupantAt(3, 3), undefined, '原占地已釋放');
  assert.equal(b.occupantAt(20, 20)?.id, p.id);
  assert.equal(state.money, money, '移動不收費');
});

// —— 拆除 ——
test('拆除退款 50%、不重複退款、土地可重用', () => {
  const { b, state } = setup();
  const carousel = getFacility('carousel');
  const r = b.place(carousel, 5, 5, 0);
  assert.ok(r.ok);
  const id = r.ok ? r.placement.id : 0;
  assert.equal(state.money, STARTING_MONEY - 6000);
  const d1 = b.remove(id);
  assert.deepEqual(d1, { ok: true, refund: 3000 });
  assert.equal(state.money, STARTING_MONEY - 3000);
  const d2 = b.remove(id);
  assert.deepEqual(d2, { ok: false, refund: 0 });
  assert.equal(state.money, STARTING_MONEY - 3000, '不重複退款');
  assert.equal(b.occupantAt(6, 6), undefined);
  assert.ok(b.place(carousel, 5, 5, 0).ok, '土地可重新使用');
  // 道路退款 $25
  const pr = b.place(path, 0, 0, 0);
  assert.ok(pr.ok);
  assert.equal(b.remove(pr.ok ? pr.placement.id : 0).refund, 25);
});

// —— 道路 ——
test('連續道路：L 形路線、已有道路不重複收費、遇阻擋略過', () => {
  assert.deepEqual(pathLine({ x: 1, z: 1 }, { x: 4, z: 2 }), [
    { x: 1, z: 1 }, { x: 2, z: 1 }, { x: 3, z: 1 }, { x: 4, z: 1 }, { x: 4, z: 2 },
  ]);
  assert.deepEqual(pathLine({ x: 3, z: 3 }, { x: 3, z: 3 }), [{ x: 3, z: 3 }]);
  const { b, state } = setup();
  b.place(getFacility('park-tree'), 5, 2, 0);
  const m0 = state.money;
  const r = b.buildPath(path, { x: 2, z: 2 }, { x: 8, z: 2 });
  assert.equal(r.built, 6); // 7 格中 1 格被樹擋住
  assert.equal(state.money, m0 - 300);
  const again = b.buildPath(path, { x: 2, z: 2 }, { x: 9, z: 2 });
  assert.equal(again.built, 1, '只收新增格');
  assert.equal(state.money, m0 - 350);
});

test('道路資金不足時整段不建造', () => {
  const park = createInitialPark();
  const state = new GameState();
  state.spend(STARTING_MONEY - 120);
  const b = new ParkBuildings(park.map, park.entrance, state);
  const r = b.buildPath(path, { x: 0, z: 0 }, { x: 5, z: 0 });
  assert.equal(r.ok, false);
  assert.match(r.reason!, /資金不足/);
  assert.equal(state.money, 120);
  assert.equal(b.count, 0);
});

test('自入口的道路連通判斷（四方向、不含對角）', () => {
  const { b, net, park } = setup();
  const e = park.entrance;
  const x = e.x0;
  // 入口北側往北鋪 5 格
  b.buildPath(path, { x, z: e.z0 - 1 }, { x, z: e.z0 - 5 });
  for (let z = e.z0 - 5; z < e.z0; z++) assert.ok(net.isConnected(x, z), `(${x},${z}) 連通`);
  // 對角相接的道路不連通
  b.place(path, x + 1, e.z0 - 6, 0);
  assert.equal(net.isConnected(x + 1, e.z0 - 6), false, '對角不連通');
  assert.equal(net.disconnectedRoadCount, 1);
  // 補上一格即連通
  b.place(path, x, e.z0 - 6, 0);
  assert.ok(net.isConnected(x + 1, e.z0 - 6));
  assert.equal(net.disconnectedRoadCount, 0);
  assert.deepEqual(net.neighbors(x, e.z0 - 6).length, 2);
});

test('設施出入口連通判斷；道路拆除／設施移動後更新', () => {
  const { b, net, park } = setup();
  const e = park.entrance;
  const x = e.x0;
  b.buildPath(path, { x, z: e.z0 - 1 }, { x, z: e.z0 - 4 }); // z 29..26
  const shop = getFacility('burger-shop');
  // 店面入口格 (0,1) 朝南：放在 (x, 23) → 入口格 (x,24)，連接格 (x,25)
  const r = b.place(shop, x, e.z0 - 7, 0);
  assert.ok(r.ok);
  const p = r.ok ? r.placement : null!;
  assert.equal(net.isFacilityConnected(p), false, '尚未連接道路仍可建造');
  assert.equal(net.disconnectedFacilities.length, 1);
  const link = b.place(path, x, e.z0 - 5, 0); // (x,25)
  assert.ok(link.ok);
  assert.ok(net.isFacilityConnected(p), '連接後連通');
  assert.equal(net.disconnectedFacilities.length, 0);
  // 拆除中間道路 → 失去連通
  b.remove(b.occupantAt(x, e.z0 - 2)!.id);
  assert.equal(net.isFacilityConnected(p), false, '道路中斷後不連通');
  assert.equal(net.disconnectedRoadCount, 3);
  b.place(path, x, e.z0 - 2, 0);
  assert.ok(net.isFacilityConnected(p));
  // 旋轉 180 度使入口朝北 → 不連通
  assert.ok(b.move(p.id, x, e.z0 - 7, 2).ok);
  assert.equal(net.isFacilityConnected(p), false);
  // 樹木（無出入口）不需要連通
  b.place(getFacility('park-tree'), 0, 0, 0);
  assert.equal(net.disconnectedFacilities.length, 1);
});

test('設施直接緊鄰入口鋪面也視為連通', () => {
  const { b, net, park } = setup();
  const e = park.entrance;
  // 長椅入口 (0,0) 朝南；放在入口西側 (x0-2, z0-1)?：連接格需為入口鋪面 → 長椅朝東旋轉 1
  const bench = getFacility('bench');
  // 旋轉 1：占地 1×2，入口朝西。放在入口東側 (x1+1, z0)：入口格 (x1+1, z0) → 連接格 (x1, z0) 是入口
  const r = b.place(bench, e.x1 + 1, e.z0, 1);
  assert.ok(r.ok, !r.ok ? r.reason : '');
  assert.ok(r.ok && net.isFacilityConnected(r.placement));
});

// —— 互動狀態機（觸控／滑鼠流程） ——
test('觸控：點擊只移動預覽，按確認才建造並扣款；取消不扣款', () => {
  const { state, b } = setup();
  const ctl = new BuildController(b);
  ctl.selectFacility('carousel');
  assert.equal(ctl.tap({ x: 10, z: 10 }, 'touch'), true);
  assert.equal(b.count, 0);
  assert.equal(state.money, STARTING_MONEY);
  const pv = ctl.preview();
  assert.ok(pv && pv.kind === 'facility' && pv.check.ok);
  assert.equal(ctl.confirm(), true);
  assert.equal(b.count, 1);
  assert.equal(state.money, STARTING_MONEY - 6000);
  assert.equal(ctl.state.kind, 'place', '建造後維持同一設施');
  ctl.tap({ x: 20, z: 10 }, 'touch');
  ctl.cancel();
  assert.equal(ctl.state.kind, 'none');
  assert.equal(b.count, 1);
  assert.equal(state.money, STARTING_MONEY - 6000);
});

test('未選擇建造項目時點擊地面不會建造', () => {
  const { b } = setup();
  const ctl = new BuildController(b);
  assert.equal(ctl.tap({ x: 10, z: 10 }, 'mouse'), false);
  assert.equal(ctl.tap({ x: 10, z: 10 }, 'touch'), false);
  assert.equal(b.count, 0);
});

test('觸控鋪路：起點、終點後確認；游標移出地圖不清除起點', () => {
  const { state, b } = setup();
  const ctl = new BuildController(b);
  ctl.selectFacility('stone-path');
  ctl.tap({ x: 15, z: 29 }, 'touch');
  ctl.hover(null);
  ctl.tap({ x: 15, z: 24 }, 'touch');
  const pv = ctl.preview();
  assert.ok(pv && pv.kind === 'path');
  assert.equal(pv.plan.newCount, 6);
  assert.equal(ctl.confirm(), true);
  assert.equal(state.money, STARTING_MONEY - 300);
});

test('移動：取消保留原位置，拆除需確認', () => {
  const { state, b } = setup();
  const ctl = new BuildController(b);
  const p = b.place(getFacility('restroom'), 10, 10, 0);
  assert.ok(p.ok);
  const id = b.occupantAt(10, 10)!.id;
  ctl.inspect(id);
  ctl.startMove();
  ctl.tap({ x: 20, z: 20 }, 'touch');
  ctl.cancel();
  assert.equal(ctl.state.kind, 'inspect');
  assert.deepEqual([b.get(id)!.x, b.get(id)!.z], [10, 10]);
  const before = state.money;
  ctl.requestDemolish();
  assert.equal(b.count, 1, '尚未確認不拆除');
  ctl.confirmDemolish();
  assert.equal(b.count, 0);
  assert.equal(state.money, before + 500);
});
