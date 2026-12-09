import * as THREE from 'three';
import { CameraRig, deg } from '../camera/CameraRig';
import { GUEST_STATE_LABELS } from '../guests/Guest';
import { DEFAULT_GUEST_CONFIG } from '../guests/guestConfig';
import { GuestManager } from '../guests/GuestManager';
import { BuildController } from '../build/BuildController';
import { ParkBuildings } from '../build/ParkBuildings';
import { RoadNetwork } from '../build/RoadNetwork';
import { InputController } from '../input/InputController';
import type { TileCoord } from '../map/GridMap';
import { createInitialPark, type ParkLayout } from '../map/parkLayout';
import { PerfMonitor } from '../render/PerfMonitor';
import { RenderSystem } from '../render/RenderSystem';
import { GameState } from '../state/GameState';
import { Settings } from '../state/Settings';
import { fmtMoney } from '../build/ParkBuildings';
import { RIDE_STATUS_LABELS } from '../rides/rideConfig';
import { BuildUi, type GuestInfo, type RideInfo } from '../ui/BuildUi';

/** 搭乘中遊客顯示的設施階段 */
const GUEST_RIDE_PHASE: Partial<Record<string, string>> = { boarding: '等待開動', running: '運轉中', unloading: '下乘中' };
import { Hud } from '../ui/Hud';
import { ParkWorld } from '../world/ParkWorld';
import { RidePoses } from '../world/RidePoses';

/**
 * 遊戲主體：串接地圖資料、渲染、鏡頭、輸入與 UI。
 * 主迴圈在頁面隱藏時完全停止，回到前景時恢復。
 */
export class Game {
  readonly park: ParkLayout;
  readonly state = new GameState();
  readonly settings = new Settings();
  readonly render: RenderSystem;
  readonly rig: CameraRig;
  readonly world: ParkWorld;
  readonly input: InputController;
  readonly hud: Hud;
  readonly buildings: ParkBuildings;
  readonly network: RoadNetwork;
  readonly build: BuildController;
  readonly buildUi: BuildUi;
  /** 遊客模擬（與渲染分離，固定步長） */
  readonly guests: GuestManager;
  private readonly ridePoses: RidePoses;
  private selectedGuest: number | null = null;
  private guestInfoTimer = 0;
  private readonly raycaster = new THREE.Raycaster();
  private readonly perf = new PerfMonitor();
  private rafId = 0;
  private lastTime = -1;
  private elapsed = 0;
  private hoverNdc: THREE.Vector2 | null = null;
  private hoverDirty = false;
  private selected: TileCoord | null = null;
  private readonly cleanup: (() => void)[] = [];

