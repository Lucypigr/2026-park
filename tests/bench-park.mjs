/**
 * 效能基準共用的測試園區（bench-m10／bench-m11／profile-scene 使用同一配置，確保前後比較條件相同）。
 * 64×64：買滿 12 塊，建造 8 種機械式設施＋4 座雲霄飛車（先通過測試）、餐飲、廁所、垃圾桶、休息室與 4 名員工。
 * big＝true（M11，96×96）：另外買下外圍地塊並在新區域加建第二組設施與道路。
 */
export async function buildBenchPark(T, page, { big = false } = {}) {
  return T(
    page,
    ({ big }) => {
      const X = window.__TPT__;
      const g = X.game;
      X.land.setFunds(big ? 3000000 : 900000);
      X.ops.setReputation(96, 5);
      const order64 = [5, 12, 8, 4, 0, 1, 2, 6, 3, 7, 11, 15];
      const ids64 = X.land.legacyIds ? X.land.legacyIds(order64) : order64;
      const bought = ids64.map((id) => X.land.buy(id).ok);
      const path = X.catalog('stone-path');
      const roads = [
        [{ x: 15, z: 29 }, { x: 15, z: 12 }],
        [{ x: 0, z: 12 }, { x: 31, z: 12 }],
        [{ x: 0, z: 29 }, { x: 31, z: 29 }],
        [{ x: 16, z: 17 }, { x: 31, z: 17 }],
        [{ x: 16, z: 22 }, { x: 31, z: 22 }],
      ].map(([a, b]) => g.buildings.buildPath(path, a, b).ok);
      const fails = [];
      const put = (id, x, z, rot = 0) => {
        const r = g.buildings.place(X.catalog(id), x, z, rot);
        if (!r.ok) fails.push(`${id}@${x},${z}: ${r.reason}`);
        return r.ok ? r.placement.id : null;
      };
      const coasters = [put('family-coaster', 0, 6), put('wooden-coaster', 7, 4), put('steel-coaster', 17, 2), put('launch-coaster', 0, 19)];
      put('bumper-cars', 16, 13);
      put('swing-chairs', 20, 13);
      put('magic-carpet', 24, 13);
      put('extreme-flipper', 28, 13);
      put('octopus', 16, 18);
      put('coffee-cups', 20, 19);
      put('observation-tower', 24, 19);
      put('drop-tower', 28, 19);
      put('burger-shop', 17, 23, 2);
      put('drink-shop', 20, 23, 2);
      put('restroom', 23, 23, 2);
      put('burger-shop', 26, 23, 2);
      put('drink-shop', 29, 23, 2);
      put('bench', 16, 28, 0);
      put('bench', 18, 28, 0);
      put('trash-bin', 19, 23, 0);
      put('trash-bin', 25, 23, 0);
      put('trash-bin', 31, 23, 0);
      put('staff-room', 16, 25, 2);
      if (big) {
        // 96×96：買下其餘 20 塊外圍地塊，在東側新區域加建第二組設施
        const extra = X.land.summary().maxChunks ? X.land.allIds().filter((id) => !X.land.owned().includes(id)) : [];
        for (let pass = 0; pass < 4; pass++) for (const id of extra) if (!X.land.owned().includes(id)) bought.push(X.land.buy(id).ok);
        roads.push(
          g.buildings.buildPath(path, { x: 31, z: 12 }, { x: 70, z: 12 }).ok,
          g.buildings.buildPath(path, { x: 48, z: 12 }, { x: 48, z: 40 }).ok,
          g.buildings.buildPath(path, { x: 49, z: 26 }, { x: 70, z: 26 }).ok,
        );
        coasters.push(put('family-coaster', 52, 0), put('steel-coaster', 56, 14));
        put('carousel', 49, 21, 0);
        put('ferris-wheel', 54, 22, 0);
        put('pirate-ship', 60, 22, 0);
        put('coffee-cups', 49, 27, 2);
        put('bumper-cars', 54, 27, 2);
        put('swing-chairs', 59, 27, 2);
        put('burger-shop', 44, 13, 0);
        put('drink-shop', 44, 16, 0);
        put('restroom', 44, 19, 0);
        put('trash-bin', 47, 20, 0);
        put('trash-bin', 47, 30, 0);
        for (let i = 0; i < 8; i++) put('tree', 40 + i, 9, 0);
      }
      X.staff.hire(undefined, 'janitor');
      X.staff.hire(undefined, 'janitor');
      X.staff.hire(undefined, 'mechanic');
      X.staff.hire(undefined, 'mechanic');
      X.guests.simulate(0.1);
      const tests = coasters.map((id) => (id === null ? null : X.rides.test(id).ok));
      X.guests.simulate(60);
      const tested = coasters.map((id) => (id === null ? false : X.rides.coaster(id).tested));
      return { bought, roads, fails, tests, tested, rides: X.rides.list().length };
    },
    { big },
  );
}
