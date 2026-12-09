import './ui/styles.css';
import { Game } from './core/Game';
import { WebGLUnavailableError } from './render/RenderSystem';
import { showFatalError } from './ui/Hud';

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
    perf: () => ({ ...game.perfSnapshot }),
    quality: () => ({ quality: game.render.currentQuality, pixelRatio: game.render.pixelRatio, shadow: game.render.lighting.sun.shadow.mapSize.x }),
    inputMode: () => game.input.activeMode,
    /** 建造系統（測試用） */
    build: {
      state: () => {
        const t = game.build.state;
        return { kind: t.kind, ...('def' in t ? { def: t.def.id } : {}), ...('id' in t ? { id: t.id } : {}), ...('rot' in t ? { rot: t.rot } : {}) };
      },
      preview: () => {
        const pv = game.build.preview();
        if (!pv) return null;
        if (pv.kind === 'path') return { kind: 'path', newCount: pv.plan.newCount, cost: pv.plan.cost, cells: pv.plan.cells };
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
      testMode: () => game.guests.testMode,
      setTestMode: (on: boolean) => game.setGuestTestMode(on),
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
        })),
      /** 設定遊客金額（測試金錢不足情境用） */
      setMoney: (id: number, money: number) => {
        const g = game.guests.get(id);
        if (g) g.money = money;
        return !!g;
      },
      /** 直接推進模擬（固定步長），不受渲染 FPS 影響 */
      simulate: (seconds: number) => game.guests.simulate(seconds),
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
          price: r.spec.price,
          remaining: rs.remaining(r),
          served: r.served,
          revenue: r.revenue,
          anim: r.anim,
          cycle: r.cycle,
        }));
      },
      setOpen: (id: number, open: boolean) => game.guests.setRideOpen(id, open),
      lockReason: (id: number) => game.guests.lockReason(id),
      ledger: () => ({ total: game.guests.rides.ledger.total, count: game.guests.rides.ledger.count }),
      money: () => game.state.money,
    },
  };
}

boot();