  constructor(private readonly container: HTMLElement) {
    this.park = createInitialPark();
    this.world = new ParkWorld(this.park, DEFAULT_GUEST_CONFIG.maxGuests);
    this.render = new RenderSystem(container, this.world.extent + 1);
    this.render.scene.add(this.world.root);

    const { map } = this.park;
    const half = map.maxX;
    this.rig = new CameraRig({
      // 32 格土地旋轉 35° 後的投影寬度約 45，另留邊界
      fitWidth: 48,
      fitHeight: 40,
      limits: {
        minPitch: deg(28),
        maxPitch: deg(78),
        minZoom: 0.7,
        maxZoom: 6,
        panHalfX: half + 4,
        panHalfZ: half + 4,
      },
      defaultPose: { targetX: 0, targetZ: 0.5, yaw: deg(35), pitch: deg(42), zoom: 1 },
    });

    this.hud = new Hud(container, this.settings, {
      resetView: () => this.rig.reset(),
      toggleGuestTest: () => this.setGuestTestMode(!this.guests.testMode),
    });

    // —— 建造系統（資料 → 道路網 → 互動 → 視圖／UI） ——
    this.buildings = new ParkBuildings(map, this.park.entrance, this.state);
    this.network = new RoadNetwork(map, this.park.entrance, this.buildings);
    this.build = new BuildController(this.buildings);
    this.buildUi = new BuildUi(this.hud, this.build, this.buildings, this.network, () => this.state.money);
    // —— 遊客（沿用同一份道路資料尋路） ——
    this.guests = new GuestManager(this.buildings, this.network, this.park.entrance, DEFAULT_GUEST_CONFIG, (Date.now() & 0x7fffffff) || 1);
    this.ridePoses = new RidePoses(map, this.guests.rides);
    this.guests.onCountChange((n) => this.state.setGuests(n));
    this.guests.subscribe((e) => {
      if (e.type === 'despawn' && e.guest.id === this.selectedGuest) this.selectGuest(null);
    });
    this.buildUi.setGuestSource({
      testMode: () => this.guests.testMode,
      canSpawn: () => this.guests.canSpawn(),
      selected: () => this.guestInfo(),
      clearSelection: () => this.selectGuest(null),
    });
    this.buildUi.setRideSource({
      info: (id) => this.rideInfo(id),
      setOpen: (id, open) => {
        if (!this.guests.setRideOpen(id, open)) return;
        const name = this.buildings.get(id)?.def.name ?? '設施';
        this.build.announce(open ? `${name}已開放營運` : `${name}已停止營運：不接受新遊客，搭乘中遊客完成本輪後離開`, open ? 'ok' : 'info');
        this.buildUi.refreshContext();
      },
    });

    this.buildings.subscribe(() => {
      this.network.recompute();
      this.world.buildings.sync(this.buildings, this.network);
      this.guests.worldChanged();
    });
    this.build.subscribe(() => this.onBuildChanged());
    let lastMoney = -1;
    this.state.subscribe((s) => {
      this.hud.setStatus(s);
      // 資金變化會影響可負擔項目與預覽；遊客數變化不需重繪建造介面
      if (s.money !== lastMoney) {
        lastMoney = s.money;
        this.build.refresh();
      }
    });
    this.bindBuildKeys();

    this.settings.subscribe((s, changed) => {
      if (changed === null || changed === 'quality') this.render.setQuality(s.quality);
      if (changed === null || changed === 'showGrid') this.world.grid.visible = s.showGrid;
      if (changed === 'showPerf' && s.showPerf) {
        this.perf.restart();
        this.hud.setPerf(this.perf.snapshot, s.quality);
      }
    });

    this.input = new InputController(this.render.canvas, this.rig, {
      onHover: (ndc) => {
        this.hoverNdc = ndc ? ndc.clone() : null;
        this.hoverDirty = true;
      },
      onTap: (ndc, pointerType) => this.onTap(ndc, pointerType),
      toolDrag: {
        start: (ndc) => this.build.pathDragStart(this.pick(ndc)),
        move: (ndc) => this.build.pathDragMove(this.pick(ndc)),
        end: (cancelled) => this.build.pathDragEnd(cancelled),
      },
    });

    this.bindViewport();
    const onVisibility = () => (document.hidden ? this.stop() : this.start());
    document.addEventListener('visibilitychange', onVisibility);
    this.cleanup.push(() => document.removeEventListener('visibilitychange', onVisibility));

    const canvas = this.render.canvas;
    const onLost = (e: Event) => {
      e.preventDefault();
      this.stop();
      container.classList.add('context-lost');
    };
    const onRestored = () => {
      container.classList.remove('context-lost');
      this.start();
    };
    canvas.addEventListener('webglcontextlost', onLost);
    canvas.addEventListener('webglcontextrestored', onRestored);
    this.cleanup.push(() => {
      canvas.removeEventListener('webglcontextlost', onLost);
      canvas.removeEventListener('webglcontextrestored', onRestored);
    });
  }

  /** NDC → 地格（範圍外回傳 null） */
  pick(ndc: THREE.Vector2): TileCoord | null {
    const p = this.rig.groundAt(ndc);
    return p ? this.park.map.worldToTile(p.x, p.z) : null;
  }

  select(coord: TileCoord | null): void {
    this.selected = coord;
    this.world.selection.set(this.build.state.kind === 'none' ? coord : null);
    this.buildUi.setSelectedTile(coord ? this.park.map.get(coord.x, coord.z)! : null);
  }

  /** 點擊地圖：建造模式交給 BuildController；一般模式選取遊客、設施或地格 */
  private onTap(ndc: THREE.Vector2, pointerType: 'mouse' | 'touch'): void {
    // 觸控沒有游標：清除先前滑鼠留下的游標位置，避免舊的 hover 覆蓋觸控選擇的位置（觸控螢幕筆電、平板＋觸控板）
    if (pointerType === 'touch') this.hoverNdc = null;
    const tile = this.pick(ndc);
    if (this.build.tap(tile, pointerType)) return;
    // 遊客（以螢幕距離判斷，觸控半徑較大）
    const rect = this.render.canvas.getBoundingClientRect();
    const cx = rect.left + ((ndc.x + 1) / 2) * rect.width;
    const cy = rect.top + ((1 - ndc.y) / 2) * rect.height;
    const gid = this.world.guests.pick(cx, cy, rect, this.rig.camera, pointerType === 'touch' ? 30 : 20);
    if (gid !== null) {
      this.selectGuest(gid);
      return;
    }
    if (this.selectedGuest !== null) this.selectGuest(null, false);
    // 先以射線選取設施模型，再以地格占用判斷（道路、低矮設施）
    this.raycaster.setFromCamera(ndc, this.rig.camera);
    const id = this.world.buildings.pick(this.raycaster) ?? (tile ? this.buildings.occupantAt(tile.x, tile.z)?.id : undefined);
    if (id !== undefined && id !== null) {
      this.build.inspect(id);
      this.select(tile);
      return;
    }
    if (this.build.state.kind === 'inspect') this.build.cancel();
    this.select(tile);
  }

