# CLAUDE.md — Tiny Park Tycoon

寫實微縮模型風（Realistic Diorama）遊樂園沙盒建造／經營模擬。單人、純前端，部署於 GitHub Pages。
完整規格與里程碑見 `PLAN.md`；啟動與部署見 `README.md`。

## 技術與限制
- Three.js（WebGL 2）+ TypeScript（strict）+ Vite，HTML/CSS 介面。不得改用其他引擎或加入大型框架、物理引擎、後端、付費服務。
- 必須維持純靜態網站：不依賴 localhost、後端 API 或絕對根路徑資源。資源一律透過 Vite 匯入或 `public/` + `import.meta.env.BASE_URL`。
- 美術：寫實微縮模型風，**不採用 Low Poly**。自然低飽和色彩、平滑曲面、柔和日光陰影，避免強烈景深與過度後製。
- 外部素材必須確認授權並記錄於 `README.md` 的「素材與授權」。目前所有模型與貼圖皆為程式生成。
- 只實作當前里程碑範圍，不提前實作後續系統（門票、定價、營運成本、開閉園、每日結算、遊客需求、員工、維修、土地擴建、存檔…）。
- 不執行未授權的破壞性 Git 操作。

## 架構（src/）
| 目錄 | 職責 |
| --- | --- |
| `core/Game.ts` | 主迴圈、串接各系統、頁面隱藏時停止渲染 |
| `map/` | 格線地圖資料（`GridMap`）與初始園區配置（`parkLayout`）。**與渲染完全分離**，未來建造／道路／尋路的基礎 |
| `build/` | 建造系統（**不依賴 Three.js**）：`catalog`（集中的建造資料表：id、名稱、分類、價格、占地、模型 key、入口／出口）、`footprint`（占地、90° 旋轉、入口方向、L 形道路）、`ParkBuildings`（占用格、放置／移動／拆除驗證、扣款與 50% 退款）、`RoadNetwork`（由入口 BFS 的四方向道路連通，供 M03 尋路使用）、`BuildController`（選擇 → 預覽 → 旋轉 → 確認的互動狀態機） |
| `guests/` | 遊客系統（**不依賴 Three.js**）：`guestConfig`（集中數值）、`Guest`（遊客資料與狀態）、`Pathfinder`（以 `RoadNetwork` 可行走格做四方向 A\*、連通區塊、路徑快取，依 `revision` 失效）、`GuestManager`（生成、狀態機、固定步長移動、建造變更後的分批路徑檢查與重算、等待／超時、事件） |
| `rides/` | 設施營運（**不依賴 Three.js**）：`rideConfig`（集中數值：容量、運轉時間、排隊上限、票價、登乘／逾時規則）、`rideGeometry`（排隊線、登乘／下乘路線、座位公式，模型與模擬共用）、`RideSystem`（停止營運／等待／登乘／運轉／下乘狀態機、FIFO 排隊、登乘時付款、設施內遊客移動、交回道路）、`Ledger`（票價交易紀錄，供 M05） |
| `camera/CameraRig.ts` | 正交斜俯視鏡頭：焦點、偏航、俯角、縮放與限制；地面射線 |
| `input/InputController.ts` | Pointer Events 統一處理滑鼠／觸控／鍵盤，區分點擊、拖曳、雙指手勢 |
| `render/` | WebGLRenderer、光照、畫質設定、效能統計 |
| `world/` | 所有可見模型（地形、圍籬、入口、景觀、格線、地格高亮）。可整體替換，邏輯不得依賴。`world/facilities/` 為設施模型（以 catalog 的 `model` key 對應），`BuildingsView` 負責同步已建造物件、道路、預覽與未連接警告；`GuestsView` 以共用 InstancedMesh 繪製遊客與選取光圈（搭乘時依 `RidePoses` 就座）；`facilities/RideAnimator` 依模擬的動畫值轉動設施可動部件（轉盤、輪體與吊廂、船體） |
| `art/` | 程式生成貼圖、共用材質庫、雜訊工具 |
| `state/` | 遊戲狀態（資金、日期、遊客、開閉園）與介面設定 |
| `ui/` | 繁體中文 HUD、建造選單（`BuildUi`：分類列、項目清單、情境列、提示）與樣式 |

