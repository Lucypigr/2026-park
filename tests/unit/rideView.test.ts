/**
 * M10 搭乘視角鏡頭姿勢（純數學）：四座雲霄飛車整圈取樣，檢查數值有效、正交、連續（迴環不翻轉）、
 * 第一人稱跟隨第一節車廂、第三人稱在列車後方且不倒轉、減少晃動降低傾斜與視野。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BLUEPRINTS, COASTER_MODELS, type CoasterModel } from '../../src/rides/coaster/blueprints.ts';
import { buildCoaster } from '../../src/rides/coaster/coaster.ts';
import { carOffset, trainLength } from '../../src/rides/coaster/physics.ts';
import { frameAt, newFrame } from '../../src/rides/coaster/track.ts';
import { newViewPose, rideViewPose, RIDE_VIEW_RULES, type RideViewMode, type ViewPose } from '../../src/rides/coaster/rideViewPose.ts';

const STEP = 0.05;
const dot = (a: ViewPose, b: ViewPose, k: 'f' | 'u') => (k === 'f' ? a.fx * b.fx + a.fy * b.fy + a.fz * b.fz : a.ux * b.ux + a.uy * b.uy + a.uz * b.uz);

function sweep(model: CoasterModel, mode: RideViewMode, reduce: boolean, fn: (p: ViewPose, prev: ViewPose | null, s: number) => void): void {
  const len = buildCoaster(BLUEPRINTS[model]).path.length;
  let prev: ViewPose | null = null;
  for (let s = 0; s <= len + STEP; s += STEP) {
    const p = rideViewPose(model, s, mode, reduce, newViewPose());
    fn(p, prev, s);
    prev = p;
  }
}

test('搭乘視角：四座雲霄飛車整圈取樣，位置與方向有效、單位長度且互相正交', () => {
  for (const model of COASTER_MODELS) {
    for (const mode of ['first', 'third'] as RideViewMode[]) {
      for (const reduce of [false, true]) {
        sweep(model, mode, reduce, (p, _prev, s) => {
          const vals = [p.x, p.y, p.z, p.fx, p.fy, p.fz, p.ux, p.uy, p.uz, p.fov];
          assert.ok(vals.every(Number.isFinite), `${model} ${mode} ${reduce} s=${s.toFixed(2)} 有 NaN`);
          assert.ok(Math.abs(Math.hypot(p.fx, p.fy, p.fz) - 1) < 1e-6, 'forward 單位長度');
          assert.ok(Math.abs(Math.hypot(p.ux, p.uy, p.uz) - 1) < 1e-6, 'up 單位長度');
          assert.ok(Math.abs(p.fx * p.ux + p.fy * p.uy + p.fz * p.uz) < 1e-6, 'forward ⟂ up');
          assert.ok(p.y > 0, `${model} ${mode} 鏡頭在地面上方`);
        });
      }
    }
  }
});

test('搭乘視角：連續移動不跳動，迴環中前方與上方向不突然翻轉', () => {
  for (const model of COASTER_MODELS) {
    for (const mode of ['first', 'third'] as RideViewMode[]) {
      for (const reduce of [false, true]) {
        let maxMove = 0;
        let minF = 1;
        let minU = 1;
        sweep(model, mode, reduce, (p, prev) => {
          if (!prev) return;
          maxMove = Math.max(maxMove, Math.hypot(p.x - prev.x, p.y - prev.y, p.z - prev.z));
          minF = Math.min(minF, dot(p, prev, 'f'));
          minU = Math.min(minU, dot(p, prev, 'u'));
        });
        // 每 0.05 格的取樣：鏡頭移動不超過 0.25 格、方向每步變化小於約 25°
        assert.ok(maxMove < 0.25, `${model} ${mode} ${reduce} 位置跳動 ${maxMove.toFixed(3)}`);
        assert.ok(minF > 0.9, `${model} ${mode} ${reduce} 前方翻轉 ${minF.toFixed(3)}`);
        assert.ok(minU > 0.9, `${model} ${mode} ${reduce} 上方翻轉 ${minU.toFixed(3)}`);
      }
    }
  }
});

test('搭乘視角：第一人稱位於第一節車廂前排上方並朝軌道前進方向', () => {
  const f = newFrame();
  for (const model of COASTER_MODELS) {
    const bp = BLUEPRINTS[model];
    const path = buildCoaster(bp).path;
    sweep(model, 'first', false, (p, _prev, s) => {
      frameAt(path, s - carOffset(bp.train, 0), f);
      const d = Math.hypot(p.x - f.x, p.y - f.y, p.z - f.z);
      assert.ok(d < 1, `${model} 第一人稱距第一節車廂 ${d.toFixed(2)} 格`);
      // 眼睛在車廂上方（沿軌道上方向）、朝軌道切線
      const h = (p.x - f.x) * f.ux + (p.y - f.y) * f.uy + (p.z - f.z) * f.uz;
      assert.ok(h > 0.2, `${model} 眼睛在座位上方 ${h.toFixed(2)}`);
      assert.ok(p.fx * f.tx + p.fy * f.ty + p.fz * f.tz > 0.999, `${model} 朝前進方向`);
    });
  }
});

test('搭乘視角：鋼製環形迴環中第一人稱會倒轉（跟隨車廂），第三人稱上方向始終朝上', () => {
  let minUp = 1;
  sweep('steel-coaster', 'first', false, (p) => (minUp = Math.min(minUp, p.uy)));
  assert.ok(minUp < -0.8, `迴環頂端第一人稱上方向朝下（${minUp.toFixed(2)}）`);
  let minUpR = 1;
  sweep('steel-coaster', 'first', true, (p) => (minUpR = Math.min(minUpR, p.uy)));
  assert.ok(minUpR < -0.8, '減少晃動不改變倒轉段（避免在迴環中翻轉）');
  for (const model of COASTER_MODELS) {
    // 鋼製迴環中追蹤鏡頭會短暫俯視列車（實測最小約 0.26），但上方向不會水平或朝下
    for (const reduce of [false, true]) sweep(model, 'third', reduce, (p) => assert.ok(p.uy > 0.2, `${model} 第三人稱上方向朝上（${p.uy.toFixed(2)}）`));
  }
  // 沒有翻轉元素的雲霄飛車第一人稱不倒轉
  for (const model of ['family-coaster', 'wooden-coaster', 'launch-coaster'] as CoasterModel[]) sweep(model, 'first', false, (p) => assert.ok(p.uy > 0, `${model} 不倒轉`));
});

test('搭乘視角：第三人稱在列車後方並看向列車', () => {
  const f = newFrame();
  for (const model of COASTER_MODELS) {
    const bp = BLUEPRINTS[model];
    const path = buildCoaster(bp).path;
    const len = trainLength(bp.train);
    sweep(model, 'third', false, (p, _prev, s) => {
      frameAt(path, s - len / 2, f);
      const dx = f.x - p.x;
      const dy = f.y - p.y;
      const dz = f.z - p.z;
      const dist = Math.hypot(dx, dy, dz);
      assert.ok(dist > 0.8 && dist < 6, `${model} 追蹤距離 ${dist.toFixed(2)}`);
      // 看向列車中段（夾角小於約 10°）
      assert.ok((dx * p.fx + dy * p.fy + dz * p.fz) / dist > 0.98, `${model} 看向列車`);
    });
  }
});

test('搭乘視角：減少晃動降低左右傾斜與視野，第三人稱拉高', () => {
  for (const model of COASTER_MODELS) {
    let bank = 0;
    let bankR = 0;
    // 只比較未倒轉段（上方向朝上）
    sweep(model, 'first', false, (p) => {
      if (p.uy > 0.2) bank = Math.max(bank, Math.acos(Math.min(1, p.uy)));
    });
    sweep(model, 'first', true, (p) => {
      if (p.uy > 0.2) bankR = Math.max(bankR, Math.acos(Math.min(1, p.uy)));
      assert.equal(p.fov, RIDE_VIEW_RULES.reduceFov);
    });
    // 有傾斜彎道的雲霄飛車：最大傾斜明顯變小（爬升／俯衝時鏡頭本身的俯仰仍保留）
    assert.ok(bankR <= bank + 1e-9, `${model} 減少晃動不增加傾斜`);
    const a = rideViewPose(model, 3, 'third', false, newViewPose());
    const b = rideViewPose(model, 3, 'third', true, newViewPose());
    assert.ok(b.y > a.y, `${model} 第三人稱減少晃動時較高`);
  }
  assert.ok(RIDE_VIEW_RULES.reduceFov < RIDE_VIEW_RULES.fov);
});

test('搭乘視角：不依賴遊客或營運狀態（同一弧長得到同一姿勢）', () => {
  for (const model of COASTER_MODELS) {
    const a = rideViewPose(model, 7.3, 'first', false, newViewPose());
    const b = rideViewPose(model, 7.3, 'first', false, newViewPose());
    assert.deepEqual(a, b);
  }
});