  /** 選取／取消選取遊客；選取遊客時清除地格與設施選取 */
  selectGuest(id: number | null, render = true): void {
    if (id !== null && !this.guests.get(id)) id = null;
    this.selectedGuest = id;
    if (id !== null) {
      if (this.build.state.kind === 'inspect') this.build.cancel();
      this.selected = null;
      this.world.selection.set(null);
      this.buildUi.setSelectedTile(null);
    } else if (render) this.buildUi.refreshContext();
  }

  get selectedGuestId(): number | null {
    return this.selectedGuest;
  }

  private rideInfo(id: number): RideInfo | null {
    const rs = this.guests.rides;
    const r = rs.get(id);
    if (!r) return null;
    const st = rs.status(r);
    return {
      open: r.open,
      status: RIDE_STATUS_LABELS[st],
      statusKey: st,
      price: r.spec.price,
      queue: r.queue.length,
      queueMax: r.spec.queueMax,
      riders: rs.riders(r),
      capacity: r.spec.capacity,
      remaining: rs.remaining(r),
      served: r.served,
      revenue: r.revenue,
      connected: r.connected,
      lock: this.guests.lockReason(id),
    };
  }

  private guestInfo(): GuestInfo | null {
    const g = this.selectedGuest !== null ? this.guests.get(this.selectedGuest) : undefined;
    if (!g) return null;
    const target = g.targetId !== null ? (this.buildings.get(g.targetId)?.def.name ?? '—') : g.state === 'leaving' ? '園區入口（離園）' : g.state === 'waiting' && g.waitPurpose === 'leave' ? '園區入口（離園）' : '—';
    const note = g.state === 'waiting' ? (g.waitReason === 'stranded' ? '所在道路已拆除，等待修復' : '道路不通，等待修復') : null;
    let ride: string | null = null;
    const r = g.rideId !== null ? this.guests.rides.get(g.rideId) : undefined;
    if (r) {
      const name = r.placement.def.name;
      if (g.state === 'queuing') {
        const k = r.queue.indexOf(g);
        ride = `${name}・排隊第 ${k + 1} 位（共 ${r.queue.length} 人），已等候 ${Math.floor(g.queueTime)} 秒`;
      } else if (g.state === 'boarding') ride = `${name}・已付款 ${fmtMoney(r.spec.price)}，前往座位`;
      else if (g.state === 'riding') ride = `${name}・搭乘中（${GUEST_RIDE_PHASE[this.guests.rides.status(r)] ?? '等待開動'}）`;
      else if (g.state === 'exiting-ride') ride = `${name}・離開設施`;
    }
    return { id: g.id, state: GUEST_STATE_LABELS[g.state], target, visited: g.visited.length, goal: g.visitGoal, note, money: g.money, ridesTaken: g.ridesTaken, ride };
  }

  setGuestTestMode(on: boolean): void {
    this.guests.setTestMode(on);
    this.hud.setGuestTest(on);
    if (on) this.build.announce(this.guests.canSpawn() ? '已開啟遊客測試模式：遊客將由入口進園' : '已開啟遊客測試模式：請以道路連接入口與設施', this.guests.canSpawn() ? 'ok' : 'info');
    else this.build.announce('已關閉遊客測試模式：停止生成，園內遊客陸續離園', 'info');
    this.buildUi.refreshContext();
  }

  private onBuildChanged(): void {
    const t = this.build.state;
    // 進入建造或設施檢視時取消遊客選取
    if (t.kind !== 'none' && this.selectedGuest !== null) this.selectedGuest = null;
    this.world.buildings.setPreview(this.build.preview());
    this.world.buildings.setHidden(t.kind === 'move' ? t.id : null);
    const inspected = t.kind === 'inspect' ? this.buildings.get(t.id) ?? null : null;
    this.world.buildings.setSelected(inspected, t.kind === 'inspect');
    // 建造模式隱藏一般地格選取／預覽高亮
    this.world.selection.set(t.kind === 'none' ? this.selected : null);
    if (this.build.isBuilding) this.world.hover.set(null);
    this.hoverDirty = true;
    this.buildUi.render();
  }

