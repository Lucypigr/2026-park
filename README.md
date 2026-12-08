# Tiny Park Tycoon

寫實微縮模型風（Realistic Diorama）的遊樂園沙盒建造與經營模擬遊戲。Three.js + TypeScript + Vite，純前端網頁遊戲，支援 PC 與手機瀏覽器。

- 線上試玩（GitHub Pages）：<https://lucypigr.github.io/2026-park/>
- 開發進度：見 [`PLAN.md`](./PLAN.md)（目前完成 **M01：3D 場景、操作與初始部署**）
- 專案規則：見 [`CLAUDE.md`](./CLAUDE.md)

## 需求
- Node.js 22（見 `.nvmrc`，需 ≥ 22.12）
- npm（使用 `package-lock.json` 鎖定版本）

## 指令
```bash
npm ci              # 依 lockfile 安裝相依套件
npm run dev         # 開發伺服器（http://localhost:5173/，區網裝置可用 Network 位址測試手機）
npm run typecheck   # TypeScript 型別檢查
npm run build       # 型別檢查 + production build，輸出到 dist/
npm run preview     # 本機預覽 production build（http://localhost:4173/）
npm run test:e2e    # Playwright 瀏覽器驗收測試（見下方）
```

### 瀏覽器測試
`npm run test:e2e` 會：
1. 以 `BASE_PATH=/2026-park/` 建置到 `dist-e2e/`；
2. 啟動只在 `/2026-park/` 提供檔案的靜態伺服器（其他路徑回應 404），模擬 GitHub Pages 子路徑；
3. 以 Chromium 執行桌面（1280×800）、iPhone 13 直向／橫向、Pixel 7 的操作測試，檢查選取、平移、旋轉、縮放、UI 不穿透、排版、執行錯誤及 404，截圖輸出到 `screenshots/`。

首次在新環境執行前需安裝瀏覽器：`npx playwright install chromium`。
手機情境為裝置模擬，**不等同真機測試**。

## 操作
| | 電腦 | 手機／平板 |
| --- | --- | --- |
| 選取地格 | 左鍵點擊 | 單指點擊 |
| 平移 | 中鍵拖曳、左鍵拖曳、WASD／方向鍵 | 單指拖曳 |
| 旋轉 | 右鍵拖曳（左右旋轉、上下調整俯角）、Q／E | 雙指轉動 |
| 縮放 | 滑鼠滾輪／觸控板捏合 | 雙指捏合 |

工具列：格線開關、重置視角、畫質（低／高）、效能資訊、操作說明。

## 部署到 GitHub Pages
Workflow：[`.github/workflows/deploy.yml`](./.github/workflows/deploy.yml)

1. GitHub Repository → **Settings → Pages → Build and deployment → Source** 選擇 **GitHub Actions**（只需設定一次）。
2. 推送到 `main`（或在 Actions 頁面手動執行 *Build & Deploy to GitHub Pages*）。
3. Workflow 執行 `npm ci` → `npm run build`（型別檢查＋建置）→ 上傳 `dist/` → 部署。尚未啟用 Pages 時，建置仍會執行並通過，只有 deploy 工作會失敗；啟用後在 Actions 頁面 *Re-run jobs* 即可。
4. 完成後網址為 `https://<帳號>.github.io/<repository>/`。

### Base path
- CI 以 Repository 名稱設定 `BASE_PATH=/<repo>/` 建置，所有資源都帶子路徑前綴（使用者網站 `<owner>.github.io` 或自訂網域時改為 `/`）。
- 本機未設定 `BASE_PATH` 時使用相對路徑 `./`，`dist/` 可放在任意子目錄。
- 若要手動建置特定子路徑：`BASE_PATH=/2026-park/ npm run build`。
- Pull Request 只執行建置檢查，不部署（`deploy` 工作僅在 `main` push 或手動執行時進行）。

## 專案結構
```
src/
  core/      主迴圈與系統串接
  map/       格線地圖資料（與渲染分離）
  camera/    正交斜俯視鏡頭
  input/     滑鼠／觸控／鍵盤輸入
  render/    Renderer、光照、畫質、效能統計
  world/     場景模型（地形、圍籬、入口、景觀、格線、高亮）
  art/       程式生成貼圖、材質庫、雜訊
  state/     遊戲狀態與介面設定
  ui/        HUD 與樣式
public/      靜態檔（favicon）
tests/       Playwright 驗收測試
```

## 素材與授權
- 所有 3D 模型與貼圖（草皮、地磚、柏油、木紋、土層、招牌文字）皆於執行時以程式生成，未使用任何外部美術、字型或音效素材。
- 字型使用裝置系統字型。
- 相依套件：[three](https://github.com/mrdoob/three.js)（MIT）、Vite（MIT）、TypeScript（Apache-2.0）、Playwright（Apache-2.0，僅測試用）。
