import * as THREE from 'three';
import { CameraRig, deg } from '../camera/CameraRig';
import { GUEST_STATE_LABELS, type Guest } from '../guests/Guest';
import { DEFAULT_GUEST_CONFIG } from '../guests/guestConfig';
import { CAPACITY_RULES } from '../guests/capacity';
import { AGE_LABELS, GROUP_RULES, GROUP_STATE_LABELS, GROUP_TYPE_LABELS } from '../guests/groups';

/**
 * M08-A 效能基準專用：只有以 VITE_BENCH_GUESTS 建置的獨立測試版（tests/bench-*.mjs）會以壓力測試上限覆寫園區容量（不寫入存檔）。
 * 正式建置沒有此變數：容量由存檔決定（M11：新遊戲 100、舊存檔 50，玩家可選 50／100／150）。
 */
const BENCH_GUESTS = Number(import.meta.env.VITE_BENCH_GUESTS ?? 0);
const GUEST_CONFIG = BENCH_GUESTS > 0 ? { ...DEFAULT_GUEST_CONFIG, maxGuests: BENCH_GUESTS } : DEFAULT_GUEST_CONFIG;
/** 遊客模型的實例數：容量最大值（壓力測試 200 人），切換容量時不重建網格 */
const GUEST_VIEW_CAPACITY = Math.max(CAPACITY_RULES.stress, BENCH_GUESTS);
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
import { CONDITION_LABELS, conditionOf, DURABILITY_RULES, RIDE_STATUS_LABELS } from '../rides/rideConfig';
import { QUEUE_PATH_RULES } from '../rides/queuePath';
import { rideExperience } from '../rides/rideRatings';
import { coasterInfo, trainStatus } from '../rides/coaster/coasterInfo';
import { buildCoaster } from '../rides/coaster/coaster';
import { M_PER_TILE, profileV } from '../rides/coaster/physics';
import type { RideViewMode } from '../rides/coaster/rideViewPose';
import { frameAt, newFrame } from '../rides/coaster/track';
import { RideView } from '../camera/RideView';
import { RideViewBar } from '../ui/RideViewBar';
import type { CameraPose } from '../camera/CameraRig';
import { BuildUi, type BinInfo, type GuestGroupInfo, type GuestInfo, type RideInfo, type ServiceInfo, type StaffInfo, type StaffRoomInfo } from '../ui/BuildUi';
import { StaffPanel, type StaffPanelSource } from '../ui/StaffPanel';
import { STAFF_KINDS, STAFF_RULES, STAFF_STATE_LABELS, TASK_LABELS } from '../staff/staffConfig';
import type { Staff } from '../staff/StaffSystem';
import { NEED_KEYS, NEED_LABELS } from '../guests/needsConfig';
import { GUEST_PROFILES, NAUSEA_LEVEL_LABELS, nauseaLevel, PROFILE_KEYS } from '../guests/guestProfiles';
import { SERVICE_STATUS_LABELS } from '../services/serviceConfig';
import { ECONOMY, type Speed } from '../economy/economyConfig';
import { Finance } from '../economy/Finance';
import { GameClock, ParkOps } from '../economy/ParkOps';
import { levelDef } from '../economy/reputation';
import { unlockLevel } from '../build/catalog';
import { acceptShare } from '../economy/pricing';
import { OpsPanel, type OpsSource } from '../ui/OpsPanel';
import { applyPark } from '../save/parkSave';
import type { ParkSave } from '../save/saveFormat';
import { SaveFlow, type SaveHost } from './SaveFlow';

/** M11 遠距離 LOD 門檻（每格畫面像素；低於 FAR 切換為低面數，高於 NEAR 恢復） */
const LOD_FAR = 26;
const LOD_NEAR = 30;
/** 搭乘中遊客顯示的設施階段 */
/** M09-B：遊樂設施體驗相關的想法（遊客面板「最近體驗」） */
const EXPERIENCE_THOUGHT = /^(fit:|ride:|want-more|worth|not-worth|too-intense:)/;
const GUEST_RIDE_PHASE: Partial<Record<string, string>> = { boarding: '等待開動', running: '運轉中', unloading: '下乘中' };
import { Hud } from '../ui/Hud';
import { ParkWorld } from '../world/ParkWorld';
import type { RideAlert } from '../world/RideAlertView';
import { accessTiles } from '../build/footprint';
import { RidePoses } from '../world/RidePoses';
import { SkinThumbnails } from '../world/SkinThumbnails';
import { LandLabels, LandPanel } from '../ui/LandPanel';
import { Heatmap, type HeatLayer } from '../analysis/heatmap';
import { HeatmapPanel } from '../ui/HeatmapPanel';
import type { ChunkDisplay } from '../world/LandView';
import { comfortBonus, DEFAULT_SKIN, RIDE_UPGRADES, skinDef } from '../rides/rideUpgrades';

/**
 * 遊戲主體：串接地圖資料、渲染、鏡頭、輸入與 UI。
 * 主迴圈在頁面隱藏時完全停止，回到前景時恢復。
 */
