import * as THREE from 'three';
import { CameraRig, deg } from '../camera/CameraRig';
import { InputController } from '../input/InputController';
import type { TileCoord } from '../map/GridMap';
import { createInitialPark, type ParkLayout } from '../map/parkLayout';
import { PerfMonitor } from '../render/PerfMonitor';
import { RenderSystem } from '../render/RenderSystem';
import { GameState } from '../state/GameState';
import { Settings } from '../state/Settings';
import { Hud } from '../ui/Hud';
import { ParkWorld } from '../world/ParkWorld';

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
    this.world = new ParkWorld(this.park);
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

    this.hud = new Hud(container, this.settings, { resetView: () => this.rig.reset() });
    this.state.subscribe((s) => this.hud.setStatus(s));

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
      onTap: (ndc) => this.select(this.pick(ndc)),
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
    this.world.selection.set(coord);
    this.hud.setSelectedTile(coord ? this.park.map.get(coord.x, coord.z)! : null);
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
    // 鏡頭移動後，游標下方的地格可能改變
    if (this.rig.consumeChanged()) this.hoverDirty = true;
    if (this.hoverDirty) {
      this.hoverDirty = false;
      this.world.hover.set(this.hoverNdc ? this.pick(this.hoverNdc) : null);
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