  private bindBuildKeys(): void {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) return;
      if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
      if (e.code === 'KeyR') this.build.rotate();
      else if (e.code === 'Escape') {
        if (this.build.state.kind !== 'none') this.build.cancel();
        else this.buildUi.closeTray();
      } else if (e.code === 'Enter' && this.build.state.kind !== 'none') {
        // 焦點在按鈕上時讓按鈕自行處理 Enter
        if (el?.tagName === 'BUTTON') return;
        e.preventDefault();
        this.build.confirm();
      }
    };
    window.addEventListener('keydown', onKey);
    this.cleanup.push(() => window.removeEventListener('keydown', onKey));
  }

  get selectedTile(): TileCoord | null {
    return this.selected;
  }

  get hoveredTile(): TileCoord | null {
    return this.world.hover.current;
  }

  get perfSnapshot() {
    return this.perf.snapshot;
  }

  start(): void {
    if (this.rafId || document.hidden) return;
    this.lastTime = -1;
    this.perf.restart();
    this.rafId = requestAnimationFrame(this.frame);
  }

  stop(): void {
    if (this.rafId) cancelAnimationFrame(this.rafId);
    this.rafId = 0;
  }

  private readonly frame = (now: number) => {
    this.rafId = requestAnimationFrame(this.frame);
    // 實際經過時間用於效能統計；遊戲更新的 dt 上限 0.1 秒，避免卡頓後跳動過大
    const rawDt = this.lastTime < 0 ? 1 / 60 : (now - this.lastTime) / 1000;
    const dt = Math.min(0.1, rawDt);
    this.lastTime = now;
    this.elapsed += dt;

    this.input.update(dt);
    this.rig.update(dt);
    // 遊客模擬（固定步長）→ 畫面插值
    this.guests.advance(dt);
    this.world.buildings.animateRides(this.guests.rides.all, this.guests.alpha);
    this.world.guests.update(this.guests.all, this.guests.alpha, dt, this.selectedGuest, this.ridePoses);
    // 情境列即時更新：選取中的遊客、測試模式提示、選取中的遊樂設施營運資料
    const bt = this.build.state;
    const rideOpen = bt.kind === 'inspect' && !bt.confirmDemolish && this.guests.rides.get(bt.id) !== undefined;
    if (this.selectedGuest !== null || this.guests.testMode || rideOpen) {
      this.guestInfoTimer += dt;
      if (this.guestInfoTimer > 0.16) {
        this.guestInfoTimer = 0;
        if (bt.kind === 'none' || rideOpen) this.buildUi.refreshContext();
      }
    }
    // 鏡頭移動後，游標下方的地格可能改變
    if (this.rig.consumeChanged()) this.hoverDirty = true;
    if (this.hoverDirty) {
      this.hoverDirty = false;
      const tile = this.hoverNdc ? this.pick(this.hoverNdc) : null;
      if (this.build.isBuilding) {
        this.world.hover.set(null);
        // 滑鼠游標即時預覽建造位置（拖曳鋪路時由 toolDrag 更新）
        if (this.hoverNdc) this.build.hover(tile);
      } else {
        this.world.hover.set(tile);
      }
    }
    this.world.update(this.elapsed);
    this.render.render(this.rig.camera);
    if (this.perf.sample(rawDt, this.render.renderer) && this.settings.value.showPerf) {
      this.hud.setPerf(this.perf.snapshot, this.settings.value.quality);
    }
  };

  private bindViewport(): void {
    const resize = () => {
      const w = this.container.clientWidth;
      const h = this.container.clientHeight;
      this.render.resize(w, h);
      this.rig.resize(w, h);
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(this.container);
    // 裝置方向改變或 DPR 改變（例如視窗移到另一個螢幕）
    const onOrientation = () => {
      this.input.reset();
      resize();
    };
    window.addEventListener('orientationchange', onOrientation);
    window.visualViewport?.addEventListener('resize', resize);
    let mq: MediaQueryList | null = null;
    const watchDpr = () => {
      mq?.removeEventListener('change', onDpr);
      mq = matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
      mq.addEventListener('change', onDpr);
    };
    const onDpr = () => {
      resize();
      watchDpr();
    };
    watchDpr();
    this.cleanup.push(() => {
      ro.disconnect();
      window.removeEventListener('orientationchange', onOrientation);
      window.visualViewport?.removeEventListener('resize', resize);
      mq?.removeEventListener('change', onDpr);
    });
  }

  dispose(): void {
    this.stop();
    this.input.dispose();
    for (const c of this.cleanup) c();
    this.world.dispose();
    this.render.lighting.dispose();
    this.render.renderer.dispose();
  }
}
