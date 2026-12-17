/**
 * M10／M11 共用的三座固定種子測試園區（P1／P2／P3）：世界建立與建造配置。
 * run-m10-parks.ts（M10 整合驗收）與 run-m11-balance.ts（M11 容量比較）共用，配置不得因比較而調整。
 */
import { createInitialPark } from '../src/map/parkLayout.ts';
import { GameState } from '../src/state/GameState.ts';
import { getFacility } from '../src/build/catalog.ts';
import type { Rotation } from '../src/build/footprint.ts';
import { ParkBuildings, type Placement } from '../src/build/ParkBuildings.ts';
import { RoadNetwork } from '../src/build/RoadNetwork.ts';
import { GuestManager } from '../src/guests/GuestManager.ts';
import { DEFAULT_GUEST_CONFIG } from '../src/guests/guestConfig.ts';
import { GROUP_RULES } from '../src/guests/groups.ts';
import { Finance } from '../src/economy/Finance.ts';
import { GameClock, ParkOps } from '../src/economy/ParkOps.ts';

export type ParkId = 'P1' | 'P2' | 'P3';
export const PARKS: { id: ParkId; label: string; seed: number; level: 1 | 2 | 4; extra: number }[] = [
  { id: 'P1', label: '入門園（Lv.1、$50,000）', seed: 101, level: 1, extra: 0 },
  { id: 'P2', label: '中型園（Lv.2、+$100,000）', seed: 202, level: 2, extra: 100_000 },
  { id: 'P3', label: '大型園（Lv.4、+$250,000、15 種設施）', seed: 303, level: 4, extra: 250_000 },
];

export function world(seed: number, extra: number) {
  const layout = createInitialPark();
  const state = new GameState();
  if (extra) state.credit(extra);
  const clock = new GameClock();
  const finance = new Finance(state, clock);
  const buildings = new ParkBuildings(layout.map, layout.entrance, finance);
  const network = new RoadNetwork(layout.map, layout.entrance, buildings);
  const guests = new GuestManager(buildings, network, layout.entrance, DEFAULT_GUEST_CONFIG, seed);
  guests.setGroupRules(GROUP_RULES);
  buildings.subscribe(() => {
    network.recompute();
    guests.worldChanged();
  });
  const ops = new ParkOps(clock, state, finance, guests);
  ops.attachLand(layout.land);
  return { layout, state, clock, finance, buildings, network, guests, ops, env: { map: layout.map, entrance: layout.entrance }, land: layout.land };
}
export type World = ReturnType<typeof world>;

export function build(w: World, park: ParkId) {
  const path = getFacility('stone-path');
  const road = (a: { x: number; z: number }, b: { x: number; z: number }) => {
    const r = w.buildings.buildPath(path, a, b);
    if (!r.ok) throw new Error(`road ${JSON.stringify(a)}: ${r.reason}`);
  };
  const ids: Record<string, number> = {};
  const put = (id: string, x: number, z: number, rot: Rotation = 0, key = id): Placement => {
    const r = w.buildings.place(getFacility(id), x, z, rot);
    if (!r.ok) throw new Error(`${park} place ${id} at ${x},${z}: ${r.reason}`);
    ids[key] = r.placement.id;
    return r.placement;
  };
  // 共同：入口主路、東西主路
  road({ x: 15, z: 29 }, { x: 15, z: 12 });
  road({ x: 0, z: 12 }, { x: 27, z: 12 });
  // 家庭雲霄飛車（7×6，入口在南側 z=11）、咖啡杯、碰碰車
  put('family-coaster', 0, 6);
  put('coffee-cups', 16, 13, 0);
  road({ x: 16, z: 16 }, { x: 19, z: 16 });
  put('bumper-cars', 10, 13, 2);
  // 服務：漢堡店、飲料店、廁所、垃圾桶、員工休息室（主路西側 rot 3 入口朝東、東側 rot 1 入口朝西）
  put('burger-shop', 13, 19, 3);
  put('drink-shop', 16, 19, 1);
  put('restroom', 16, 22, 1);
  put('trash-bin', 14, 18, 0, 'bin1');
  put('trash-bin', 14, 24, 0, 'bin2');
  put('staff-room', 13, 22, 3);
  if (park !== 'P1') {
    put('bench', 16, 27, 1, 'bench1');
    put('swing-chairs', 20, 13, 0);
    road({ x: 19, z: 16 }, { x: 19, z: 17 });
    road({ x: 20, z: 17 }, { x: 27, z: 17 });
    put('observation-tower', 24, 14, 0);
    put('magic-carpet', 16, 4, 0);
    put('octopus', 20, 4, 0);
    road({ x: 16, z: 8 }, { x: 27, z: 8 });
    road({ x: 15, z: 8 }, { x: 15, z: 11 });
    put('wooden-coaster', 0, 18, 0); // 10×8：(0..9, 18..25)
    road({ x: 0, z: 26 }, { x: 14, z: 26 });
  }
  if (park === 'P3') {
    put('carousel', 24, 4, 0);
    put('drop-tower', 24, 18, 0);
    road({ x: 23, z: 18 }, { x: 23, z: 25 });
    road({ x: 24, z: 21 }, { x: 26, z: 21 });
    put('extreme-flipper', 19, 22, 0);
    road({ x: 16, z: 26 }, { x: 22, z: 26 });
    put('ferris-wheel', 18, 27, 2);
    put('pirate-ship', 24, 22, 0);
    road({ x: 24, z: 25 }, { x: 28, z: 25 });
    // 北側擴建兩個地塊（M08-C 正式購買流程），放鋼製環形與高速彈射雲霄飛車
    for (const id of [5, 6]) {
      const r = w.ops.buyLand(id);
      if (!r.ok) throw new Error(`buy land ${id}: ${r.reason}`);
    }
    put('steel-coaster', 0, -12, 0); // 12×10：(0..11, -12..-3)
    put('launch-coaster', 14, -12, 0); // 14×10：(14..27, -12..-3)
    road({ x: 0, z: -2 }, { x: 27, z: -2 });
    road({ x: 15, z: -1 }, { x: 15, z: 7 });
  }
  if (!w.guests.staff.hire('janitor').ok) throw new Error('hire janitor');
  if (!w.guests.staff.hire('mechanic').ok) throw new Error('hire mechanic');
  return ids;
}

