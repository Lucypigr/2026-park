import { getFacility } from './build/catalog';
import { rideExperience } from './rides/rideRatings';
import './ui/styles.css';
import { Game } from './core/Game';
import { FINANCE_KINDS } from './economy/Finance';
import { DURABILITY_RULES } from './rides/rideConfig';
import type { StaffKind } from './staff/staffConfig';
import { SAVE_KEYS } from './save/SaveStore';
import { WebGLUnavailableError } from './render/RenderSystem';
import { showFatalError } from './ui/Hud';
import type { RideSkin, UpgradeTrack } from './rides/rideUpgrades';
import { capturePark } from './save/parkSave';
import { SAVE_VERSION, validateSave, type ParkSave } from './save/saveFormat';
import { GROUP_RULES } from './guests/groups';

declare global {
  interface Window {
    /** 測試與除錯用介面（Playwright 驗收測試使用） */
    __TPT__?: Record<string, unknown>;
  }
}

function boot(): void {
  const container = document.getElementById('app');
  if (!container) throw new Error('#app not found');
  let game: Game;
  try {
    game = new Game(container);
  } catch (err) {
    console.error(err);
    if (err instanceof WebGLUnavailableError) {
      showFatalError(container, '無法啟動 3D 畫面', '您的瀏覽器或裝置不支援 WebGL 2，或已停用硬體加速，因此無法顯示遊戲場景。');
    } else {
      showFatalError(container, '遊戲初始化失敗', '載入場景時發生錯誤，請重新整理頁面再試一次。');
    }
    document.body.classList.add('booted');
    return;
  }
  game.start();
  game.saves.showMenu();
  document.body.classList.add('booted');

  window.__TPT__ = {
    game,
    ready: true,
    /** 地格中心 → 畫布像素座標 */
    tileToScreen(x: number, z: number) {
      const c = game.park.map.tileCenter(x, z);
      const s = game.rig.worldToScreen(c.x, 0, c.z);
      const r = game.render.canvas.getBoundingClientRect();
      return { x: s.x + r.left, y: s.y + r.top };
    },
    selected: () => game.selectedTile,
    hovered: () => game.hoveredTile,
    camera: () => ({ ...game.rig.state }),
    /** M10：建造資料（測試用） */
    catalog: (id: string) => getFacility(id),
    perf: () => ({ ...game.perfSnapshot }),
    quality: () => ({ quality: game.render.currentQuality, pixelRatio: game.render.pixelRatio, shadow: game.render.lighting.sun.shadow.mapSize.x }),
    inputMode: () => game.input.activeMode,
    /** 建造系統（測試用） */
    build: {
      state: () => {
        const t = game.build.state;
        return { kind: t.kind, ...('def' in t ? { def: t.def.id } : {}), ...('id' in t ? { id: t.id } : {}), ...('rideId' in t ? { rideId: t.rideId } : {}), ...('rot' in t ? { rot: t.rot } : {}) };
      },
      preview: () => {
        const pv = game.build.preview();
        if (!pv) return null;
        if (pv.kind === 'path') return { kind: 'path', newCount: pv.plan.newCount, cost: pv.plan.cost, cells: pv.plan.cells };
        if (pv.kind === 'queue') return { kind: 'queue', rideId: pv.rideId, ok: pv.plan.ok, cost: pv.plan.cost, cells: pv.plan.cells, reason: pv.plan.reason };
        return { kind: 'facility', def: pv.def.id, x: pv.x, z: pv.z, rot: pv.rot, ok: pv.check.ok, reason: pv.check.reason };
      },
      placements: () => [...game.buildings.all].map((p) => ({ id: p.id, def: p.def.id, x: p.x, z: p.z, rot: p.rot, paid: p.paid })),
      occupant: (x: number, z: number) => game.buildings.occupantAt(x, z)?.id ?? null,
      connected: (id: number) => {
        const p = game.buildings.get(id);
        return p ? game.network.isFacilityConnected(p) : null;
      },
      roadConnected: (x: number, z: number) => game.network.isConnected(x, z),
      disconnected: () => game.network.disconnectedFacilities.map((p) => p.id),
      objectCount: () => game.world.buildings.objectCount,
      notice: () => game.build.notice?.text ?? null,
    },
    /** 遊客系統（測試用） */
    guests: {
      /** 是否生成遊客（營業中） */
      spawning: () => game.guests.spawning,
      canSpawn: () => game.guests.canSpawn(),
      count: () => game.guests.count,
      drawn: () => game.world.guests.count,
      stats: () => ({ ...game.guests.stats, searches: game.guests.pathfinder.stats.searches, cacheHits: game.guests.pathfinder.stats.cacheHits, time: game.guests.time }),
      list: () =>
        [...game.guests.all].map((g) => ({
          id: g.id,
          state: g.state,
          x: g.x,
          z: g.z,
          targetId: g.targetId,
          targetTile: g.targetTile,
          visited: [...g.visited],
          goal: g.visitGoal,
          speed: g.speed,
          waitReason: g.waitReason,
          enteredAt: g.enteredAt,
          money: g.money,
          spent: g.spent,
          ridesTaken: g.ridesTaken,
          rideId: g.rideId,
          seat: g.seat,
          tolerance: g.tolerance,
          ticketPaid: g.ticketPaid,
          queuePrice: g.queuePrice,
          needs: { ...g.needs },
          satisfaction: g.satisfaction,
          svcId: g.svcId,
          svcPhase: g.svcPhase,
          svcPrice: g.svcPrice,
          inside: g.inside,
          servicesUsed: g.servicesUsed,
          thoughts: g.thoughts.map((t) => t.text),
          // M09-B
          profile: g.traits.profile,
          traits: { ...g.traits },
          nausea: g.nausea,
          peakNausea: g.peakNausea,
          choiceReason: g.choiceReason,
          earlyLeave: g.earlyLeave,
          // M09-C
          age: g.age,
          groupType: g.groupType,
          groupId: g.groupId,
          groupWaitTime: g.groupWaitTime,
          earlyReason: g.earlyReason,
          lane: g.lane,
        })),
      /** M09-C：目前園內的群組（2 人以上） */
      groups: () =>
        [...game.guests.groupList].map((grp) => ({
          id: grp.id,
          type: grp.type,
          members: [...grp.members],
          leader: grp.leader,
          state: grp.state,
          target: grp.target,
          activity: grp.activity,
          willing: [...grp.willing],
          departing: grp.departing,
          leaveReason: grp.leaveReason,
          decisions: grp.decisions,
        })),
      /**
       * M09-C：測試用的生成模式（只在園內沒有遊客時可切換）：'groups'＝正式遊戲的群組生成；
       * 'solo'＝M09-B 以前的全部單人生成（重現原有單人行為的固定情境）。
       */
      setGroupMode: (mode: 'groups' | 'solo') => {
        if (game.guests.count > 0) return false;
        game.guests.setGroupRules(mode === 'groups' ? GROUP_RULES : null);
        return true;
      },
      groupMode: () => (game.guests.groupRulesActive ? 'groups' : 'solo'),
      /** M09-B：設定遊客暈眩值（測試用；只改數值，行為依正常決策時機反應） */
      setNausea: (id: number, value: number) => {
        const g = game.guests.get(id);
        if (!g || !Number.isFinite(value)) return false;
        g.nausea = Math.min(100, Math.max(0, value));
        g.peakNausea = Math.max(g.peakNausea, g.nausea);
        return true;
      },
      /** 設定遊客需求（測試用：例如讓遊客飢餓） */
      setNeeds: (id: number, needs: Partial<Record<'hunger' | 'hydration' | 'bladder' | 'energy', number>>) => {
        const g = game.guests.get(id);
        if (!g) return false;
        Object.assign(g.needs, needs);
        return true;
      },
      /** 設定遊客金額（測試金錢不足情境用） */
      setMoney: (id: number, money: number) => {
        const g = game.guests.get(id);
        if (g) g.money = money;
        return !!g;
      },
      /** 直接推進模擬（經由營運時鐘、固定步長），不受渲染 FPS 影響 */
      simulate: (seconds: number) => game.ops.simulate(seconds),
      spawnNow: () => game.guests.spawnNow(),
      selected: () => game.selectedGuestId,
      select: (id: number | null) => game.selectGuest(id),
      /** 遊客在畫面上的位置（CSS 像素） */
      screenOf: (id: number) => game.world.guests.screenPosition(id, game.render.canvas.getBoundingClientRect(), game.rig.camera),
    },
    /** 遊樂設施營運（測試用） */
    rides: {
      list: () => {
        const rs = game.guests.rides;
        return [...rs.all].map((r) => ({
          id: r.id,
          model: r.model,
          status: rs.status(r),
          open: r.open,
          connected: r.connected,
          queue: r.queue.length,
          queueMax: r.spec.queueMax,
          riders: rs.riders(r),
          capacity: r.spec.capacity,
          price: r.price,
          reference: r.spec.price,
          runCost: r.spec.runCost,
          runs: r.runs,
          cost: r.cost,
          remaining: rs.remaining(r),
          served: r.served,
          revenue: r.revenue,
          anim: r.anim,
          cycle: r.cycle,
          durability: r.durability,
          broken: r.broken,
          maintRequested: r.maintRequested,
          service: r.service ? { ...r.service } : null,
          progress: rs.serviceProgress(r),
          breakdowns: r.breakdowns,
          maints: r.maints,
          repairs: r.repairs,
          upkeep: r.upkeep,
          // M08-B
          duration: r.spec.duration,
          wear: r.spec.wear,
          baseDuration: r.base.duration,
          baseWear: r.base.wear,
          upgrades: { ...r.upgrades },
          skin: r.skin,
          skins: [...r.skins],
          upgradeSpent: r.upgradeSpent,
          skinSpent: r.skinSpent,
          // M09-A
          ratings: game.guests.rides.ratings(r),
          // M11
          queueMode: rs.queueMode(r),
          queueCapacity: rs.queueCapacity(r),
          queueIssue: r.queueIssue,
          dispatch: { ...r.dispatch },
        }));
      },
      /** M11：熱力圖（只讀統計；layer 省略＝目前圖層） */
      heat: (on?: boolean, layer?: string) => {
        if (on !== undefined) game.setHeatmap(on, layer as never);
        return game.heatState;
      },
      heatValue: (layer: string, x: number, z: number) => game.heat.valueAt(layer as never, x, z),
      /** M11：經營分析（與營運面板相同來源） */
      analysis: () => game.ops.analysis(),
      /** M11：專用排隊道（與介面相同的 GuestManager 路徑：規劃、逐格扣款、拆除限制） */
      queue: (id: number) => {
        const rs = game.guests.rides;
        const r = rs.get(id);
        if (!r) return null;
        return {
          mode: rs.queueMode(r),
          line: r.queueLine.map((c) => ({ ...c })),
          issue: r.queueIssue,
          entry: r.queueEntry ? { ...r.queueEntry.tile, dir: r.queueEntry.dir } : null,
          capacity: rs.queueCapacity(r),
          onPath: rs.queuePathGuests(r),
          extLength: r.extLength,
          guests: r.queue.map((g) => ({ id: g.id, s: g.queueS, onPath: rs.onQueuePath(r, g), x: g.x, z: g.z })),
          dispatch: { ...r.dispatch },
          pendingDispatch: r.pendingDispatch ? { ...r.pendingDispatch } : null,
        };
      },
      planQueue: (id: number, x: number, z: number) => game.guests.planQueue(id, { x, z }),
      extendQueue: (id: number, x: number, z: number) => game.guests.extendQueue(id, { x, z }),
      clearQueue: (id: number) => game.guests.clearQueue(id),
      queueTool: (id: number) => game.build.startQueue(id),
      setDispatch: (id: number, minLoad?: number, maxWait?: number) => {
        const ok = game.guests.rides.setDispatch(id, { ...(minLoad !== undefined ? { minLoad: minLoad as never } : {}), ...(maxWait !== undefined ? { maxWait: maxWait as never } : {}) });
        if (ok) game.saves.changed();
        return ok;
      },
      /** M08-B：升級／外觀（與介面相同的 ParkOps 路徑，含全部條件檢查與扣款） */
      upgradeInfo: (id: number, track: UpgradeTrack) => game.ops.upgradeInfo(id, track),
      upgrade: (id: number, track: UpgradeTrack, expectTier?: number) => {
        const r = game.ops.upgradeRide(id, track, expectTier);
        if (r.ok) game.saves.changed();
        return r;
      },
      skins: (id: number) => game.ops.skinInfo(id),
      /** M09-A：已建設施的體驗評分（與設施面板相同來源）與設施類型的評分（與建造選單相同來源） */
      ratings: (id: number) => {
        const r = game.guests.rides.get(id);
        return r ? game.guests.rides.ratings(r) : null;
      },
      typeRatings: (defId: string) => rideExperience(defId),
      applySkin: (id: number, skin: RideSkin) => {
        const r = game.ops.applySkin(id, skin);
        if (r.ok) game.saves.changed();
        return r;
      },
      /** 外觀縮圖：產生數、待產生數；模型原型與主題材質數；外觀替換次數 */
      skinStats: () => ({ thumbs: game.thumbs.generated, pending: game.thumbs.pending, swaps: game.world.buildings.skinSwaps, ...game.world.buildings.modelStats }),
      investLedger: () => ({ upgrade: game.finance.totalOf('ride-upgrade'), upgradeCount: game.finance.countOf('ride-upgrade'), skin: game.finance.totalOf('ride-skin'), skinCount: game.finance.countOf('ride-skin') }),
      /** M07-B 測試注入：直接設定耐久度（≤ 故障門檻時同時設為故障，等同讀取該狀態的存檔） */
      setCondition: (id: number, durability: number) => {
        const r = game.guests.rides.get(id);
        if (!r) return false;
        const broken = durability <= DURABILITY_RULES.brokenAt;
        game.guests.rides.restoreCondition(id, { durability, broken, maintRequested: false, breakdowns: r.breakdowns, maints: r.maints, repairs: r.repairs, upkeep: r.upkeep });
        return true;
      },
      requestMaintenance: (id: number, on = true) => game.guests.rides.requestMaintenance(id, on),
      alerts: () => game.world.alerts.kinds(),
      upkeep: () => game.ops.upkeepToday,
      setOpen: (id: number, open: boolean) => game.guests.setRideOpen(id, open),
      /** M10：雲霄飛車測試運轉（與介面相同路徑）與軌道／列車資訊 */
      test: (id: number) => game.testCoaster(id),
      coaster: (id: number) => game.coasterInfo(id),
      /** M10：搭乘視角（與「搭乘視角」按鈕相同路徑）、狀態、離開、切換視角與減少晃動 */
      view: (id: number) => game.enterRideView(id),
      exitView: () => game.exitRideView(),
      viewMode: (m: 'first' | 'third') => game.setRideViewMode(m),
      reduceMotion: (on: boolean) => game.settings.set('reduceMotion', on),
      viewState: () => {
        const v = game.rideView;
        const c = v.camera;
        const rig = game.rig.state;
        const bar = document.querySelector('.ride-view-bar') as HTMLElement | null;
        return {
          active: v.active,
          rideId: v.target,
          mode: v.mode,
          reduce: v.reduceMotion,
          cam: { x: c.position.x, y: c.position.y, z: c.position.z, fov: c.fov, q: c.quaternion.toArray() },
          rig: { ...rig },
          containerClass: document.querySelector('.ride-view') !== null,
          bar: bar && !bar.hidden ? { title: bar.querySelector('.rv-title')?.textContent ?? '', info: bar.querySelector('.rv-info')?.textContent ?? '' } : null,
        };
      },
      setPrice: (id: number, price: number) => game.ops.setRidePrice(id, price),
      today: (id: number) => game.ops.rideToday(id),
      lockReason: (id: number) => game.guests.lockReason(id),
      ledger: () => ({ total: game.finance.totalOf('ride-fare'), count: game.finance.countOf('ride-fare'), cost: game.finance.totalOf('ride-cost'), runs: game.finance.countOf('ride-cost') }),
      money: () => game.state.money,
    },
    /** M06：商店與服務設施（測試用） */
    services: {
      list: () => {
        const ss = game.guests.services;
        return [...ss.all].map((s) => ({
          id: s.id,
          def: s.placement.def.id,
          kind: s.spec.kind,
          status: ss.status(s),
          open: s.open,
          connected: s.connected,
          price: s.price,
          unitCost: s.spec.unitCost,
          queue: s.queue.length,
          queueMax: s.spec.queueMax,
          users: ss.users(s),
          capacity: s.spec.capacity,
          uses: s.uses,
          revenue: s.revenue,
          cost: s.cost,
        }));
      },
      setOpen: (id: number, open: boolean) => game.guests.setServiceOpen(id, open),
      setPrice: (id: number, price: number) => game.ops.setServicePrice(id, price),
      today: (id: number) => game.ops.serviceToday(id),
      rating: () => ({ rating: game.ops.rating, average: game.ops.parkSatisfaction, leaves: game.ops.todayLeaves, complaints: game.ops.complaints(5) }),
    },
    /** M07-A：員工與清潔（測試用；正式操作請經由員工管理面板） */
    staff: {
      list: () =>
        [...game.guests.staff.all].map((m) => ({
          id: m.id,
          kind: m.kind,
          roomId: m.roomId,
          onDuty: m.onDuty,
          state: m.state,
          task: m.task ? { kind: m.task.kind, targetId: m.task.targetId, tile: m.task.tile, key: m.task.key } : null,
          tile: m.tile,
          x: m.x,
          z: m.z,
          stranded: m.stranded,
          jobsToday: m.jobsToday,
          jobsTotal: m.jobsTotal,
        })),
      hire: (roomId?: number, kind: StaffKind = 'janitor') => {
        const r = game.guests.staff.hire(kind, roomId);
        if (r.ok) game.saves.changed();
        return r.ok ? { ok: true, id: r.staff!.id } : { ok: false, reason: r.reason };
      },
      fire: (id: number) => {
        const r = game.guests.staff.fire(id);
        if (r.ok) game.saves.changed();
        return r;
      },
      hireBlocked: () => game.guests.staff.hireBlocked(),
      manageable: () => game.guests.staff.manageable,
      pendingTasks: () => game.guests.staff.pendingTasks,
      wages: () => game.ops.wagesToday,
      select: (id: number | null) => game.selectStaff(id),
      selected: () => game.selectedStaffId,
      screen: (id: number) => game.world.staff.screenPosition(id, game.render.canvas.getBoundingClientRect(), game.rig.camera),
      drawn: () => game.world.staff.count,
      panelOpen: () => game.staffPanel.isOpen,
    },
    cleaning: {
      state: () => ({
        litter: game.guests.cleaning.litterCount,
        fullBins: game.guests.cleaning.fullBins,
        bins: [...game.guests.cleaning.allBins].map((b) => ({ id: b.id, fill: b.fill, connected: b.connected, roadTile: b.roadTile })),
        restrooms: [...game.guests.services.restrooms()].map((r) => ({ id: r.id, clean: r.clean, hold: r.cleanHold })),
        detail: game.guests.cleanlinessDetail(),
        today: game.ops.cleaningToday,
        drawnLitter: game.world.litter.count,
      }),
      /** 在道路格放置垃圾（測試注入） */
      drop: (x: number, z: number, n = 1) => {
        let k = 0;
        for (let i = 0; i < n; i++) if (game.guests.cleaning.drop(game.park.map.inBounds(x, z) ? game.park.map.index(x, z) : -1)) k++;
        return k;
      },
      setBinFill: (id: number, fill: number) => game.guests.cleaning.setFill(id, fill),
      setRestroomClean: (id: number, v: number) => {
        const s = game.guests.services.get(id);
        if (s && s.spec.kind === 'restroom') s.clean = Math.max(0, Math.min(100, v));
      },
    },
    /** M06-B：存檔（測試用；正式操作請經由主選單與存檔面板） */
    save: {
      status: () => game.saves.status(),
      keys: () => ({ ...SAVE_KEYS }),
      read: (slot: 'main' | 'backup') => {
        const r = game.saves.store.read(slot);
        return r.status === 'ok' ? { status: 'ok', file: r.file, bytes: r.raw.length } : r;
      },
      raw: (slot: 'main' | 'backup') => localStorage.getItem(SAVE_KEYS[slot]),
      checkpoint: () => {
        const r = game.saves.checkpoint('manual');
        return r ? (r.ok ? { ok: true, bytes: r.bytes, ms: r.ms, revision: r.file.revision } : { ok: false, reason: r.reason, message: r.message }) : null;
      },
      menuOpen: () => game.saves.menuOpen,
      panelOpen: () => game.saves.panel.isOpen,
      dialog: () => document.querySelector<HTMLElement>('.dialog-card')?.dataset.dialog ?? (document.querySelector('.dialog-card') ? 'unnamed' : null),
      /** 場景物件與監聽器計數（重複讀檔不應增加） */
      sceneStats: () => {
        let objects = 0;
        game.render.scene.traverse(() => objects++);
        return {
          objects,
          facilities: game.world.buildings.objectCount,
          rides: [...game.guests.rides.all].length,
          services: [...game.guests.services.all].length,
          placements: game.buildings.count,
          menuLayers: document.querySelectorAll('.menu-layer').length,
          saveCards: document.querySelectorAll('.save-card').length,
          canvases: document.querySelectorAll('canvas').length,
          programs: game.render.renderer.info.programs?.length ?? 0,
          geometries: game.render.renderer.info.memory.geometries,
        };
      },
      frames: () => game.frameCount,
    },
    /** 每日營運與財務（測試用） */
    ops: {
      state: () => ({ day: game.ops.day, minute: game.ops.minute, phase: game.ops.phase, speed: game.ops.speed, ticket: game.ops.ticketPrice, money: game.state.money, guests: game.guests.count, ...game.ops.todayGuests, today: game.ops.today }),
      open: () => game.ops.open(),
      setSpeed: (s: number) => game.ops.setSpeed(s),
      setTicket: (p: number) => game.ops.setTicketPrice(p),
      nextDay: () => game.ops.nextDay(),
      /** M11：園區容量（實際上限、玩家選擇、舊存檔提示、壓力測試中） */
      capacity: () => ({ value: game.ops.capacity, saved: game.ops.savedCapacity, legacy: game.ops.legacyCapacity, stress: game.ops.stressCapacity, block: game.ops.capacityBlock() }),
      /** M11：設定容量（與介面相同的 ParkOps 路徑；stress＝true 允許 200 人壓力測試，不寫入存檔） */
      setCapacity: (n: number, stress = false) => {
        const r = game.ops.setCapacity(n, { stress });
        if (r.ok && !stress) game.saves.changed();
        return r;
      },
      /** 營業中設定時鐘（測試用：跳到 18:00 或延長營業時間） */
      setClock: (minute: number) => game.ops.debugSetMinute(minute),
      /** 推進模擬秒數（忽略速度倍率） */
      simulate: (seconds: number) => game.ops.simulate(seconds),
      /** 推進到指定階段（例如 'closing'、'settlement'），回傳模擬秒數 */
      simulateUntil: (phase: 'preparing' | 'open' | 'closing' | 'settlement', max = 600) => game.ops.simulateUntil(phase, max),
      reports: () => game.ops.history,
      finance: () => ({
        net: game.finance.net,
        count: game.finance.count,
        totals: Object.fromEntries(FINANCE_KINDS.map((k) => [k, game.finance.totalOf(k)])),
        counts: Object.fromEntries(FINANCE_KINDS.map((k) => [k, game.finance.countOf(k)])),
        recent: game.finance.entries.slice(-20),
      }),
      panel: () => ({ open: game.opsPanel.isOpen, tab: game.opsPanel.activeTab }),
      /** M08-A：聲望、等級進度、吸引力、今日客源與聲望歷史 */
      /** M09-B：今日遊客類型與暈眩統計（結算畫面時為剛結算的那一天） */
      profiles: () => game.ops.profilesToday,
      /** M09-C：今日群組統計（結算畫面時為剛結算的那一天） */
      groups: () => game.ops.groupsToday,
      reputation: () => ({
        value: game.ops.reputation.value,
        maxLevel: game.ops.reputation.maxLevel,
        lastDay: game.ops.reputation.lastDay,
        progress: game.ops.reputation.progress(),
        attraction: game.ops.attractionToday,
        interval: game.guests.spawnInterval,
        demand: game.ops.demandToday,
        history: game.ops.reputation.history,
        spawnAttempts: game.guests.stats.spawnAttempts,
        maxGuests: game.guests.config.maxGuests,
      }),
      /** 測試注入聲望（只在準備中；保留最後更新日，之後的結算照常更新一次） */
      setReputation: (value: number, maxLevel?: number) => {
        if (game.ops.phase !== 'preparing') return false;
        const r = game.ops.reputation;
        r.restore({ value, maxLevel: maxLevel ?? r.maxLevel, lastDay: r.lastDay, history: [...r.history] });
        game.ops.notify();
        return true;
      },
    },
    /** M08-C：土地（購買走與介面相同的 ParkOps 路徑，含全部條件檢查與扣款） */
    land: {
      summary: () => game.ops.landSummary(),
      info: (id: number) => game.ops.landInfo(id),
      owned: () => game.park.land.ownedIds(),
      purchases: () => game.park.land.purchases,
      chunkAt: (x: number, z: number) => game.park.land.chunkAt(x, z),
      rect: (id: number) => game.park.land.rect(id),
      buy: (id: number, expectPurchased?: number) => {
        const r = game.ops.buyLand(id, expectPurchased);
        if (r.ok) game.saves.changed();
        return r;
      },
      mode: (on?: boolean) => {
        if (on !== undefined) game.setLandMode(on);
        return { on: game.landMode, selected: game.landSelection, panel: game.landPanel.isOpen, confirming: game.landPanel.confirming };
      },
      select: (id: number) => game.selectChunk(id),
      /** 地塊中心的螢幕座標（觸控／點擊測試用） */
      chunkScreen: (id: number) => {
        const r = game.park.land.rect(id);
        const m = game.park.map;
        const c = game.rig.worldToScreen(m.originX + (r.x0 + r.x1 + 1) / 2, 0, m.originZ + (r.z0 + r.z1 + 1) / 2);
        const rect = game.render.canvas.getBoundingClientRect();
        return { x: rect.left + c.x, y: rect.top + c.y };
      },
      /** 場景：重建次數、外框線段、顯示中的樹木與圍籬灌木、鏡頭範圍與縮放 */
      view: () => ({
        rebuilds: game.world.land.rebuilds,
        fenceSegments: game.world.land.fenceSegments,
        trees: game.world.sceneryView.treeCount,
        fenceBushes: game.world.sceneryView.fenceBushCount,
        overlay: game.world.land.modeOn,
        bounds: { ...game.rig.limits },
        pose: { ...game.rig.state },
        ownedRect: game.world.land.ownedRect(),
      }),
      /**
       * 測試情境：調整資金（只在準備中）。以存檔往返的方式同時調整期初資金與目前資金，
       * 財務紀錄與對帳維持一致（不產生任何交易）。
       */
      setFunds: (money: number) => {
        if (game.ops.phase !== 'preparing' || !game.ops.safeToSave) return false;
        const park = capturePark(game) as ParkSave & Record<string, unknown>;
        const delta = money - park.money;
        const next = { ...park, startingMoney: park.startingMoney + delta, money, ops: { ...park.ops, startMoney: park.ops.startMoney + delta } };
        const file = validateSave({ format: 'tiny-park-tycoon-save', version: SAVE_VERSION, gameVersion: 'test', savedAt: new Date().toISOString(), revision: 1, saveId: 'test', park: next }, { map: game.park.map, entrance: game.park.entrance });
        game.loadPark(file.park);
        game.saves.changed();
        return true;
      },
    },
  };
}

boot();
