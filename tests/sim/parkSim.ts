/**
 * 固定種子的園區模擬場景（Node，不依賴 Three.js／瀏覽器）。
 * 供效能基準（tests/bench-sim.ts）與 M09-B 平衡比較（tests/compare-profiles.ts）共用，只使用公開的模擬介面。
 *
 * 道路：(15,29)→(15,18)、(8,18)→(24,18)、(15,22)→(22,22)（與 unit 測試園區相同）
 *  A 溫和設施：旋轉木馬 (16,14)、摩天輪 (8,15)
 *  B 混合：A＋海盜船 (20,15)
 *  C 混合＋長椅：B＋長椅 (9,19)、(17,23)、(19,23)、(12,23)
 *  D（補充）高刺激較多＋長椅：B＋第二座海盜船 (9,23) 朝北＋長椅 (9,19)、(17,23)、(19,23)
 * 三種配置都有漢堡店、飲料店、公共廁所、3 個垃圾桶、員工休息室、清潔人員與維修技師。
 */
import { createInitialPark } from '../../src/map/parkLayout.ts';
import { GameState } from '../../src/state/GameState.ts';
import { getFacility } from '../../src/build/catalog.ts';
import type { Rotation } from '../../src/build/footprint.ts';
import { ParkBuildings, type Placement } from '../../src/build/ParkBuildings.ts';
import { RoadNetwork } from '../../src/build/RoadNetwork.ts';
import { GuestManager } from '../../src/guests/GuestManager.ts';
import { DEFAULT_GUEST_CONFIG } from '../../src/guests/guestConfig.ts';
import { GROUP_RULES } from '../../src/guests/groups.ts';
import { Finance } from '../../src/economy/Finance.ts';
import { GameClock, ParkOps } from '../../src/economy/ParkOps.ts';

type XZ = { x: number; z: number };
export type Layout = 'A' | 'B' | 'C' | 'D';

export interface SimOptions {
  seed: number;
  layout: Layout;
  /** 歷史最高等級（聲望同時設定；影響吸引力倍率） */
  level?: 1 | 2 | 3;
  /** M09-C：啟用群組遊客（正式遊戲的設定）；false＝全部單人（M09-B 以前的行為） */
  groups?: boolean;
}

export function buildPark(o: SimOptions) {
  const layout = createInitialPark();
  const state = new GameState();
  const clock = new GameClock();
  const finance = new Finance(state, clock);
  const buildings = new ParkBuildings(layout.map, layout.entrance, finance);
  const network = new RoadNetwork(layout.map, layout.entrance, buildings);
  const guests = new GuestManager(buildings, network, layout.entrance, DEFAULT_GUEST_CONFIG, o.seed);
  if (o.groups) guests.setGroupRules(GROUP_RULES);
  buildings.subscribe(() => {
    network.recompute();
    guests.worldChanged();
  });
  const ops = new ParkOps(clock, state, finance, guests);
  ops.attachLand(layout.land);
  const path = getFacility('stone-path');
  const road = (a: XZ, b: XZ) => {
    if (!buildings.buildPath(path, a, b).ok) throw new Error(`road ${a.x},${a.z}`);
  };
  const put = (id: string, x: number, z: number, rot: Rotation = 0): Placement => {
    const r = buildings.place(getFacility(id), x, z, rot);
    if (!r.ok) throw new Error(`place ${id} at ${x},${z}: ${r.reason}`);
    return r.placement;
  };
  road({ x: 15, z: 29 }, { x: 15, z: 18 });
  road({ x: 8, z: 18 }, { x: 24, z: 18 });
  road({ x: 15, z: 22 }, { x: 22, z: 22 });
  road({ x: 11, z: 22 }, { x: 14, z: 22 });
  const ids: Record<string, number> = {};
  ids.carousel = put('carousel', 16, 14).id;
  ids.ferris = put('ferris-wheel', 8, 15).id;
  if (o.layout !== 'A') ids.pirate = put('pirate-ship', 20, 15).id;
  ids.room = put('staff-room', 22, 20, 0).id;
  ids.burger = put('burger-shop', 12, 19, 2).id;
  ids.drink = put('drink-shop', 17, 19, 2).id;
  ids.restroom = put('restroom', 20, 20, 0).id;
  put('trash-bin', 14, 19, 2);
  put('trash-bin', 22, 19, 2);
  put('trash-bin', 16, 21, 0);
  if (o.layout === 'C' || o.layout === 'D') {
    ids.bench1 = put('bench', 9, 19, 2).id;
    ids.bench2 = put('bench', 17, 23, 2).id;
    ids.bench3 = put('bench', 19, 23, 2).id;
    if (o.layout === 'C') ids.bench4 = put('bench', 12, 23, 2).id;
  }
  if (o.layout === 'D') ids.pirate2 = put('pirate-ship', 9, 23, 2).id;
  if (!guests.staff.hire('janitor').ok) throw new Error('hire janitor');
  if (!guests.staff.hire('mechanic').ok) throw new Error('hire mechanic');
  const level = o.level ?? 1;
  if (level > 1) ops.reputation.restore({ value: level === 3 ? 80 : 65, maxLevel: level, lastDay: 0, history: [] });
  return { layout, state, clock, finance, buildings, network, guests, ops, ids };
}
export type Park = ReturnType<typeof buildPark>;

/** 營運一整天（開園 → 結算），回傳模擬步數 */
export function runDay(p: Park): number {
  if (!p.ops.open()) throw new Error('open failed');
  const step = p.guests.config.fixedStep;
  let n = 0;
  while (p.ops.phase !== 'settlement' && n < 4000 / step) {
    p.ops.step(step);
    n++;
  }
  if (p.ops.phase !== 'settlement') throw new Error('day did not settle');
  return n;
}
