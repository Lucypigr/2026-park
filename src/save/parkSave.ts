import { getFacility } from '../build/catalog';
import type { ParkBuildings } from '../build/ParkBuildings';
import type { RoadNetwork } from '../build/RoadNetwork';
import type { Finance } from '../economy/Finance';
import type { ParkOps } from '../economy/ParkOps';
import type { GuestManager } from '../guests/GuestManager';
import type { GameState } from '../state/GameState';
import type { LandOwnership } from '../map/land';
import { legacyLand, type ParkSave } from './saveFormat';

/** 存檔讀寫的遊戲核心（皆不依賴 Three.js） */
export interface SaveTarget {
  readonly state: GameState;
  readonly finance: Finance;
  readonly buildings: ParkBuildings;
  readonly network: RoadNetwork;
  readonly guests: GuestManager;
  readonly ops: ParkOps;
  /** M08-C：土地擁有狀態（未提供時視為原有 32×32 土地） */
  readonly land?: LandOwnership;
}

/** 擷取目前遊戲資料（只在安全時點：準備中或結算、園內沒有遊客） */
export function capturePark(t: SaveTarget): ParkSave {
  if (!t.ops.safeToSave) throw new Error('只能在準備中或結算時存檔');
  const placements = [...t.buildings.all]
    .map((p) => ({ id: p.id, type: p.def.id, x: p.x, z: p.z, rot: p.rot, paid: p.paid }))
    .sort((a, b) => a.id - b.id);
  const rides = [...t.guests.rides.all]
    .map((r) => ({
      id: r.id,
      open: r.open,
      price: r.price,
      served: r.served,
      revenue: r.revenue,
      runs: r.runs,
      cost: r.cost,
      durability: r.durability,
      broken: r.broken,
      maintRequested: r.maintRequested,
      breakdowns: r.breakdowns,
      maints: r.maints,
      repairs: r.repairs,
      upkeep: r.upkeep,
      // M08-B：升級與外觀
      upgrades: { ...r.upgrades },
      skin: r.skin,
      skins: [...r.skins],
      upgradeSpent: r.upgradeSpent,
      skinSpent: r.skinSpent,
      // M10：雲霄飛車只保存藍圖與測試狀態（軌道、列車、數據由藍圖重新計算）
      coaster: r.coaster ? { blueprint: r.coaster.bp.id, tested: r.coaster.tested } : null,
      // M11：排隊道（地格）與發車設定（登乘中變更的設定以將套用的值保存）
      queueLine: r.queueLine.map((c) => ({ x: c.x, z: c.z })),
      dispatch: { ...(r.pendingDispatch ?? r.dispatch) },
    }))
    .sort((a, b) => a.id - b.id);
  const services = [...t.guests.services.all].map((s) => ({ id: s.id, open: s.open, price: s.price, uses: s.uses, revenue: s.revenue, cost: s.cost, clean: s.clean })).sort((a, b) => a.id - b.id);
  const cleaning = t.guests.cleaning;
  const bins = [...cleaning.allBins].map((b) => ({ id: b.id, fill: b.fill })).sort((a, b) => a.id - b.id);
  const litter = { nextId: cleaning.nextLitterId, items: [...cleaning.litter].map((l) => ({ id: l.id, x: l.x, z: l.z })).sort((a, b) => a.id - b.id) };
  const staff = t.guests.staff.snapshot();
  return {
    land: t.land ? { ...legacyLand(t.land.rules), ...t.land.snapshot() } : legacyLand(),
    startingMoney: t.finance.startingMoney,
    money: t.state.money,
    nextFacilityId: t.buildings.nextPlacementId,
    placements,
    rides,
    services,
    bins,
    litter,
    staff: { nextId: staff.nextId, members: staff.members.map((m) => ({ ...m })) },
    finance: t.finance.snapshot(),
    ops: t.ops.snapshot(),
    guests: t.guests.snapshot(),
  };
}

/**
 * 以已驗證的存檔資料取代目前遊戲狀態（不扣款、不退款、不產生交易，不重複結算）。
 * 道路連通、占用格與設施紀錄由建築資料重建；所有遊客、隊伍與運轉狀態清除。
 * 呼叫前必須先以 validateSave／parseSave 驗證。
 */
export function applyPark(t: SaveTarget, park: ParkSave): void {
  t.guests.reset(park.guests);
  // M08-C：先還原土地擁有狀態，建築才能放回新土地
  if (t.land) {
    const l = t.land.restore(park.land.owned, park.land.purchases);
    if (!l.ok) throw new Error(l.reason);
  }
  const r = t.buildings.restore(
    park.placements.map((p) => ({ id: p.id, def: getFacility(p.type), x: p.x, z: p.z, rot: p.rot, paid: p.paid })),
    park.nextFacilityId,
  );
  if (!r.ok) throw new Error(r.reason);
  t.network.recompute();
  t.guests.worldChanged();
  for (const s of park.rides) {
    const ride = t.guests.rides.get(s.id);
    if (!ride) continue;
    ride.open = s.open;
    ride.price = s.price;
    ride.served = s.served;
    ride.revenue = s.revenue;
    ride.runs = s.runs;
    ride.cost = s.cost;
    // M07-B：耐久度、故障與保養安排（技師工作只在營業中存在，不還原）
    t.guests.rides.restoreCondition(s.id, s);
    // M08-B：升級（重算實際營運數值）、外觀與投資統計
    t.guests.rides.restoreUpgrades(s.id, s);
    // M10：雲霄飛車測試狀態（通過者由藍圖重新計算評分與統計）
    if (s.coaster) t.guests.rides.restoreCoaster(s.id, { tested: s.coaster.tested });
    // M11：發車設定與排隊道（排隊道是否可用由道路與設施位置重新判斷）
    t.guests.rides.setDispatch(s.id, s.dispatch);
    t.guests.rides.setQueueLine(s.id, s.queueLine);
  }
  t.guests.rides.refreshConnectivity();
  for (const s of park.services) {
    const sv = t.guests.services.get(s.id);
    if (!sv) continue;
    sv.open = s.open;
    sv.price = s.price;
    sv.uses = s.uses;
    sv.revenue = s.revenue;
    sv.cost = s.cost;
    sv.clean = s.clean;
    sv.cleanHold = false;
  }
  // 開放狀態改變後重新判斷可接受遊客
  t.guests.worldChanged();
  // M07：道路垃圾、垃圾桶填充量與員工名單（員工不在場景中，營業時從休息室出發）
  t.guests.cleaning.restoreLitter(park.litter.items, park.litter.nextId);
  for (const b of park.bins) t.guests.cleaning.setFill(b.id, b.fill);
  t.guests.staff.restore(park.staff.members, park.staff.nextId);
  t.finance.restore(park.finance);
  t.finance.startingMoney = park.startingMoney;
  t.state.restore(park.money, park.ops.day);
  t.ops.restore(park.ops);
}