座標慣例：地格 `(x, z)`，x 向東（+X）、z 向南（+Z），(0,0) 為西北角；1 格 = 1 世界單位（約 3 公尺）；地面 y = 0；入口位於南側邊緣中央（x 14–17、z 30–31），入口前一排（z 29）為入口通道，只能鋪道路。
旋轉 `rot` 0–3 為由上往下看順時針 90°；方向 N0 E1 S2 W3；設施資料以 rot 0（入口朝南）定義，模型 `rotation.y = -rot·π/2`。

## 修改規則
- 遊戲邏輯只透過 `GridMap` 座標互動，不得讀取 Three.js 模型判斷狀態。建造狀態以 `ParkBuildings`／`RoadNetwork` 為唯一來源，視圖只訂閱並同步。
- 新增建造項目：在 `build/catalog.ts` 加資料、在 `world/facilities/FacilityModels.ts` 加模型 builder；扣款只能經由 `GameState.spend()`／`credit()`。
- 只有在建造模式且使用者明確確認（滑鼠點擊／Enter／觸控「確認」）時才建造；鏡頭拖曳、UI 點擊、一般點選不可建造。
- 重複物件共用材質與幾何，優先 `InstancedMesh` 或 `StaticBatcher` 合併，控制 Draw Calls 與面數（空園區約 57 calls／25 萬三角形，含陰影）。設施複本共用幾何，但每個材質仍為一個 Draw Call；設施數量大增時需改為依設施類型 instancing。
- UI 事件不得傳到場景：場景輸入只掛在 canvas，HUD 只有 `.panel` 接收事件。
- 遊客模擬以固定步長（1/30 秒）推進，每幀最多 4 步；渲染只讀資料並內插（`GuestsView` 以共用 InstancedMesh 繪製，可整體替換）。遊客只能走 `RoadNetwork.isWalkable` 的道路格；建造／移動／拆除後呼叫 `GuestManager.worldChanged()`，不得每幀為每位遊客重算路徑。遊客測試模式只有搭乘票價收入（M04）。
- 設施營運只由 `RideSystem` 推進（與遊客同一固定步長）：收費只能在登乘確認時經由錢包 `credit()` 並寫入 `Ledger`，同一輪只收一次；動畫只讀 `anim／prevAnim` 插值，模型可動部件需與 `rideGeometry` 的座位公式一致。設施內有遊客時 `ParkBuildings` 的 guard 會阻止移動／拆除。
- 新增 UI 按鈕必須有實際功能與 `aria-label`。
- 保持手機直向／橫向排版無重疊、無溢出。

## 測試方式
```bash
npm run typecheck   # TypeScript 檢查
npm run build       # 型別檢查 + production build
npm run test:unit   # 建造資料、資金、道路連通、尋路、遊客狀態機、設施營運與收費（node:test，tests/unit/）
npm run test:e2e    # Playwright：子路徑建置、M01 桌面/手機操作 + M02 建造流程（e2e-build）+ M03 遊客（e2e-guests，含 10/25/50 人效能）+ M04 設施營運（e2e-rides）、排版、404（截圖輸出到 screenshots/）
```
每次修改後至少執行 `npm run build` 與 `npm run test:unit`；涉及輸入、鏡頭、UI、建造互動、遊客或資源路徑時執行 `npm run test:e2e`。
測試用除錯介面為 `window.__TPT__`（含 `build.*`、`guests.*`：`simulate(秒)` 以固定步長推進模擬；`rides.*`：設施列表、開放／停止、鎖定原因、交易紀錄），只供測試使用。
手機模擬測試不等同真機測試，回報時須區分。
