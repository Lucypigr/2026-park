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
      const bought = order64.map((id) => X.land.buy(id).ok);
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
        // 96×96：依相鄰順序買下外圍 20 塊（編號 16–35；先東側、再北側、最後西側），在東、北、西新區域加建第二組設施
        const outer = [26, 27, 25, 24, 23, 22, 32, 33, 34, 35, 28, 29, 30, 31, 16, 17, 18, 19, 20, 21];
        for (const id of outer) bought.push(X.land.buy(id).ok);
        const seg = (a, b) => roads.push(g.buildings.buildPath(path, a, b).ok);
        // 東側（x 48–63）：主路延伸、南北向幹道、支路
        seg({ x: 32, z: 12 }, { x: 62, z: 12 });
        seg({ x: 48, z: -2 }, { x: 48, z: 11 });
        seg({ x: 48, z: 13 }, { x: 48, z: 30 });
        seg({ x: 49, z: -2 }, { x: 62, z: -2 });
        seg({ x: 49, z: 22 }, { x: 62, z: 22 });
        seg({ x: 49, z: 26 }, { x: 62, z: 26 });
        coasters.push(put('family-coaster', 52, 6), put('steel-coaster', 50, -12));
        put('carousel', 50, 18, 0);
        put('pirate-ship', 56, 19, 0);
        put('coffee-cups', 50, 27, 2);
        put('bumper-cars', 55, 27, 2);
        put('burger-shop', 46, 14, 1);
        put('drink-shop', 46, 17, 1);
        put('restroom', 46, 23, 1);
        put('trash-bin', 47, 20, 0);
        put('trash-bin', 47, 28, 0);
        // 北側（z -64..-33）：幹道向北延伸，旁邊放第二座木製雲霄飛車與觀景塔
        seg({ x: 48, z: -60 }, { x: 48, z: -3 });
        seg({ x: 20, z: -36 }, { x: 47, z: -36 });
        coasters.push(put('wooden-coaster', 22, -44));
        put('ferris-wheel', 36, -39, 0);
        put('observation-tower', 42, -39, 0);
        put('swing-chairs', 49, -40, 3);
        // 西側（x -32..-17）：主路向西延伸、高速彈射雲霄飛車與擺錘
        seg({ x: -32, z: 12 }, { x: -1, z: 12 });
        coasters.push(put('launch-coaster', -31, 2));
        put('drop-tower', -12, 13, 2);
        put('octopus', -24, 13, 2);
        for (let i = 0; i < 8; i++) put('park-tree', 40 + i, 9, 0);
      }
      X.staff.hire(undefined, 'janitor');
      X.staff.hire(undefined, 'janitor');
      X.staff.hire(undefined, 'mechanic');
      X.staff.hire(undefined, 'mechanic');
      X.guests.simulate(0.1);
      const tests = coasters.map((id) => { if (id === null) return null; const r = X.rides.test(id); return r.ok ? true : `${id}: ${r.reason} ${(r.issues ?? []).join(',')}`; });
      X.guests.simulate(60);
      const tested = coasters.map((id) => (id === null ? false : X.rides.coaster(id).tested));
      return { bought, roads, fails, tests, tested, rides: X.rides.list().length };
    },
    { big },
  );
}