export class Game implements SaveHost {
  readonly park: ParkLayout;
  /** M08-C：土地擁有狀態（存檔目標的一部分） */
  get land() {
    return this.park.land;
  }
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
  /** M05：遊戲時鐘、統一財務、每日營運循環 */
  readonly clock = new GameClock();
  readonly finance: Finance;
  readonly ops: ParkOps;
  readonly opsPanel: OpsPanel;
  /** M07-A：員工管理 */
  readonly staffPanel: StaffPanel;
  /** M08-C：土地管理模式、面板與地塊標籤 */
  readonly landPanel: LandPanel;
  private readonly landLabels: LandLabels;
  private landModeOn = false;
  private landSel: number | null = null;
  // —— M11：熱力圖（統計在 ParkOps 的固定步長中取樣；視圖只在資料版本改變時更新，最多每 0.5 秒一次） ——
  readonly heat: Heatmap;
  readonly heatPanel: HeatmapPanel;
  private heatLayer: HeatLayer = 'density';
  private heatRev = -1;
  /** 上次更新熱力圖貼圖的現實時間（毫秒） */
  private heatAt = -Infinity;
  private heatScale = 1;
  private landHover = -1;
  /** 進入土地管理前的鏡頭（離開時恢復） */
  private landReturnPose: { targetX: number; targetZ: number; zoom: number } | null = null;
  /** M10：搭乘視角鏡頭、操作列與進入前的俯視鏡頭姿態（離開時還原） */
  readonly rideView = new RideView();
  private rideViewBar!: RideViewBar;
  private rideViewReturn: CameraPose | null = null;
  private rideViewInfoTimer = 0;
  private readonly rideViewFrame = newFrame();
  private selectedStaff: number | null = null;
  /** M06-B：存檔、主選單與自動存檔 */
  readonly saves: SaveFlow;
  private loadingSave = false;
  private readonly ridePoses: RidePoses;
  /** M08-B：外觀預覽縮圖（以實際模型原型渲染） */
  readonly thumbs: SkinThumbnails;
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
    this.world = new ParkWorld(this.park, GUEST_VIEW_CAPACITY, STAFF_RULES.maxStaff);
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
      openOps: () => {
        this.setLandMode(false);
        if (this.opsPanel.isOpen && this.opsPanel.activeTab === 'ops') this.opsPanel.close();
        else {
          this.staffPanel.close();
          this.opsPanel.show('ops');
        }
      },
      startDay: () => this.startDay(),
      setSpeed: (sp) => this.setSpeed(sp),
      showReport: () => this.opsPanel.show('report', this.ops.lastReport?.day ?? null),
      openSave: () => {
        if (!this.saves.panel.isOpen) {
          this.opsPanel.close();
          this.staffPanel.close();
        }
        this.saves.panel.toggle();
      },
      openStaff: () => this.toggleStaffPanel(),
      toggleLand: () => this.setLandMode(!this.landMode),
      toggleHeat: () => this.setHeatmap(!this.heatPanel.open),
    });

    // —— 建造系統（資料 → 道路網 → 互動 → 視圖／UI）；所有資金變動經由 Finance 記帳 ——
    this.finance = new Finance(this.state, this.clock);
    this.buildings = new ParkBuildings(map, this.park.entrance, this.finance);
    this.network = new RoadNetwork(map, this.park.entrance, this.buildings);
    this.build = new BuildController(this.buildings);
    this.buildUi = new BuildUi(this.hud, this.build, this.buildings, this.network, () => this.state.money);
    // —— 遊客（沿用同一份道路資料尋路） ——
    this.guests = new GuestManager(this.buildings, this.network, this.park.entrance, GUEST_CONFIG, (Date.now() & 0x7fffffff) || 1);
    // M09-C：正式遊戲啟用群組遊客（單人、情侶、朋友、家庭）
    this.guests.setGroupRules(GROUP_RULES);
    this.ridePoses = new RidePoses(map, this.guests.rides, this.guests.services);
    // M08-B：設施外觀由 RideSystem 資料決定（視圖只讀取並替換模型實例）
    this.world.buildings.setSkinSource((id) => this.guests.rides.get(id)?.skin ?? DEFAULT_SKIN);
    this.world.buildings.setQueueSource(() => this.guests.rides.queueLines());
    this.thumbs = new SkinThumbnails(
      (model, skin) => this.world.buildings.prototype(model, skin),
      () => this.world.buildings.themesReady,
    );
    this.thumbs.subscribe(() => this.buildUi.refreshContext());
    this.ops = new ParkOps(this.clock, this.state, this.finance, this.guests);
    this.ops.attachLand(this.park.land);
    this.heat = new Heatmap(map);
    this.ops.attachHeatmap(this.heat);
    if (BENCH_GUESTS > 0) this.ops.setStressOverride(BENCH_GUESTS);
    // M10：新建遊樂設施依歷史最高園區等級解鎖（聲望下降不收回；已建設施不受影響）
    this.buildings.setUnlockGate((def) => {
      const need = unlockLevel(def);
      return this.ops.reputation.maxLevel >= need ? null : `需要園區 Lv.${need}「${levelDef(need).name}」才能建造`;
    });
    this.opsPanel = new OpsPanel(this.hud.root, this.opsSource());
    this.staffPanel = new StaffPanel(this.hud.root, this.staffSource());
    this.ops.subscribe(() => this.onOpsChanged());
    this.guests.onCountChange((n) => this.state.setGuests(n));
    this.guests.subscribe((e) => {
      if (e.type === 'despawn' && e.guest.id === this.selectedGuest) this.selectGuest(null);
      // M10：測試結果保存於存檔（通過後才接待遊客）
      if (e.type === 'coaster-tested') {
        this.saves.changed();
        this.buildUi.refreshContext();
      }
    });
    this.buildUi.setGuestSource({
      parkHint: () => this.parkHint(),
      selected: () => this.guestInfo(),
      clearSelection: () => this.selectGuest(null),
      selectGuest: (id) => this.selectGuest(id),
    });
    this.buildUi.setCleaningSource({
      bin: (id) => this.binInfo(id),
      room: (id) => this.roomInfo(id),
      selectedStaff: () => this.staffInfo(),
      clearStaff: () => this.selectStaff(null),
      openStaffPanel: () => {
        this.opsPanel.close();
        this.staffPanel.show();
      },
    });
    this.buildUi.setServiceSource({
      info: (id) => this.serviceInfo(id),
      setOpen: (id, open) => {
        if (!this.guests.setServiceOpen(id, open)) return;
        this.saves.changed();
        const name = this.buildings.get(id)?.def.name ?? '設施';
        this.build.announce(open ? `${name}已開放營運` : `${name}已停止營運：排隊與未完成的服務取消（不收費）`, open ? 'ok' : 'info');
        this.buildUi.refreshContext();
      },
      setPrice: (id, price) => {
        const p = this.ops.setServicePrice(id, price);
        if (p !== null) {
          this.saves.changed();
          const name = this.buildings.get(id)?.def.name ?? '商店';
          this.build.announce(`${name}售價 ${fmtMoney(p)}（之後排隊的遊客適用）`, 'ok');
        }
        return p;
      },
    });
    this.buildUi.setRideSource({
      info: (id) => this.rideInfo(id),
      setOpen: (id, open) => {
        if (!this.guests.setRideOpen(id, open)) return;
        this.saves.changed();
        const name = this.buildings.get(id)?.def.name ?? '設施';
        this.build.announce(open ? `${name}已開放營運` : `${name}已停止營運：不接受新遊客，搭乘中遊客完成本輪後離開`, open ? 'ok' : 'info');
        this.buildUi.refreshContext();
      },
      setPrice: (id, price) => {
        const p = this.ops.setRidePrice(id, price);
        if (p !== null) {
          this.saves.changed();
          const name = this.buildings.get(id)?.def.name ?? '設施';
          this.build.announce(`${name}票價 ${fmtMoney(p)}（之後排隊的遊客適用）`, 'ok');
        }
        return p;
      },
      requestMaintenance: (id, on) => {
        const r = this.guests.rides.requestMaintenance(id, on);
        const name = this.buildings.get(id)?.def.name ?? '設施';
        if (r.ok) {
          this.saves.changed();
          const mech = this.guests.staff.countOf('mechanic');
          this.build.announce(
            on ? `已安排${name}保養${mech ? '：維修技師會優先前往（已故障的設施除外）' : '（需要聘僱維修技師）'}` : `已取消${name}的保養安排`,
            on && !mech ? 'info' : 'ok',
          );
        } else this.build.announce(`✗ ${r.reason ?? '無法安排保養'}`, 'error');
        this.buildUi.refreshContext();
      },
      // —— M08-B：升級與外觀（條件檢查與扣款都在 ParkOps） ——
      upgradeInfo: (id, track) => this.ops.upgradeInfo(id, track),
      upgrade: (id, track, expectTier) => {
        const r = this.ops.upgradeRide(id, track, expectTier);
        const name = this.buildings.get(id)?.def.name ?? '設施';
        if (r.ok) {
          this.saves.changed();
          this.build.announce(`${name}「${RIDE_UPGRADES[track].name}」升級到第 ${r.tier} 階（−${fmtMoney(r.cost ?? 0)}）`, 'ok');
        } else this.build.announce(`✗ ${r.reason ?? '無法升級'}`, 'error');
        this.buildUi.refreshContext();
      },
      skinInfo: (id) => this.ops.skinInfo(id),
      applySkin: (id, skin) => {
        const r = this.ops.applySkin(id, skin);
        const name = this.buildings.get(id)?.def.name ?? '設施';
        if (r.ok) {
          this.saves.changed();
          this.build.announce(
            r.bought ? `已購買${name}「${skinDef(skin).name}」外觀（−${fmtMoney(r.cost ?? 0)}）` : `${name}已切換為「${skinDef(skin).name}」外觀（免費）`,
            'ok',
          );
        } else this.build.announce(`✗ ${r.reason ?? '無法更換外觀'}`, 'error');
        this.buildUi.refreshContext();
      },
      thumb: (model, skin) => this.thumbs.get(model, skin),
      testCoaster: (id) => void this.testCoaster(id),
      rideView: (id) => this.enterRideView(id),
      // —— M11：專用排隊道與發車設定 ——
      startQueue: (id) => this.build.startQueue(id),
      clearQueue: (id) => {
        const r = this.guests.clearQueue(id);
        const name = this.buildings.get(id)?.def.name ?? '設施';
        if (r.ok) this.build.announce(`已清除${name}的排隊道（${r.removed} 格，退回 ${fmtMoney(r.refund)}），改回簡易排隊`, 'ok');
        else this.build.announce(`✗ ${r.reason ?? '無法清除排隊道'}`, 'error');
        this.buildUi.refreshContext();
      },
      setDispatch: (id, d) => {
        if (!this.guests.rides.setDispatch(id, d)) return;
        this.saves.changed();
        this.buildUi.refreshContext();
      },
    });
    this.build.setQueuePlanner({ plan: (id, to) => this.guests.planQueue(id, to), extend: (id, to) => this.guests.extendQueue(id, to) });

    this.buildings.subscribe((e) => {
      this.network.recompute();
      this.world.buildings.sync(this.buildings, this.network);
      this.guests.worldChanged();
      if (e.type !== 'reset') this.saves.changed();
    });
    this.build.subscribe(() => {
      // 建造工具與土地管理模式互斥：開始建造時離開土地管理
      if (this.landModeOn && this.build.state.kind !== 'none') this.setLandMode(false);
      this.onBuildChanged();
    });
    this.landLabels = new LandLabels(this.hud.root, this.park.land.count);
    this.hud.root.prepend(this.landLabels.root);
    this.heatPanel = new HeatmapPanel(this.hud.root, {
      layer: () => this.heatLayer,
      setLayer: (l) => {
        this.heatLayer = l;
        this.heatRev = -1;
        this.heatAt = -Infinity;
        this.updateHeat();
      },
      legend: () => ({ scale: this.heatScale, samples: this.heat.sampleCount }),
      close: () => this.setHeatmap(false),
    });
    this.landPanel = new LandPanel(this.hud.root, {
      summary: () => this.ops.landSummary(),
      info: (id) => this.ops.landInfo(id),
      selected: () => this.landSel,
      select: (id) => this.selectChunk(id ?? -1),
      buy: (id, expect) => this.buyLand(id, expect),
      close: () => this.setLandMode(false),
    });
    this.rideViewBar = new RideViewBar(this.hud.root, {
      setMode: (m) => this.setRideViewMode(m),
      setReduceMotion: (on) => this.settings.set('reduceMotion', on),
      exit: () => this.exitRideView(),
    });
    let lastMoney = -1;
    this.state.subscribe((s) => {
      this.hud.setStatus(s);
      // 資金變化會影響可負擔項目與預覽；遊客數變化不需重繪建造介面
      if (s.money !== lastMoney) {
        lastMoney = s.money;
        this.build.refresh();
        this.refreshLand();
      }
    });
    this.bindBuildKeys();

    this.settings.subscribe((s, changed) => {
      if (changed === null || changed === 'quality') this.render.setQuality(s.quality);
      if (changed === null || changed === 'showGrid') this.world.grid.visible = s.showGrid;
      if (changed === null || changed === 'reduceMotion') {
        this.rideView.reduceMotion = s.reduceMotion;
        this.rideViewBar?.setState(this.rideView.mode, s.reduceMotion);
      }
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

    // 主選單與對話框在 HUD 之上（覆蓋整個畫面，場景不會收到點擊）；存檔面板屬於 HUD
    this.saves = new SaveFlow(this, container, this.hud.root);
    this.saves.panel.onToggle = () => this.saves.update();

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

  /** 只保留擁有土地上的地格（一般模式的選取與游標高亮） */
  private ownedTile(tile: TileCoord | null): TileCoord | null {
    return tile && this.park.map.isOwned(tile.x, tile.z) ? tile : null;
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
    // M10：搭乘視角中不選取場景物件（只能經操作列離開）
    if (this.rideView.active) return;
    // 觸控沒有游標：清除先前滑鼠留下的游標位置，避免舊的 hover 覆蓋觸控選擇的位置（觸控螢幕筆電、平板＋觸控板）
    if (pointerType === 'touch') this.hoverNdc = null;
    const tile = this.pick(ndc);
    // M08-C：土地管理模式只選取地塊，不建造、不選取遊客或設施
    if (this.landMode) {
      this.selectChunk(tile ? this.park.land.chunkAt(tile.x, tile.z) : -1);
      return;
    }
    if (this.build.tap(tile, pointerType)) return;
    // 遊客（以螢幕距離判斷，觸控半徑較大）
    const rect = this.render.canvas.getBoundingClientRect();
    const cx = rect.left + ((ndc.x + 1) / 2) * rect.width;
    const cy = rect.top + ((1 - ndc.y) / 2) * rect.height;
    const radius = pointerType === 'touch' ? 30 : 20;
    const sid = this.world.staff.pick(cx, cy, rect, this.rig.camera, radius);
    if (sid !== null) {
      this.selectStaff(sid);
      return;
    }
    if (this.selectedStaff !== null) this.selectStaff(null, false);
    const gid = this.world.guests.pick(cx, cy, rect, this.rig.camera, radius);
    if (gid !== null) {
      this.selectGuest(gid);
      return;
    }
    if (this.selectedGuest !== null) this.selectGuest(null, false);
    // 先以射線選取設施模型，再以地格占用判斷（道路、低矮設施）
    this.raycaster.setFromCamera(ndc, this.rig.camera);
    const id = this.world.buildings.pick(this.raycaster) ?? (tile ? this.buildings.occupantAt(tile.x, tile.z)?.id : undefined);
    if (id !== undefined && id !== null) {
      // M11：排隊道屬於遊樂設施：開啟設施的「排隊」分頁
      const q = this.buildings.get(id)?.def.role === 'queue' && tile ? this.guests.queueOwnerAt(tile.x, tile.z) : null;
      if (q) {
        this.build.inspect(q.placement.id);
        this.buildUi.openQueueTab(q.placement.id);
      } else this.build.inspect(id);
      this.select(tile);
      return;
    }
    if (this.build.state.kind === 'inspect') this.build.cancel();
    // 未擁有的土地屬於園區外，不選取地格
    this.select(this.ownedTile(tile));
    // 點選園區入口：開啟營運面板設定門票
    if (tile && this.park.map.get(tile.x, tile.z)?.kind === 'entrance') this.opsPanel.show('ops');
  }

  /** M07-A：選取／取消選取清潔人員（營業中才在場景中） */
  selectStaff(id: number | null, render = true): void {
    const s = id !== null ? this.guests.staff.get(id) : undefined;
    if (!s || !s.onDuty) id = null;
    this.selectedStaff = id;
    if (id !== null) {
      this.selectedGuest = null;
      if (this.build.state.kind === 'inspect') this.build.cancel();
      this.selected = null;
      this.world.selection.set(null);
      this.buildUi.setSelectedTile(null);
    } else if (render) this.buildUi.refreshContext();
  }

  get selectedStaffId(): number | null {
    return this.selectedStaff;
  }

  /** 選取／取消選取遊客；選取遊客時清除地格與設施選取 */
  selectGuest(id: number | null, render = true): void {
    if (id !== null && !this.guests.get(id)) id = null;
    this.selectedGuest = id;
    if (id !== null) {
      this.selectedStaff = null;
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
      price: r.price,
      reference: r.spec.price,
      runCost: r.spec.runCost,
      share: acceptShare(r.price, r.spec.price, ECONOMY.toleranceMin, ECONOMY.toleranceMax),
      today: this.ops.rideToday(id) ?? { riders: 0, runs: 0, revenue: 0, cost: 0, net: 0, load: null },
      queue: r.queue.length,
      queueMax: rs.queueCapacity(r),
      riders: rs.riders(r),
      capacity: r.spec.capacity,
      remaining: rs.remaining(r),
      served: r.served,
      revenue: r.revenue,
      connected: r.connected,
      lock: this.guests.lockReason(id),
      // M07-B：耐久度、故障與保養
      durability: r.durability,
      condition: CONDITION_LABELS[conditionOf(r.durability, r.broken)],
      conditionKey: conditionOf(r.durability, r.broken),
      broken: r.broken,
      maintRequested: r.maintRequested,
      cost: rs.serviceCost(r),
      service: r.service ? { staffId: r.service.staffId, stage: r.service.stage, work: r.service.work === 'repair' || r.broken ? 'repair' : 'maint', progress: rs.serviceProgress(r) } : null,
      assigned: this.guests.staff.reservedBy(`ride:${id}`),
      mechanics: this.guests.staff.countOf('mechanic'),
      autoAt: DURABILITY_RULES.recommendAt,
      brokenAt: DURABILITY_RULES.brokenAt,
      wear: r.spec.wear,
      // M08-B
      baseDuration: r.base.duration,
      duration: r.spec.duration,
      baseWear: r.base.wear,
      comfort: comfortBonus(r.upgrades),
      tiers: { ...r.upgrades },
      skinName: skinDef(r.skin).name,
      model: r.placement.def.model,
      upgradeSpent: r.upgradeSpent,
      skinSpent: r.skinSpent,
      // M09-A
      experience: rideExperience({ defId: r.placement.def.id, measured: rs.ratings(r) })!,
      // M10
      coaster: coasterInfo(r),
      // M11
      queuePath: {
        mode: rs.queueMode(r),
        tiles: r.queueLine.length,
        internal: r.queueLine.length ? rs.internalSlots(r) : r.spec.queueMax,
        capacity: rs.queueCapacity(r),
        raw: (r.queueLine.length ? rs.internalSlots(r) : r.spec.queueMax) + r.queueLine.length * QUEUE_PATH_RULES.perTile,
        parkCap: this.ops.capacity,
        issue: r.queueIssue,
        onPath: rs.queuePathGuests(r),
        refund: r.queueLine.reduce((sum, c) => {
          const q = this.buildings.occupantAt(c.x, c.z);
          return sum + (q && q.def.id === QUEUE_PATH_RULES.defId ? this.buildings.refundFor(q) : 0);
        }, 0),
        busy: r.queue.length || rs.queuePathGuests(r) ? '隊伍中有遊客，請先停止營運並等待隊伍清空' : null,
      },
      queueToday: this.ops.rideToday(id)?.queue ?? { seats: 0, waitAvg: null, waitMax: 0, abandons: 0 },
      dispatch: { minLoad: (r.pendingDispatch ?? r.dispatch).minLoad, maxWait: (r.pendingDispatch ?? r.dispatch).maxWait, pending: !!r.pendingDispatch },
    };
  }

  /** M10：雲霄飛車資訊（設施面板與除錯介面共用） */
  coasterInfo(id: number) {
    const r = this.guests.rides.get(id);
    if (!r?.coaster) return null;
    return { ...coasterInfo(r)!, tested: r.coaster.tested, result: r.coaster.result, ratings: this.guests.rides.ratings(r), phase: r.phase, anim: r.anim, length: r.coaster.lap.s[r.coaster.lap.s.length - 1] ?? 0 };
  }

  /**
   * M10：進入雲霄飛車搭乘視角（第一人稱／第三人稱）。只切換渲染用的鏡頭，不建立遊客、不產生交易；
   * 記住原本的俯視鏡頭，離開時原樣還原。建造工具、土地模式與面板會先關閉。
   */
  enterRideView(id: number): boolean {
    const r = this.guests.rides.get(id);
    if (!r?.coaster) return false;
    if (this.landModeOn) this.setLandMode(false);
    if (!this.rideView.active) this.rideViewReturn = { ...this.rig.state };
    if (this.build.state.kind !== 'none') this.build.cancel();
    this.buildUi.closeTray();
    this.opsPanel.close();
    this.staffPanel.close();
    this.saves.panel.close();
    this.selectGuest(null);
    this.selectStaff(null);
    this.input.reset();
    this.rideView.enter(id);
    this.rideView.reduceMotion = this.settings.value.reduceMotion;
    this.rideView.resize(this.container.clientWidth, this.container.clientHeight);
    this.container.classList.add('ride-view');
    this.rideViewBar.show(r.placement.def.name);
    this.rideViewBar.setState(this.rideView.mode, this.rideView.reduceMotion);
    this.rideViewInfoTimer = 1;
    this.world.hover.set(null);
    return true;
  }

  /** 離開搭乘視角並還原原本的鏡頭（reason：設施被移除等自動離開的說明） */
  exitRideView(reason?: string): void {
    if (!this.rideView.active) return;
    this.rideView.exit();
    this.container.classList.remove('ride-view');
    this.rideViewBar.hide();
    if (this.rideViewReturn) this.rig.setPose(this.rideViewReturn);
    this.rideViewReturn = null;
    this.input.reset();
    this.hoverDirty = true;
    if (reason) this.build.announce(reason, 'info');
  }

  setRideViewMode(mode: RideViewMode): void {
    this.rideView.setMode(mode);
    this.rideViewBar.setState(mode, this.rideView.reduceMotion);
  }

  /** 搭乘視角操作列的列車狀態、速度與高度（約每 0.2 秒更新） */
  private updateRideViewInfo(): void {
    const r = this.rideView.target !== null ? this.guests.rides.get(this.rideView.target) : undefined;
    if (!r?.coaster) return;
    const lap = r.phase === 'testing' ? buildCoaster(r.coaster.bp).lap : r.coaster.lap;
    const moving = r.phase === 'running' || r.phase === 'testing';
    const v = moving ? profileV(lap, r.timer) * M_PER_TILE * 3.6 : 0;
    const path = buildCoaster(r.coaster.bp).path;
    const h = Math.max(0, frameAt(path, r.anim, this.rideViewFrame).y) * M_PER_TILE;
    this.rideViewBar.setInfo(`${trainStatus(r)}・時速 ${Math.round(v)} 公里・高度 ${h.toFixed(1)} 公尺`);
  }

  /** M10：開始雲霄飛車測試運轉（空車，不收費）；失敗時顯示第一個原因 */
  testCoaster(id: number): { ok: boolean; reason?: string; issues?: string[] } {
    const res = this.guests.testCoaster(id);
    const name = this.buildings.get(id)?.def.name ?? '雲霄飛車';
    if (res.ok) this.build.announce(`${name}開始空車測試運轉（不收費、不載客）`, 'ok');
    else this.build.announce(`✗ ${name}無法通過測試：${res.reason ?? '未知原因'}`, 'error');
    this.saves.changed();
    this.buildUi.refreshContext();
    return res;
  }

  /** M09-C：遊客面板的群組資訊 */
  private groupInfo(g: Guest): GuestGroupInfo {
    const grp = this.guests.group(g.groupId);
    if (!grp) return { id: null, type: g.groupType, typeLabel: GROUP_TYPE_LABELS[g.groupType], size: 1, state: null, activity: null, waitingFor: [], members: [] };
    const members = grp.members.map((id) => this.guests.get(id)).filter((m): m is Guest => !!m);
    // 等待中的成員：自己正在等同伴時，列出仍在設施內或路上的成員
    const waitingFor = g.state === 'group-wait' ? members.filter((m) => m !== g && m.state !== 'group-wait').map((m) => m.id) : [];
    return {
      id: grp.id,
      type: grp.type,
      typeLabel: GROUP_TYPE_LABELS[grp.type],
      size: members.length,
      state: GROUP_STATE_LABELS[grp.state],
      activity: grp.departing ? null : grp.activity,
      waitingFor,
      members: members.map((m) => ({ id: m.id, age: AGE_LABELS[m.age], leader: m.id === grp.leader, self: m === g })),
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
      } else if (g.state === 'boarding') ride = `${name}・已付款，前往座位`;
      else if (g.state === 'riding') ride = `${name}・搭乘中（${GUEST_RIDE_PHASE[this.guests.rides.status(r)] ?? '等待開動'}）`;
      else if (g.state === 'exiting-ride') ride = `${name}・離開設施`;
    }
    const sv = g.svcId !== null ? this.guests.services.get(g.svcId) : undefined;
    if (sv) {
      const name = sv.placement.def.name;
      if (g.svcPhase === 'queue') {
        const k = sv.queue.indexOf(g);
        ride = `${name}・排隊第 ${k + 1} 位（共 ${sv.queue.length} 人），已等候 ${Math.floor(g.svcTime)} 秒`;
      } else if (g.svcPhase === 'to-slot') ride = `${name}・前往${sv.spec.kind === 'bench' ? '座位' : '櫃台'}`;
      else ride = `${name}・${sv.spec.action}中`;
    }
    return {
      id: g.id,
      state: GUEST_STATE_LABELS[g.state],
      target,
      visited: g.visited.length,
      goal: g.visitGoal,
      note,
      money: g.money,
      ridesTaken: g.ridesTaken,
      ride,
      needs: NEED_KEYS.map((k) => ({ key: k, label: NEED_LABELS[k], value: g.needs[k] })),
      satisfaction: g.satisfaction,
      thoughts: [...g.thoughts].reverse().map((t) => ({ text: t.text, tone: t.tone })),
      profile: {
        key: g.traits.profile,
        label: GUEST_PROFILES[g.traits.profile].label,
        ideal: g.traits.idealIntensity,
        max: g.traits.maxIntensity,
        tolerance: g.traits.nauseaTolerance,
      },
      nausea: g.nausea,
      nauseaKey: nauseaLevel(g.nausea),
      nauseaLabel: NAUSEA_LEVEL_LABELS[nauseaLevel(g.nausea)],
      reason: g.choiceReason,
      age: { key: g.age, label: AGE_LABELS[g.age] },
      group: this.groupInfo(g),
      experience: (() => {
        for (let i = g.thoughts.length - 1; i >= 0; i--) if (EXPERIENCE_THOUGHT.test(g.thoughts[i].key)) return { text: g.thoughts[i].text, tone: g.thoughts[i].tone };
        return null;
      })(),
    };
  }

  private serviceInfo(id: number): ServiceInfo | null {
    const ss = this.guests.services;
    const s = ss.get(id);
    if (!s) return null;
    const st = ss.status(s);
    const sp = s.spec;
    const today = this.ops.serviceToday(id);
    return {
      kind: sp.kind,
      open: s.open,
      status: SERVICE_STATUS_LABELS[st],
      statusKey: st,
      item: sp.item,
      effect: `${NEED_LABELS[sp.need]} +${sp.restore}`,
      duration: sp.duration,
      price: s.price,
      reference: sp.price,
      unitCost: sp.unitCost,
      share: sp.price > 0 ? acceptShare(s.price, sp.price, ECONOMY.toleranceMin, ECONOMY.toleranceMax) : 1,
      queue: s.queue.length,
      queueMax: sp.queueMax,
      users: ss.users(s),
      capacity: sp.capacity,
      today: today ? { uses: today.uses, revenue: today.revenue, cost: today.cost, net: today.net } : { uses: 0, revenue: 0, cost: 0, net: 0 },
      connected: s.connected,
      lock: this.guests.lockReason(id),
      clean: sp.kind === 'restroom' ? s.clean : null,
      cleanBy: sp.kind === 'restroom' ? this.guests.staff.reservedBy(`restroom:${id}`) : null,
    };
  }

  // —— M07-A：員工與清潔 ——

  /** 員工目前工作的說明（例：清空垃圾桶 #12） */
  private taskText(s: Staff): string | null {
    const t = s.task;
    if (!t) return null;
    if (t.kind === 'litter') {
      const c = this.park.map.coord(t.tile);
      return `${TASK_LABELS.litter}（${c.x}, ${c.z}）`;
    }
    const name = this.buildings.get(t.targetId)?.def.name ?? '設施';
    if (t.kind === 'ride') {
      // M07-B：維修／保養目標與進度
      const r = this.guests.rides.get(t.targetId);
      const sv = this.guests.staff.serviceState(s);
      const work = r?.broken || r?.service?.work === 'repair' ? '維修' : '保養';
      const stage = !sv || sv.stage === 'walking' ? '前往' : sv.stage === 'hold' ? '等待乘客下乘' : `${work}中 ${Math.round((sv.progress ?? 0) * 100)}%`;
      return `${work}：${name} #${t.targetId}（${stage}）`;
    }
    return `${TASK_LABELS[t.kind]}：${name} #${t.targetId}`;
  }

  private staffStateLabel(s: Staff): string {
    return s.onDuty ? STAFF_STATE_LABELS[s.state] : this.ops.phase === 'settlement' ? '已下班' : '待命（開園時出勤）';
  }

  private roomName(id: number): string {
    const r = this.buildings.get(id);
    return r ? `${r.def.name} #${id}` : `休息室 #${id}`;
  }

  private staffInfo(): StaffInfo | null {
    const s = this.selectedStaff !== null ? this.guests.staff.get(this.selectedStaff) : undefined;
    if (!s || !s.onDuty) return null;
    return {
      id: s.id,
      kind: STAFF_KINDS[s.kind].label,
      state: this.staffStateLabel(s),
      task: this.taskText(s),
      room: this.roomName(s.roomId),
      jobsToday: s.jobsToday,
      jobsTotal: s.jobsTotal,
      wage: s.wage,
      stranded: s.stranded,
      working: s.state === 'cleaning' || s.state === 'emptying-bin' || s.state === 'cleaning-restroom' || s.state === 'servicing',
      kindKey: s.kind,
    };
  }

  private binInfo(id: number): BinInfo | null {
    const b = this.guests.cleaning.bin(id);
    if (!b) return null;
    return { fill: b.fill, capacity: this.guests.cleaning.capacity, connected: b.connected, reservedBy: this.guests.staff.reservedBy(`bin:${id}`) };
  }

  private roomInfo(id: number): StaffRoomInfo | null {
    const p = this.buildings.get(id);
    if (!p || p.def.role !== 'staff-room') return null;
    const members = [...this.guests.staff.all].filter((m) => m.roomId === id).map((m) => ({ id: m.id, state: this.staffStateLabel(m) }));
    return { members, capacity: STAFF_RULES.roomCapacity, connected: this.network.isFacilityConnected(p), lock: this.guests.staff.removeLockReason(p) };
  }

  // —— M08-C 土地管理 ——

  get landMode(): boolean {
    return this.landModeOn;
  }

  get landSelection(): number | null {
    return this.landSel;
  }

  /** 進入／離開土地管理模式：進入時取消建造與選取、顯示整個最大地圖；離開時恢復一般建造／園區操作 */
  setLandMode(on: boolean): void {
    if (on === this.landModeOn) return;
    if (on) this.exitRideView();
    this.landModeOn = on;
    if (on) {
      if (this.build.state.kind !== 'none') this.build.cancel();
      this.buildUi.closeTray();
      this.opsPanel.close();
      this.staffPanel.close();
      this.saves.panel.close();
      this.selectGuest(null);
      this.selectStaff(null);
      this.select(null);
      this.landSel = null;
      this.landHover = -1;
      this.landPanel.show();
    } else {
      this.landPanel.hide();
      this.landSel = null;
    }
    this.container.classList.toggle('land-mode', on);
    this.world.land.setMode(on);
    this.landLabels.visible = on;
    this.hud.setLandMode(on);
    this.applyCameraBounds();
    if (on) {
      // 顯示整個最大地圖（記住原本視角，離開時恢復）
      const p = this.rig.state;
      this.landReturnPose = { targetX: p.targetX, targetZ: p.targetZ, zoom: p.zoom };
      const m = this.park.map;
      const zoom = this.rig.limits.minZoom * 1.05;
      const c = this.landFocusTarget((m.minX + m.maxX) / 2, (m.minZ + m.maxZ) / 2, zoom);
      this.rig.focus(c.x, c.z, zoom);
    } else if (this.landReturnPose) {
      const p = this.landReturnPose;
      this.landReturnPose = null;
      const L = this.rig.limits;
      const clamp = (v: number, a: number | undefined, b: number | undefined) => Math.min(b ?? v, Math.max(a ?? v, v));
      this.rig.focus(clamp(p.targetX, L.panMinX, L.panMaxX), clamp(p.targetZ, L.panMinZ, L.panMaxZ), Math.max(p.zoom, L.minZoom));
    }
    this.refreshLand();
    this.hoverDirty = true;
  }

  /**
   * 土地模式的鏡頭焦點：讓地圖中心出現在未被土地面板遮住的區域中央
   * （桌面／手機橫向面板在右側 → 地圖往左；手機直向面板在下方 → 地圖往上）。
   */
  private landFocusTarget(cx: number, cz: number, zoom: number): { x: number; z: number } {
    const panel = this.landPanel.root.getBoundingClientRect();
    const view = this.render.canvas.getBoundingClientRect();
    if (!panel.width || !view.width) return { x: cx, z: cz };
    // 面板遮住的寬度／高度（只考慮貼齊右側或下方的面板）
    const right = panel.left > view.left + view.width / 2 ? view.right - panel.left : 0;
    const bottom = right === 0 && panel.top > view.top + view.height / 3 ? view.bottom - panel.top : 0;
    if (!right && !bottom) return { x: cx, z: cz };
    // 目前縮放下每世界單位的像素（正交投影：與縮放成正比）
    const yaw = this.rig.state.yaw;
    const rx = Math.cos(yaw);
    const rz = -Math.sin(yaw);
    const fx = -Math.sin(yaw);
    const fz = -Math.cos(yaw);
    const t = this.rig.state;
    const o = this.rig.worldToScreen(t.targetX, 0, t.targetZ);
    const pr = this.rig.worldToScreen(t.targetX + rx, 0, t.targetZ + rz);
    const pf = this.rig.worldToScreen(t.targetX + fx, 0, t.targetZ + fz);
    const k = zoom / t.zoom;
    const pxRight = Math.hypot(pr.x - o.x, pr.y - o.y) * k;
    const pxForward = Math.hypot(pf.x - o.x, pf.y - o.y) * k;
    if (!(pxRight > 0) || !(pxForward > 0)) return { x: cx, z: cz };
    // 地圖中心要向左移 right/2 像素 → 鏡頭焦點向畫面右方移；向上移 bottom/2 → 焦點向鏡頭方向（畫面下方）移
    const r = right / 2 / pxRight;
    const f = -bottom / 2 / pxForward;
    return { x: cx + r * rx + f * fx, z: cz + r * rz + f * fz };
  }

  /** 選取地塊（-1 或 null＝取消選取） */
  selectChunk(id: number): void {
    this.landSel = this.park.land.validId(id) ? id : null;
    this.landPanel.selectionChanged();
    this.refreshLand();
  }

  private buyLand(id: number, expect: number): void {
    const r = this.ops.buyLand(id, expect);
    const label = this.park.land.validId(id) ? this.park.land.label(id) : `#${id}`;
    if (r.ok) {
      this.saves.changed();
      this.build.announce(`已購買地塊 ${label}（−${fmtMoney(r.cost ?? 0)}），可以在新土地上建造`, 'ok');
    } else this.build.announce(`✗ ${r.reason ?? '無法購買土地'}`, 'error');
    this.landPanel.render(true);
    this.refreshLand();
  }

  /** 土地疊加層與標籤內容 */
  private refreshLand(): void {
    if (!this.landModeOn) return;
    const land = this.park.land;
    const states: ChunkDisplay[] = [];
    const labels: { status: string; title: string; detail: string; selected: boolean }[] = [];
    for (let i = 0; i < land.count; i++) {
      const info = this.ops.landInfo(i);
      let st: ChunkDisplay = 'locked';
      let detail = '需相鄰園區';
      if (!info) detail = '';
      else if (info.status === 'owned') {
        st = 'owned';
        detail = land.isInitial(i) ? '原有園區' : '已擁有';
      } else if (info.status === 'buyable') {
        const levelShort = info.minLevel !== null && info.level < info.minLevel;
        st = info.reason && (levelShort || info.money < info.price) ? 'blocked' : 'buyable';
        detail = `${fmtMoney(info.price)} · Lv.${info.minLevel}${levelShort ? ' 未達' : info.money < info.price ? ' 資金不足' : ''}`;
      } else if (land.tierFor(i) === null) detail = '已達上限';
      states.push(st);
      labels.push({ status: st, title: land.label(i), detail, selected: i === this.landSel });
    }
    this.world.land.setChunkStates(states, this.landSel ?? -1, this.landHover);
    this.landLabels.setContent(labels);
    this.landPanel.render();
  }

  /** 地塊標籤位置（每影格；只在土地管理模式） */
  /** M11：開啟／關閉熱力圖（只切換顯示，不影響模擬） */
  setHeatmap(on: boolean, layer?: HeatLayer): void {
    if (layer) this.heatLayer = layer;
    this.world.heatmap.visible = on;
    this.hud.setHeat(on);
    if (on) {
      this.heatRev = -1;
      this.heatAt = -Infinity;
      this.heatPanel.show();
      this.updateHeat();
    } else this.heatPanel.hide();
  }

  get heatState(): { on: boolean; layer: HeatLayer; scale: number; updates: number; revision: number; samples: number } {
    return { on: this.world.heatmap.visible, layer: this.heatLayer, scale: this.heatScale, updates: this.world.heatmap.updateCount, revision: this.heat.revision, samples: this.heat.sampleCount };
  }

  /** 熱力圖貼圖：資料版本改變且距上次更新 ≥ 0.5 現實秒時更新（不逐影格重建） */
  private updateHeat(): void {
    if (!this.world.heatmap.visible) return;
    const now = performance.now();
    if (this.heat.revision === this.heatRev || now - this.heatAt < 500) return;
    this.heatRev = this.heat.revision;
    this.heatAt = now;
    const { data, max } = this.heat.values(this.heatLayer);
    // 色階上限：排隊擁擠度固定 0–100%、垃圾固定 0–5 件；其餘依今日最大值（設最低值，避免少量資料被放大成全紅）
    const floor: Record<HeatLayer, number> = { density: 1, traffic: 20, queue: 1, clean: 5, needs: 0.5 };
    this.heatScale = this.heatLayer === 'queue' || this.heatLayer === 'clean' ? floor[this.heatLayer] : Math.max(floor[this.heatLayer], max);
    this.world.heatmap.update(data, this.heatScale);
    this.heatPanel.refresh();
  }

  private updateLandLabels(): void {
    const land = this.park.land;
    const m = this.park.map;
    const rect = this.render.canvas.getBoundingClientRect();
    const hostRect = this.hud.root.getBoundingClientRect();
    const pos: ({ x: number; y: number } | null)[] = [];
    for (let i = 0; i < land.count; i++) {
      const r = land.rect(i);
      const c = this.rig.worldToScreen(m.originX + (r.x0 + r.x1 + 1) / 2, 0.1, m.originZ + (r.z0 + r.z1 + 1) / 2);
      const x = rect.left + c.x - hostRect.left;
      const y = rect.top + c.y - hostRect.top;
      pos.push(x < -40 || y < -20 || x > rect.width + 40 || y > rect.height + 20 ? null : { x, y });
    }
    this.landLabels.setPositions(pos);
  }

  /** 鏡頭可移動範圍：一般模式為已擁有土地（外加 4 格），土地管理模式為整個最大地圖 */
  private applyCameraBounds(): void {
    const m = this.park.map;
    const r = this.landModeOn ? { x0: m.minX, z0: m.minZ, x1: m.maxX, z1: m.maxZ } : this.world.land.ownedRect();
    const span = Math.max(r.x1 - r.x0, r.z1 - r.z0);
    const pad = 4;
    this.rig.setBounds({ x0: r.x0 - pad, z0: r.z0 - pad, x1: r.x1 + pad, z1: r.z1 + pad }, Math.min(0.7, (0.7 * 32) / span));
  }

  /** 擁有狀態改變後：鏡頭範圍、陰影範圍、建造預覽與面板 */
  private onLandChanged(): void {
    this.applyCameraBounds();
    const r = this.world.land.ownedRect();
    const half = Math.max(r.x1 - r.x0, r.z1 - r.z0) / 2 + 8;
    this.render.lighting.setShadowRegion((r.x0 + r.x1) / 2, (r.z0 + r.z1) / 2, half);
    this.build.refresh();
    this.buildUi.refreshContext();
    this.refreshLand();
  }

  private toggleStaffPanel(): void {
    this.setLandMode(false);
    if (this.staffPanel.isOpen) this.staffPanel.close();
    else {
      this.opsPanel.close();
      this.saves.panel.close();
      this.staffPanel.show();
    }
  }

  private staffSource(): StaffPanelSource {
    const st = () => this.guests.staff;
    const after = (r: { ok: boolean; reason?: string }, ok: string) => {
      if (r.ok) {
        this.saves.changed();
        this.build.announce(ok, 'ok');
      } else this.build.announce(`✗ ${r.reason ?? '無法執行'}`, 'error');
      this.staffPanel.refresh(true);
      this.buildUi.refreshContext();
    };
    return {
      manageable: () => st().manageable,
      onDuty: () => st().onDuty,
      staff: () =>
        [...st().all].map((s) => ({
          id: s.id,
          kind: STAFF_KINDS[s.kind].label,
          kindKey: s.kind,
          state: this.staffStateLabel(s),
          stateKey: s.onDuty ? s.state : 'off',
          task: this.taskText(s),
          roomId: s.roomId,
          roomName: this.roomName(s.roomId),
          jobsToday: s.jobsToday,
          jobsTotal: s.jobsTotal,
          wage: s.wage,
          stranded: s.onDuty && s.stranded,
        })),
      rooms: () => st().rooms().map((r) => ({ id: r.id, name: r.def.name, members: st().members(r.id), capacity: STAFF_RULES.roomCapacity, connected: this.network.isFacilityConnected(r) })),
      wage: STAFF_KINDS.janitor.wage,
      mechanicWage: STAFF_KINDS.mechanic.wage,
      maxStaff: STAFF_RULES.maxStaff,
      roomCapacity: STAFF_RULES.roomCapacity,
      hireBlocked: () => st().hireBlocked(),
      pendingTasks: () => st().pendingTasks,
      pendingRepairs: () => st().pendingFor('mechanic'),
      hire: (kind = 'janitor') => {
        const r = st().hire(kind);
        const label = STAFF_KINDS[kind].label;
        after(r, r.ok && r.staff ? `已聘僱${label} #${r.staff.id}（${this.roomName(r.staff.roomId)}，每日薪資 ${fmtMoney(r.staff.wage)}）` : '');
      },
      fire: (id) => {
        const label = STAFF_KINDS[st().get(id)?.kind ?? 'janitor'].label;
        after(st().fire(id), `已解僱${label} #${id}`);
      },
      assign: (id, roomId) => after(st().assign(id, roomId), `${STAFF_KINDS[st().get(id)?.kind ?? 'janitor'].label} #${id} 分配到${this.roomName(roomId)}`),
      focus: (id) => {
        this.staffPanel.close();
        this.selectStaff(id);
      },
    };
  }

  // —— M05：每日營運 ——

  /** 開始營業 */
  startDay(): void {
    if (this.ops.phase !== 'preparing') return;
    // 開園前必須先完成檢查點存檔；失敗時由玩家確認
    void this.saves.beforeOpen().then((ok) => {
      if (ok) this.openPark();
    });
  }

  private openPark(): void {
    if (!this.ops.open()) return;
    const warn = this.noRideWarning();
    if (warn) this.build.announce(`開始營業・${warn}`, 'info');
    else this.build.announce(`Day ${this.ops.day} 開始營業：遊客付門票 ${fmtMoney(this.ops.ticketPrice)} 入園`, 'ok');
  }

  setSpeed(sp: Speed): void {
    this.ops.setSpeed(sp);
  }

  /** 沒有開放且連通道路的遊樂設施時的提醒 */
  private noRideWarning(): string | null {
    const rides = [...this.guests.rides.all];
    if (rides.length === 0) return '尚未建造遊樂設施，遊客不會入園';
    if (!rides.some((r) => this.guests.rides.accepting(r))) return '沒有開放且連接道路的遊樂設施，遊客不會入園';
    return null;
  }

  private parkHint(): { text: string; tone: 'ok' | 'info' | 'warn' } | null {
    const o = this.ops;
    if (this.state.money < 0) return { text: '⚠ 資金為負數：無法建造，可繼續營運（請調整價格或減少營運成本）', tone: 'warn' };
    if (o.phase === 'preparing') return { text: `Day ${o.day} 準備中：建造設施、設定價格，按「開始營業」開園`, tone: 'info' };
    if (o.phase === 'open') {
      const warn = this.noRideWarning();
      if (warn) return { text: `⚠ ${warn}`, tone: 'warn' };
      if (o.speed !== 0 && this.guests.count >= this.guests.config.maxGuests) {
        return { text: `園區已滿（${this.guests.config.maxGuests} 人上限）：新的潛在遊客暫時無法入園，詳見「營運」`, tone: 'info' };
      }
      return { text: o.speed === 0 ? '已暫停：可建造與調整價格（營業中進度未存檔）' : '營業中・進度於結算後自動存檔・點選遊客或設施查看資訊', tone: 'ok' };
    }
    if (o.phase === 'closing') return { text: '18:00 閉園清場：停止入園與新的搭乘，遊客陸續離園（結算後自動存檔）', tone: 'info' };
    return { text: `Day ${o.day} 已結算：查看報表後按「下一日」`, tone: 'info' };
  }

  private lastPhase = this.clock.phase;

  private onOpsChanged(): void {
    if (this.loadingSave) return;
    this.refreshLand();
    const phase = this.ops.phase;
    if (phase !== this.lastPhase) {
      const prev = this.lastPhase;
      this.lastPhase = phase;
      if (phase === 'closing') this.build.announce('18:00 閉園：停止入園，遊客完成搭乘後離園', 'info');
      else if (phase === 'settlement') {
        const r = this.ops.lastReport;
        const up = r?.reputation?.unlocked ?? [];
        if (r && up.length) {
          // M08-A：園區升級通知（同時解鎖多級時顯示最高一級）
          const lv = up[up.length - 1]!;
          this.build.announce(`🎉 園區升級為 Lv.${lv} ${levelDef(lv).name}！聲望 ${r.reputation!.after.toFixed(1)}`, 'ok');
        } else if (r) this.build.announce(`Day ${r.day} 結算完成：營業利潤 ${r.operatingProfit < 0 ? '−' : '+'}${fmtMoney(Math.abs(r.operatingProfit))}${r.reputation ? `・聲望 ${r.reputation.delta >= 0 ? '+' : '−'}${Math.abs(r.reputation.delta).toFixed(1)}` : ''}`, r.operatingProfit < 0 ? 'info' : 'ok');
        this.opsPanel.show('report', r?.day ?? null);
        // 結算後自動存檔（不會重複結算：存檔記錄已結算的營業日）
        this.saves.checkpoint('settlement');
      } else if (phase === 'preparing' && prev === 'settlement') {
        this.opsPanel.close();
        this.build.announce(`Day ${this.ops.day} 準備中：可建造與調整價格`, 'info');
        this.saves.checkpoint('next-day');
      }
      this.saves.update();
    }
    this.updateClock();
    this.opsPanel.refresh();
    this.buildUi.refreshContext();
  }

  private updateClock(): void {
    const o = this.ops;
    this.hud.setClock({ day: o.day, minute: o.minute, phase: o.phase, speed: o.speed, profit: o.today.operatingProfit });
    const p = o.reputation.progress();
    this.hud.setReputation({ value: o.reputation.value, level: p.level, name: p.name });
  }

  private opsSource(): OpsSource {
    const game = this;
    const ops = () => this.ops;
    return {
      get phase() {
        return ops().phase;
      },
      get day() {
        return ops().day;
      },
      get minute() {
        return ops().minute;
      },
      get money() {
        return game.state.money;
      },
      get guestsInPark() {
        return game.guests.count;
      },
      get ticketPrice() {
        return ops().ticketPrice;
      },
      ticketReference: ECONOMY.ticketPrice,
      capacity: () => ({ value: ops().capacity, saved: ops().savedCapacity, block: ops().capacityBlock(), legacy: ops().legacyCapacity, stress: ops().stressCapacity }),
      setCapacity: (n) => {
        const r = ops().setCapacity(n);
        if (r.ok) this.saves.changed();
        return r;
      },
      priceMin: ECONOMY.priceMin,
      priceMax: ECONOMY.priceMax,
      maintenance: ECONOMY.dailyMaintenance,
      acceptShare: (p) => acceptShare(p, ECONOMY.ticketPrice, ECONOMY.toleranceMin, ECONOMY.toleranceMax),
      today: () => ops().today,
      todayGuests: () => ops().todayGuests,
      satisfaction: () => ({ rating: ops().rating, average: ops().parkSatisfaction, leaves: ops().todayLeaves, complaints: ops().complaints(3) }),
      warning: () => (ops().phase === 'settlement' ? null : this.noRideWarning()),
      cleaning: () => {
        const d = this.guests.cleanlinessDetail();
        // 清潔人員（維修技師另列於「設施維修」）
        const staff = [...this.guests.staff.all].filter((s) => s.kind === 'janitor');
        return {
          score: d.score,
          parts: { litter: d.litter, bins: d.bins, restrooms: d.restrooms },
          litter: this.guests.cleaning.litterCount,
          fullBins: this.guests.cleaning.fullBins,
          bins: [...this.guests.cleaning.allBins].length,
          pending: this.guests.staff.pendingTasks,
          staff: staff.length,
          working: staff.filter((s) => s.onDuty && s.task !== null).length,
          wages: ops().wagesToday,
          today: ops().cleaningToday,
        };
      },
      upkeep: () => {
        const staff = [...this.guests.staff.all].filter((s) => s.kind === 'mechanic');
        const rs = this.guests.rides;
        return {
          rides: [...rs.all]
            .sort((a, b) => a.id - b.id)
            .map((r) => {
              const key = conditionOf(r.durability, r.broken);
              const st = rs.status(r);
              return {
                id: r.id,
                name: r.placement.def.name,
                durability: r.durability,
                condition: CONDITION_LABELS[key],
                conditionKey: key,
                work: st === 'maintaining' || st === 'repairing' ? RIDE_STATUS_LABELS[st] : r.maintRequested ? '已安排保養' : null,
              };
            }),
          mechanics: staff.length,
          working: staff.filter((s) => s.onDuty && s.task !== null).length,
          pending: this.guests.staff.pendingFor('mechanic'),
          today: ops().upkeepToday,
        };
      },
      reputation: () => ({
        value: ops().reputation.value,
        progress: ops().reputation.progress(),
        attraction: ops().attractionToday,
        demand: ops().demandToday,
        rejectReasons: ops().rejectReasonsToday,
        history: ops().reputation.history.slice(-7),
        inPark: this.guests.count,
      }),
      profiles: () => {
        const inPark = { casual: 0, balanced: 0, thrill: 0 };
        let sick = 0;
        let resting = 0;
        for (const g of this.guests.all) {
          inPark[g.traits.profile]++;
          if (g.nausea < this.guests.nauseaRules.strongAt) continue;
          sick++;
          // 明顯不適中、正坐在長椅上依暈眩值延長休息的人數（「目前明顯不適」的一部分）
          if (g.restFrom >= 0 && g.svcPhase === 'using') resting++;
        }
        return { keys: PROFILE_KEYS, labels: PROFILE_KEYS.map((k) => GUEST_PROFILES[k].label), inPark, sick, resting, today: ops().profilesToday };
      },
      groups: () => {
        const zero = () => ({ solo: 0, couple: 0, friends: 0, family: 0 });
        const groupsNow = zero();
        const guestsNow = zero();
        let waitingNow = 0;
        for (const g of this.guests.all) {
          guestsNow[g.groupType]++;
          if (g.groupId === null) groupsNow.solo += g.groupType === 'solo' ? 1 : 0;
        }
        for (const grp of this.guests.groupList) {
          groupsNow[grp.type]++;
          if (grp.state === 'waiting' || grp.state === 'partial' || grp.state === 'regrouping') waitingNow++;
        }
        return { groupsNow, guestsNow, waitingNow, today: ops().groupsToday };
      },
      records: () => this.finance.entries,
      facilityName: (id) => {
        const p = this.buildings.get(id);
        return `${p?.def.name ?? '已拆除設施'} #${id}`;
      },
      history: () => ops().history,
      analysis: () => ops().analysis(),
      open: () => this.startDay(),
      setTicket: (p) => {
        const v = ops().setTicketPrice(p);
        this.saves.changed();
        this.build.announce(`門票 ${fmtMoney(v)}（之後入園的遊客適用）`, 'ok');
        return v;
      },
      nextDay: () => this.ops.nextDay(),
    };
  }

  private onBuildChanged(): void {
    const t = this.build.state;
    // 進入建造或設施檢視時取消遊客選取
    if (t.kind !== 'none' && this.selectedGuest !== null) this.selectedGuest = null;
    if (t.kind !== 'none' && this.selectedStaff !== null) this.selectedStaff = null;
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
      // 主選單或對話框開啟時不處理遊戲快捷鍵
      if (this.saves.modalOpen) return;
      if (e.code === 'Escape' && this.saves.panel.isOpen) {
        this.saves.panel.close();
        return;
      }
      if (this.rideView.active) {
        if (e.code === 'Escape') this.exitRideView();
        return;
      }
      if (this.landMode) {
        if (e.code === 'Escape') this.setLandMode(false);
        return;
      }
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

  /** 已繪製的影格數（測試用：確認只有一個主迴圈） */
  frameCount = 0;

  private readonly frame = (now: number) => {
    this.rafId = requestAnimationFrame(this.frame);
    this.frameCount++;
    // 實際經過時間用於效能統計；遊戲更新的 dt 上限 0.1 秒，避免卡頓後跳動過大
    const rawDt = this.lastTime < 0 ? 1 / 60 : (now - this.lastTime) / 1000;
    const dt = Math.min(0.1, rawDt);
    this.lastTime = now;
    this.elapsed += dt;

    this.input.update(dt);
    this.rig.update(dt);
    // 營運時鐘與遊客／設施模擬（固定步長 × 速度倍率，與 FPS 無關）→ 畫面插值
    // 主選單開啟時暫停模擬（場景仍顯示於背景）
    if (!this.saves.menuOpen) this.ops.advance(rawDt);
    const simDt = dt * this.ops.speed;
    const alpha = this.ops.alpha;
    this.world.buildings.animateRides(this.guests.rides.all, alpha);
    this.world.guests.update(this.guests.all, alpha, simDt, this.selectedGuest, this.ridePoses);
    this.world.staff.update(this.onDutyStaff(), alpha, simDt, this.selectedStaff);
    this.world.litter.update(this.guests.cleaning);
    this.world.alerts.update(this.rideAlerts(), simDt);
    this.updateClock();
    // 情境列與營運面板即時更新：選取中的遊客、營業中提示、選取中的遊樂設施營運資料
    const bt = this.build.state;
    const rideOpen = bt.kind === 'inspect' && !bt.confirmDemolish && (this.guests.rides.get(bt.id) !== undefined || this.guests.services.get(bt.id) !== undefined);
    const running = this.ops.phase === 'open' || this.ops.phase === 'closing';
    const cleanOpen = bt.kind === 'inspect' && !bt.confirmDemolish && (this.guests.cleaning.bin(bt.id) !== undefined || this.buildings.get(bt.id)?.def.role === 'staff-room');
    if (this.selectedGuest !== null || this.selectedStaff !== null || running || rideOpen || cleanOpen || this.opsPanel.isOpen || this.staffPanel.isOpen) {
      this.guestInfoTimer += dt;
      if (this.guestInfoTimer > 0.2) {
        this.guestInfoTimer = 0;
        if (this.selectedStaff !== null && !this.guests.staff.get(this.selectedStaff)?.onDuty) this.selectStaff(null, false);
        if (bt.kind === 'none' || rideOpen || cleanOpen) this.buildUi.refreshContext();
        this.opsPanel.refresh();
        this.staffPanel.refresh();
        this.saves.panel.refresh();
      }
    }
    // 鏡頭移動後，游標下方的地格可能改變
    if (this.rig.consumeChanged()) this.hoverDirty = true;
    if (this.hoverDirty && !this.rideView.active) {
      this.hoverDirty = false;
      const tile = this.hoverNdc ? this.pick(this.hoverNdc) : null;
      if (this.landMode) {
        this.world.hover.set(null);
        const h = tile ? this.park.land.chunkAt(tile.x, tile.z) : -1;
        if (h !== this.landHover) {
          this.landHover = h;
          this.refreshLand();
        }
      } else if (this.build.isBuilding) {
        this.world.hover.set(null);
        // 滑鼠游標即時預覽建造位置（拖曳鋪路時由 toolDrag 更新）
        if (this.hoverNdc) this.build.hover(tile);
      } else {
        // 一般模式：未擁有的土地屬於園區外，不顯示游標高亮（建造模式仍以紅色預覽顯示「尚未擁有」）
        this.world.hover.set(this.ownedTile(tile));
      }
    }
    // M08-C：土地擁有狀態改變（購買、讀檔、新遊戲）時只重建草皮／圍籬／樹木，並更新鏡頭與陰影範圍
    if (this.world.land.sync()) this.onLandChanged();
    this.world.buildings.syncQueues(this.guests.rides.queueRevision);
    this.updateHeat();
    if (this.landMode) this.updateLandLabels();
    this.world.update(this.elapsed);
    // M08-B：外觀縮圖在主畫面前渲染（主畫面隨即整張覆蓋）
    if (this.thumbs.pending) this.thumbs.flush(this.render.renderer);
    let cam: THREE.Camera = this.rig.camera;
    if (this.rideView.active) {
      if (this.rideView.update(this.guests.rides, this.park.map, alpha, simDt)) {
        cam = this.rideView.camera;
        this.rideViewInfoTimer += dt;
        if (this.rideViewInfoTimer > 0.2) {
          this.rideViewInfoTimer = 0;
          this.updateRideViewInfo();
        }
      } else this.exitRideView('設施已移除，已離開搭乘視角');
    }
    this.updateLod();
    this.render.render(cam);
    if (this.perf.sample(rawDt, this.render.renderer) && this.settings.value.showPerf) {
      this.hud.setPerf(this.perf.snapshot, this.settings.value.quality);
    }
  };

  /**
   * M11 遠距離 LOD：人偶與樹冠在畫面上很小時（每格少於 LOD_FAR 像素）改用低面數幾何，
   * 拉近到 LOD_NEAR 以上恢復（兩個門檻避免在邊界反覆切換）。搭乘視角一律使用一般幾何。
   * 只影響繪製，不影響模擬、選取或遊戲資料。
   */
  private lodLow = false;
  private updateLod(): void {
    const ppu = this.rig.pixelsPerUnit;
    const low = this.rideView.active ? false : this.lodLow ? ppu < LOD_NEAR : ppu < LOD_FAR;
    if (low === this.lodLow) return;
    this.lodLow = low;
    this.world.guests.setLowDetail(low);
    this.world.staff.setLowDetail(low);
    this.world.sceneryView.setLowDetail(low);
  }

  /** M11：目前是否使用遠距離 LOD（測試與效能統計） */
  get lowDetail(): boolean {
    return this.lodLow;
  }

  private bindViewport(): void {
    const resize = () => {
      const w = this.container.clientWidth;
      const h = this.container.clientHeight;
      this.render.resize(w, h);
      this.rig.resize(w, h);
      this.rideView.resize(w, h);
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

  // —— M06-B：存檔 ——

  /** 以已驗證的存檔資料取代遊戲狀態（不扣款、不重複結算），並重設選取、建造模式與面板 */
  loadPark(park: ParkSave): void {
    this.exitRideView();
    this.loadingSave = true;
    try {
      applyPark(this, park);
      if (BENCH_GUESTS > 0) this.ops.setStressOverride(BENCH_GUESTS);
    } finally {
      this.loadingSave = false;
    }
    this.lastPhase = this.ops.phase;
    this.selectedGuest = null;
    this.selectedStaff = null;
    this.selected = null;
    this.world.selection.set(null);
    this.buildUi.setSelectedTile(null);
    this.buildUi.closeTray();
    this.staffPanel.close();
    this.build.reset();
    this.opsPanel.close();
    this.hud.toggleHelp(false);
    this.setLandMode(false);
    // 土地可能改變（讀取擴建前／後的存檔）：立即同步草皮、圍籬與鏡頭範圍
    if (this.world.land.sync()) this.onLandChanged();
    this.world.buildings.sync(this.buildings, this.network);
    this.updateClock();
    this.buildUi.refreshContext();
  }

  /** 場景中的員工（營業中） */
  /** M07-B：故障／保養中設施的場景提示（入口前緣上方） */
  private rideAlerts(): RideAlert[] {
    const out: RideAlert[] = [];
    for (const r of this.guests.rides.all) {
      if (!r.broken && !r.service) continue;
      const p = r.placement;
      const a = accessTiles(p.def, p.x, p.z, p.rot).find((t) => t.kind === 'entrance');
      if (!a) continue;
      const d = [
        [0, -1],
        [1, 0],
        [0, 1],
        [-1, 0],
      ][a.dir];
      out.push({ id: r.id, x: a.cell.x + 0.5 + d[0] * 0.15, z: a.cell.z + 0.5 + d[1] * 0.15, kind: r.service ? 'service' : 'broken' });
    }
    return out;
  }

  private *onDutyStaff(): IterableIterator<Staff> {
    for (const s of this.guests.staff.all) if (s.onDuty) yield s;
  }

  announce(text: string, tone: 'ok' | 'info' | 'error'): void {
    this.build.announce(text, tone);
  }

  setSaveIndicator(state: 'saved' | 'unsaved' | 'error' | 'conflict' | 'off'): void {
    this.hud.setSaveState(state, this.saves.panel.isOpen);
  }

  dispose(): void {
    this.saves.dispose();
    this.stop();
    this.input.dispose();
    for (const c of this.cleanup) c();
    this.world.dispose();
    this.render.lighting.dispose();
    this.render.renderer.dispose();
  }
}
