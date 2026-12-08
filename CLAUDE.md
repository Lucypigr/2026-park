# CLAUDE.md — Tiny Park Tycoon

寫實微縮模型風（Realistic Diorama）遊樂園沙盒建造／經營模擬。單人、純前端，部署於 GitHub Pages。
完整規格與里程碑見 `PLAN.md`；啟動與部署見 `README.md`。

## 技術與限制
- Three.js（WebGL 2）+ TypeScript（strict）+ Vite，HTML/CSS 介面。不得改用其他引擎或加入大型框架、物理引擎、後端、付費服務。
- 必須維持純靜態網站：不依賴 localhost、後端 API 或絕對根路徑資源。資源一律透過 Vite 匯入或 `public/` + `import.meta.env.BASE_URL`。
- 美術：寫實微縮模型風，**不採用 Low Poly**。自然低飽和色彩、平滑曲面、柔和日光陰影，避免強烈景深與過度後製。
- 外部素材必須確認授權並記錄於 `README.md` 的「素材與授權」。目前所有模型與貼圖皆為程式生成。
- 只實作當前里程碑範圍，不提前實作後續系統（建造、遊客、經濟、存檔…）。
- 不執行未授權的破壞性 Git 操作。

## 架構（src/）
| 目錄 | 職責 |
| --- | --- |
| `core/Game.ts` | 主迴圈、串接各系統、頁面隱藏時停止渲染 |
| `map/` | 格線地圖資料（`GridMap`）與初始園區配置（`parkLayout`）。**與渲染完全分離**，未來建造／道路／尋路的基礎 |
| `camera/CameraRig.ts` | 正交斜俯視鏡頭：焦點、偏航、俯角、縮放與限制；地面射線 |
| `input/InputController.ts` | Pointer Events 統一處理滑鼠／觸控／鍵盤，區分點擊、拖曳、雙指手勢 |
| `render/` | WebGLRenderer、光照、畫質設定、效能統計 |
| `world/` | 所有可見模型（地形、圍籬、入口、景觀、格線、地格高亮）。可整體替換，邏輯不得依賴 |
| `art/` | 程式生成貼圖、共用材質庫、雜訊工具 |
| `state/` | 遊戲狀態（資金、日期、遊客、開閉園）與介面設定 |
| `ui/` | 繁體中文 HUD 與樣式 |

座標慣例：地格 `(x, z)`，x 向東（+X）、z 向南（+Z），(0,0) 為西北角；1 格 = 1 世界單位（約 3 公尺）；地面 y = 0；入口位於南側邊緣中央。

## 修改規則
- 遊戲邏輯只透過 `GridMap` 座標互動，不得讀取 Three.js 模型判斷狀態。
- 重複物件共用材質與幾何，優先 `InstancedMesh` 或 `StaticBatcher` 合併，控制 Draw Calls 與面數（目前約 56 calls／25 萬三角形，含陰影）。
- UI 事件不得傳到場景：場景輸入只掛在 canvas，HUD 只有 `.panel` 接收事件。
- 新增 UI 按鈕必須有實際功能與 `aria-label`。
- 保持手機直向／橫向排版無重疊、無溢出。

## 測試方式
```bash
npm run typecheck   # TypeScript 檢查
npm run build       # 型別檢查 + production build
npm run test:e2e    # Playwright：子路徑建置、桌面/手機操作、排版、404 檢查（截圖輸出到 screenshots/）
```
每次修改後至少執行 `npm run build`；涉及輸入、鏡頭、UI 或資源路徑時執行 `npm run test:e2e`。
手機模擬測試不等同真機測試，回報時須區分。
