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
  };
}

boot();
