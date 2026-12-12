# CLAUDE.md — Tiny Park Tycoon

寫實微縮模型風（Realistic Diorama）遊樂園沙盒建造／經營模擬。單人、純前端，部署於 GitHub Pages。
完整規格與里程碑見 `PLAN.md`；啟動與部署見 `README.md`。

## 技術與限制
- Three.js（WebGL 2）+ TypeScript（strict）+ Vite，HTML/CSS 介面。不得改用其他引擎或加入大型框架、物理引擎、後端、付費服務。
- 必須維持純靜態網站：不依賴 localhost、後端 API 或絕對根路徑資源。資源一律透過 Vite 匯入或 `public/` + `import.meta.env.BASE_URL`。
- 美術：寫實微縮模型風，**不採用 Low Poly**。自然低飽和色彩、平滑曲面、柔和日光陰影，避免強烈景深與過度後製。
- 外部素材必須確認授權並記錄於 `README.md` 的「素材與授權」。所有模型與大部分貼圖為程式生成；M08-B 外觀使用 4 張 ambientCG CC0 貼圖（`src/assets/textures/`，來源見同目錄 `LICENSE.md`，下載轉換腳本 `tools/fetch-textures.py`）。不得使用 RCT 原版素材。
- 只實作當前里程碑範圍，不提前實作後續系統（M07 已完成清潔人員、維修技師、設施耐久度／故障／保養；M08-A 已完成園區聲望、園區等級〔只有解鎖基礎〕與客源成長；M08-B 已完成設施升級〔三條路線各 2 階〕與外觀〔經典／海濱度假／蒸氣工業〕；M08-C 已完成土地購買與園區擴建〔最大 64×64、16×16 地塊〕，同時在園遊客正式上限維持 50；M09-A 已完成遊樂設施體驗評分〔樂趣度／刺激度／暈眩度，預製設施固定設計值，只顯示、不影響遊客決策〕；遊客偏好、群組遊客、排隊道、巡邏區、貸款、行銷、研究、立體地形、雲霄飛車、離線收益…屬 M09 以後，路線見 PLAN.md 與 `docs/research/rct-reference.md`）。
- `docs/research/rct-reference.md` 是 RCT 參考架構研究（技術參考）：機制一律以本專案獨立設計的 TypeScript 實作，不複製第三方原始碼或原版遊戲素材，不把 RCT2（OpenRCT2）的演算法或數值當作 RCT3 官方機制。
- 不執行未授權的破壞性 Git 操作。

## 架構（src/）
| 目錄 | 職責 |
| --- | --- |
| `core/Game.ts` | 主迴圈、串接各系統、頁面隱藏時停止渲染 |
| `map/` | 格線地圖資料（`GridMap`：最大地圖範圍 x0..x1、z0..z1，每格 `owned` 旗標）、M08-C 土地擁有權（`land.ts`：`LAND_RULES` 地塊大小／初始地塊／價格級距、`LandOwnership` 相鄰判斷、狀態、購買紀錄、驗證、快照）與初始園區配置（`parkLayout`）。**與渲染完全分離**，建造／道路／尋路的基礎 |
| `build/` | 建造系統（**不依賴 Three.js**）：`catalog`（集中的建造資料表：id、名稱、分類、價格、占地、模型 key、入口／出口）、`footprint`（占地、90° 旋轉、入口方向、L 形道路）、`ParkBuildings`（占用格、放置／移動／拆除驗證、扣款與 50% 退款）、`RoadNetwork`（由入口 BFS 的四方向道路連通，供 M03 尋路使用）、`BuildController`（選擇 → 預覽 → 旋轉 → 確認的互動狀態機） |
| `guests/` | 遊客系統（**不依賴 Three.js**）：`guestConfig`（集中數值）、`needsConfig`（M06 需求、決策、滿意度、景觀與想法數值）、`Guest`（遊客資料、需求、滿意度、想法與狀態）、`Pathfinder`（以 `RoadNetwork` 可行走格做四方向 A\*、連通區塊、路徑快取，依 `revision` 失效）、`GuestManager`（生成、狀態機、需求衰減與每秒評估、依需求選擇設施、滿意度與提早離園、景觀格線、固定步長移動、建造變更後的分批路徑檢查與重算、等待／超時、事件） |
| `rides/` | 設施營運（**不依賴 Three.js**）：M09-A `rideRatings`（體驗評分：`RideRatings`、`RATING_META`、可調整的 `RATING_BANDS` 與 `ratingBand`、共用取得 `rideRatings({ defId, measured? })`〔預製設施讀 `RIDE_SPECS.ratings`，未來自訂軌道設施傳入實測值〕、介面用 `rideExperience`、`RIDE_EXPERIENCE_NOTES`）、`rideUpgrades`（M08-B 集中數值：升級路線／階級／費用率／門檻、`effectiveSpec`、舒適加成、外觀清單與費用率）、`rideConfig`（集中數值：容量、運轉時間、排隊上限、預設票價、每輪營運成本、M09-A 體驗評分設計值 `ratings`、登乘／逾時規則；M07-B 每輪磨損、保養費、維修費、`DURABILITY_RULES` 狀態門檻與工作秒數）、`rideGeometry`（排隊線、登乘／下乘路線、座位公式，模型與模擬共用）、`RideSystem`（停止營運／等待／登乘／運轉／下乘狀態機、FIFO 排隊、排隊時鎖定票價、登乘時付款、開始運轉時扣營運成本、設施內遊客移動、交回道路；M07-B 耐久度、每輪結束時磨損、故障、保養需求、技師工作 `beginService`／`tickService`／`endService`；M08-B 每座設施保存不變的 `base` 與 `spec`＝`effectiveSpec(base, upgrades)`、升級階級、擁有／目前外觀與累計投資，`setUpgrades`／`setSkins`） |
| `services/` | 商店與服務設施（**不依賴 Three.js**）：`serviceConfig`（集中數值：售價、商品成本、恢復量、服務秒數、容量、排隊上限）、`ServiceSystem`（漢堡店／飲料店／公共廁所／長椅的 FIFO 排隊、服務位置與座位、排隊時鎖價、完成時一次收入＋一次商品成本、停止營運／斷路／拆除／閉園的取消與交回道路） |
| `staff/` | M07 員工（清潔人員、維修技師）與清潔（**不依賴 Three.js**）：`staffConfig`（集中數值：各職業薪資與速度、職業可接的任務 `KIND_TASKS`、休息室容量、人數上限、工作秒數、垃圾機率、垃圾桶容量與搜尋步數、廁所清潔度門檻、園區清潔度權重、遊客扣分）、`CleaningSystem`（地面垃圾〔每件獨立資料、同格索引〕、垃圾桶使用量與道路格、經道路 BFS 找垃圾桶、園區清潔度）、`StaffSystem`（聘僱／解僱／休息室分配、出勤與下班、依職業的任務清單與優先序、任務占用、BFS 選工作＋A\* 路線、狀態機、道路變更後釋放／重算；維修技師的設施任務 `ride:id`） |
| `economy/` | 經濟與每日營運（**不依賴 Three.js**）：`economyConfig`（集中數值：營業時間、1× 360 秒、速度、門票、價格範圍、維護費、接受程度、清場逾時、保留天數）、`pricing`（價格接受模型）、`Finance`（實作 `Wallet`：唯一餘額仍在 `GameState`，所有資金變動在此記帳）、`ParkOps`（M08-B `upgradeInfo`／`upgradeRide`／`skinInfo`／`applySkin`：條件檢查與扣款；`GameClock`、準備中／營業中／閉園清場／結算、固定步長 × 速度推進、每日報表與設施／商店日統計、園區評價與主要不滿、最近 7 日；M08-A 開園時依聲望設定當日吸引力倍率、客源統計〔潛在＝入園＋拒絕＋人數上限＋道路未連接〕）、`reputation`（M08-A：`REPUTATION_RULES`、`PARK_LEVELS`、`Reputation` 每日結算一次的聲望更新、歷史最高解鎖等級、下一級進度、聲望歷史） |
| `save/` | 存檔（**不依賴 Three.js**）：`saveFormat`（存檔格式 v6、完整驗證、版本遷移 `MIGRATIONS`、新遊戲資料）、`SaveStore`（localStorage 主存檔＋備份、寫入前驗證與寫入後讀回、容量不足／儲存受限、多分頁衝突 saveId、匯入匯出）、`parkSave`（`capturePark`／`applyPark`：擷取與還原，不扣款、不重複結算）。流程與介面在 `core/SaveFlow.ts`（主選單、存檔面板、對話框、自動存檔檢查點） |
| `camera/CameraRig.ts` | 正交斜俯視鏡頭：焦點、偏航、俯角、縮放與限制；地面射線 |
| `input/InputController.ts` | Pointer Events 統一處理滑鼠／觸控／鍵盤，區分點擊、拖曳、雙指手勢 |
| `render/` | WebGLRenderer、光照、畫質設定、效能統計 |
| `world/` | 所有可見模型（地形、圍籬、入口、景觀、格線、地格高亮）。M08-C：`sceneryLayout` 以最大地圖決定微縮台座與樹木配置，`Terrain` 只畫台座與草地，`LandView` 畫擁有土地的草坪（合併為單一網格）、外框圍籬（`landOutline` 合併共線邊、凹凸角）、格線遮罩（4×4 DataTexture）與土地模式覆蓋層（狀態貼圖＋選取／滑過），只在 `LandOwnership.revision` 改變時更新，不整體重建；`SceneryView` 依擁有土地隱藏樹木、重排圍籬灌木。可整體替換，邏輯不得依賴。`world/facilities/` 為設施模型（以 catalog 的 `model` key 對應；M08-B 遊樂設施 builder 只透過 `rideThemes` 的材質角色取用材質，`rideDecor` 加主題裝飾件，原型依「模型＋外觀」快取），`SkinThumbnails` 以實際原型渲染外觀縮圖（主畫面渲染前、每影格最多一張），`BuildingsView` 負責同步已建造物件、道路、預覽與未連接警告（M08-B 依 `RideSystem` 的外觀以 `swapSkin` 替換模型實例，不建立新設施）；`GuestsView` 以共用 InstancedMesh 繪製遊客與選取光圈（搭乘時依 `RidePoses` 就座；長椅使用者坐下、廁所內使用者不繪製；`style: 'janitor'` 另一個實例繪製清潔人員：制服、工作帽、掃帚與掃地動作）；`style: 'janitor'` 的同一實例也繪製維修技師（`kind: 'mechanic'`：橘色上衣、深藍褲與帽、紅色工具箱）；`RideAlertView` 以程式生成的 sprite 顯示故障（紅色三角驚嘆號）與保養／維修中（琥珀色扳手）圖示；`LitterView` 以單一 InstancedMesh 繪製地面垃圾（每格最多 5 件）與垃圾桶溢出，只在 `CleaningSystem.revision` 改變時重建；`facilities/RideAnimator` 依模擬的動畫值轉動設施可動部件（轉盤、輪體與吊廂、船體） |
| `art/` | 程式生成貼圖、共用材質庫、雜訊工具 |
| `state/` | 遊戲狀態（唯一資金餘額、營業日、園內遊客）與介面設定 |
| `ui/` | 繁體中文 HUD（狀態列＋時間控制）、`StaffPanel`（員工管理）、M08-C `LandPanel`（土地管理：擁有／最大面積、已購買塊數、下一塊價格與等級、地塊資訊與購買確認）與 `LandLabels`（地圖上的地塊標籤）、建造選單（`BuildUi`：分類列、項目清單、情境列、設施票價、M08-B 遊樂設施面板「營運／體驗／升級／外觀」分頁〔升級與購買外觀需在情境列確認後才扣款；體驗／升級／外觀分頁只有關閉按鈕；M09-A「體驗」分頁與建造預覽共用 `experiencePane`〕、商店售價與服務設施面板、遊客需求量條與想法、提示）、`OpsPanel`（營運：門票、M08-A 園區聲望／等級／吸引力／客源與近 7 日聲望、今日收支、園區評價與滿意度、財務紀錄、每日報表〔含聲望與客源、M08-B 設施升級支出／外觀購買支出／投資合計〕與趨勢圖）；狀態列 `stat-rep` 顯示聲望與已解鎖等級、`PriceStepper` 與樣式 |

座標慣例：地格 `(x, z)`，x 向東（+X）、z 向南（+Z），原有 32×32 土地為 (0,0)–(31,31)；1 格 = 1 世界單位（約 3 公尺）；地面 y = 0；地格 (x, z) 的世界西北角為 `(map.originX + x, map.originZ + z)`（`originX`＝`originZ`＝-16，與 v0.2.0 相同）。M08-C 最大地圖 64×64：地格 x -16..47、z -32..31（`map.x0`／`z0`／`x1`／`z1`，可為負數）；陣列一律以 `map.index(x, z)`／`map.coord(i)` 換算（不得用 `z * width + x`），`map.minX` 等為最大地圖的世界邊界（不是地格 0 的位置）。地塊 16×16，編號 `cz × 4 + cx`（A–D 列由北到南、1–4 欄由西到東），初始擁有 9、10、13、14。入口位於原土地南側中央（x 14–17、z 30–31），也是最大地圖南緣，所以只向西、東、北擴建；入口前一排（z 29）為入口通道，只能鋪道路。
旋轉 `rot` 0–3 為由上往下看順時針 90°；方向 N0 E1 S2 W3；設施資料以 rot 0（入口朝南）定義，模型 `rotation.y = -rot·π/2`。

## 修改規則
- 遊戲邏輯只透過 `GridMap` 座標互動，不得讀取 Three.js 模型判斷狀態。建造狀態以 `ParkBuildings`／`RoadNetwork` 為唯一來源，視圖只訂閱並同步。
- 新增建造項目：在 `build/catalog.ts` 加資料、在 `world/facilities/FacilityModels.ts` 加模型 builder；扣款只能經由錢包（正式遊戲為 `Finance`）的 `spend()`／`credit()`／`charge()`。
- 只有在建造模式且使用者明確確認（滑鼠點擊／Enter／觸控「確認」）時才建造；鏡頭拖曳、UI 點擊、一般點選不可建造。
- 重複物件共用材質與幾何，優先 `InstancedMesh` 或 `StaticBatcher` 合併，控制 Draw Calls 與面數（M08-C 起空園區約 58 calls／47 萬三角形，含陰影；擴建土地不增加 Draw Calls 或場景物件）。設施複本共用幾何，但每個材質仍為一個 Draw Call；設施數量大增時需改為依設施類型 instancing。
- UI 事件不得傳到場景：場景輸入只掛在 canvas，HUD 只有 `.panel` 接收事件。
- 時間與模擬只由 `ParkOps.advance(現實秒數)` 推進：固定步長 1/30 秒 × 速度倍率（0／1／2／4），每影格最多計入 0.5 現實秒（不追趕、無離線收益）；渲染只讀資料並以 `ops.alpha` 內插（`GuestsView` 以共用 InstancedMesh 繪製，可整體替換）。遊客只能走 `RoadNetwork.isWalkable` 的道路格；建造／移動／拆除後呼叫 `GuestManager.worldChanged()`，不得每幀為每位遊客重算路徑。
- 正式營運由 `ParkOps` 控制生成（`GuestManager.setSpawning`）、生成頻率（M08-A：`setSpawnRate(吸引力倍率)`，只在開園時依聲望設定；間隔＝`spawnInterval`÷倍率，計時器保留餘數）與入園規則（`setAdmission`：門票、價格接受程度）。聲望只在 `ParkOps.settle` 經 `Reputation.settle(day, rating)` 更新（依營業日防重複），使用當日評價，不另外扣分；聲望不得直接產生資金。生成嘗試在人數上限或道路未連接時發出 `turned-away` 事件（不消耗亂數）。未設定入園規則的 `GuestManager`（單元測試的獨立場景）不收門票、不檢查價格，不得用於正式資金。
- 所有資金變動經由 `Finance`（`Wallet`）：建造 `spend`（不足拒絕）、收入 `credit`、營運支出 `charge`（可為負數），並帶 `WalletMemo`（類型、遊客、設施）。門票在入園時、票價在登乘確認時（同一輪一次，使用排隊時鎖定的價格）、營運成本在實際開始運轉時、商店售價與商品成本在完成購買時（使用排隊時鎖定的售價）、維護費在結算時各收一次；金額 0 不記錄。員工薪資在結算時依開園時固定的名單收一次（清潔人員 `staff-wage`、維修技師 `mechanic-wage`；`ParkOps.wagesPaidDay` 防止重複；讀檔、下一日、結算畫面不重扣）。設施保養費 `ride-maint`／故障維修費 `ride-repair` 在技師完成工作時收一次（取消或未完成不收）。營業收入＝門票＋設施收入＋餐飲收入；營業成本＝設施營運成本＋維護費＋餐飲商品成本＋員工薪資（兩種職業）＋設施保養費＋故障維修費。結算後的交易歸入下一日，報表不再變動。
- 設施營運只由 `RideSystem` 推進（與遊客同一固定步長）：動畫只讀 `anim／prevAnim` 插值，模型可動部件需與 `rideGeometry` 的座位公式一致。設施內有遊客時 `ParkBuildings` 的 guard 會阻止移動／拆除。
- 商店／廁所／長椅只由 `ServiceSystem` 推進（與遊客同一固定步長）；需求只依模擬時間變化，決策每 `evalInterval` 秒一次或在抵達／離開設施時，不得每幀搜尋目的地。滿意度扣分一律經 `GuestManager.penalize`（冷卻）或 `adjust`，並記錄原因供報表統計。
- 設施耐久度只在每輪運轉結束時依 `wear` 扣減（無隨機）；≤ `brokenAt` 時故障：不接受排隊與登乘、未付款的排隊遊客離開、已付款乘客完成本輪；故障只由維修技師修復（切換開放、閉園、下一日、移動都不會解除），玩家的開放設定（`open`）與實際可營運（`accepting`）分開。技師抵達後 `beginService` 暫停登乘，乘客下乘後才開始計時；維修中由 `GuestManager.lockReason` 阻止移動／拆除。技師任務優先序：故障 1 → 玩家安排保養 2 → 耐久度 ≤ `recommendAt` 3。
- 清潔人員與維修技師只由 `StaffSystem` 推進（`GuestManager.step` 最後，同一固定步長）：員工只走可行走道路格；選工作以 BFS 道路距離（每 `decideInterval` 秒或完成／失效時，不逐幀）、路線以 A\*；任務鍵（`restroom:id`／`bin:id`／`litter:id`／`ride:id`）同時只能由一人占用；清潔人員只接清潔任務、維修技師只接設施任務（`KIND_TASKS`），完成或失效（目標消失、道路拆除）時釋放。聘僱／解僱／分配只在準備中與結算（`manageable`）。有員工隸屬的休息室由 `ParkBuildings.setRemoveGuard` 阻止拆除。
- 垃圾只在購買餐飲成功時依 GuestManager 亂數產生（每次購買最多 1 件），地面垃圾只能在可行走道路格（`CleaningSystem.sync` 在道路拆除時移除該格垃圾）。廁所清潔時以 `ServiceSystem.setCleanHold` 暫停新遊客，現有使用者與隊伍清空後才開始工作（有逾時防呆）。
- 情境列與營運面板以內容 key 判斷是否重建 DOM（`detail()`、`thoughts()`、`setActions()`），定期刷新不得替換按鈕。
- 存檔只在安全時點（`ParkOps.safeToSave`：準備中或結算、園內沒有遊客）；只保存純資料，不保存遊客、隊伍、運轉狀態、Three.js 物件、DOM 或快取。新增需要延續的遊戲資料時：加到 `saveFormat` 的型別與驗證、`capturePark`／`applyPark`、各系統的 `snapshot()`／`restore()`，並升級 `SAVE_VERSION` 與 `MIGRATIONS`（舊存檔須可遷移）。目前為 v6（M08-C）：`MIGRATIONS[5]` 把 v5 升級為 v6（土地 `land` 改為地圖設定版本＋最大範圍＋地塊大小＋已擁有地塊＋購買紀錄；舊存檔一律為原 32×32〔初始 4 塊〕、無購買紀錄；財務新類型 `land` 0；舊報表 `landSpend`／`landTotal` 0）。驗證：地圖版本與範圍須與遊戲一致、地塊編號遞增不重複、含初始地塊且四方向連通、購買紀錄只能是已擁有的非初始地塊、金額與次數與財務 `land` 一致、所有建築與垃圾都在擁有土地上。v5（M08-B）：`MIGRATIONS[4]` 把 v4 升級為 v5（每座設施三條路線 0 階、只擁有並使用經典外觀、升級／外觀累計 0；財務新類型 0；舊報表 `upgradeSpend`／`skinSpend` 0、`investment`＝`buildSpend`）。v4（M08-A）：`MIGRATIONS[3]` 把 v3（v0.2.0）升級為 v4（聲望 50、Lv.1、`lastDay`＝`settledDay`、無聲望歷史；舊報表的 `reputation`／`demand` 為 null）。v3（M07-B）：`MIGRATIONS[1]` 把 v0.1.0 存檔升級為 v2（無員工／垃圾、廁所清潔度 100、新統計 0、`wagesPaidDay`＝`settledDay`）；`MIGRATIONS[2]` 把 v2（M07-A）升級為 v3（設施耐久度 100、未故障、未安排保養、保養／維修統計與新財務類型 0、報表補上技師與保養欄位），只補缺少的欄位。`tests/fixtures/` 的舊版本真實存檔不可修改，遷移變更必須通過 `tests/unit/staff.test.ts`、`tests/unit/maintenance.test.ts` 、`tests/unit/reputation.test.ts`（含 v0.2.0 真實存檔 `save-v0.2.0-day4.json`）、`tests/unit/upgrades.test.ts`（含 M08-A v4 真實存檔 `save-m08a-day4.json`）與 `tests/unit/land.test.ts`（含 M08-B v5 真實存檔 `save-m08b-day4.json`）。起始資金存於 `Finance.startingMoney`（讀檔時還原），存檔驗證要求目前資金＝起始資金＋累計淨額。設施保存升級階級、擁有／目前外觀與累計升級／外觀費用（實際數值讀檔時以 `effectiveSpec` 重新計算，不保存）。設施保存耐久度、故障、是否安排保養與累計次數／費用，不保存進行中的保養／維修（讀檔後技師重新前往，未完成不收費）。員工只保存編號、類型、休息室與工作數，不保存位置、路線或任務占用。讀檔一律先 `parseSave` 完整驗證再 `applyPark`，驗證失敗不得變更狀態。
- 自動存檔檢查點：新遊戲、開園前（`SaveFlow.beforeOpen`，失敗需玩家確認）、結算後、下一日、準備中／結算時的建造與價格／開放設定變更（`SaveFlow.changed()`，延遲合併）。新增會改變存檔內容的操作時呼叫 `saves.changed()`。存檔 key 必須為專案專屬（`tiny-park-tycoon/2026-park:save:*`），不得自動覆寫其他分頁較新的存檔。
- M08-B 設施升級與外觀：數值只在 `rides/rideUpgrades.ts`；所有變更經 `ParkOps.upgradeRide`／`applySkin`（只在準備中或結算、設施沒有乘客／排隊／進行中的保養維修；`expectTier` 防重複扣款；經 `Finance.spend` 的 `ride-upgrade`／`ride-skin`，屬投資、不計入營業成本），成功後呼叫 `saves.changed()`。升級不恢復耐久度、不解除故障；拆除只退原始建造費 50%。模擬一律讀 `ride.spec`（不得讀 `RIDE_SPECS` 取得運轉時間或磨損）。外觀只替換模型實例，不得改變遊戲資料；新增主題時在 `rideThemes.ts` 加材質組、`rideDecor.ts` 加裝飾件，外部素材記錄授權。
- M08-C 土地：規則數值只在 `map/land.ts` 的 `LAND_RULES`；購買只經 `ParkOps.buyLand(id, expectPurchased)`（檢查順序：範圍／已擁有／已達上限／相鄰〔共用一條邊〕→ 準備中或結算 → 歷史最高等級 → 資金；`expectPurchased` 防重複扣款；經 `Finance.spend` 的 `land`〔「土地購買支出」〕，屬投資、不計入營業成本），成功後呼叫 `saves.changed()`。所有權永久、不能出售。`ParkBuildings.check` 拒絕任何占地格未擁有的建造（「尚未擁有此土地」）；道路拖曳只鋪擁有土地上的格。購買土地不改變道路，但會呼叫 `GuestManager.worldChanged()`；視圖在主迴圈 `world.land.sync()` 偵測 `revision` 後更新草坪／圍籬／格線遮罩／景觀、鏡頭範圍（擁有範圍 ±4）與陰影範圍。土地模式（`Game.setLandMode`）隱藏建造選單、取消建造工具、只能點選地塊，Esc／✕ 離開並恢復原視角；營業中只能查看。不得移動既有建築、道路、入口或改變其座標與編號。
- M09-A 體驗評分：預製設施的評分只在 `RIDE_SPECS` 的 `ratings`（0–100 設計值），分級門檻只在 `RATING_BANDS`；取得一律經 `rideRatings()`／`RideSystem.ratings()`／`rideExperience()`（建造預覽與設施面板同一來源），不得在各設施各寫一份評分邏輯。評分是描述而非品質：不得把三項平均成品質分數、不得直接加入聲望或滿意度；顏色依評分種類（樂趣度藍、刺激度琥珀、暈眩度梅紫），不以「高＝好」表示。升級與外觀不改變評分（`effectiveSpec` 保留 `ratings`）；存檔不保存評分（由設施類型推導，仍為 v6）。遊客偏好／暈眩耐受度與評分對決策的影響屬 M09-B；未來自訂軌道設施由軌道統計計算後以 `measured` 提供，不做假的物理測量。新增遊樂設施時一併加 `ratings` 與 `RIDE_EXPERIENCE_NOTES`。
- 新增 UI 按鈕必須有實際功能與 `aria-label`。
- 保持手機直向／橫向排版無重疊、無溢出。

## 測試方式
```bash
npm run typecheck   # TypeScript 檢查
npm run build       # 型別檢查 + production build
npm run test:unit   # 建造資料、資金、道路連通、尋路、遊客狀態機、設施營運與收費、時間／開閉園／定價／財務／結算、需求／商店／服務設施／滿意度／評價、存檔格式／驗證／還原／備份／多分頁、清潔人員／垃圾／廁所清潔度／薪資／存檔 v2 與 v0.1.0 遷移、耐久度／故障／維修技師／保養維修費／0-1-2 技師比較／存檔 v3 與 v0.1.0、M07-A 遷移、M08-A 聲望公式／等級／生成頻率／客源／10 日 A-B-C-D 比較／存檔 v4 與四個舊版存檔遷移、M08-B 升級門檻／不疊加／重複點擊／資金不足／階段與鎖定／故障與磨損／運轉秒數／舒適加成／外觀購買與切換／移動拆除／財務投資／存檔 v5 與五個舊版存檔遷移／5 日 A-B-C-D 投資比較、M08-C 地圖範圍／相鄰／等級／資金／階段／重複點擊／價格級距／買滿 12 塊／財務投資與報表／跨地塊建造與道路／新區域遊客、清潔、維修／存檔 v6 驗證與六個舊版存檔遷移／圍籬外框、M09-A 評分設定／分級門檻／共用評分介面（實測值優先與範圍限制）／新建移動升級外觀後不變／極端評分不影響營運／存檔不含評分與 M08-B 存檔（node:test，tests/unit/）
npm run test:e2e    # Playwright：子路徑建置、M01 桌面/手機操作 + M02 建造流程（e2e-build）+ M03 遊客（e2e-guests，含 10/25/50 人效能）+ M04 設施營運（e2e-rides）+ M05 經濟與每日營運（e2e-economy）+ M06-A 需求／商店／評價（e2e-services）+ M06-B 存檔與完整 MVP 流程（e2e-save）+ M07-A 員工與清潔（e2e-staff）+ M07-B 耐久度／故障／維修技師與 50 人＋員工效能（e2e-maint）+ M08-A 聲望／等級／客源／容量提示／v0.2.0 存檔匯入（e2e-reputation）+ M08-B 設施面板分頁、升級確認、外觀縮圖／購買／切換、拆除說明、報表投資、存檔 v5 重新整理、M08-A 存檔匯入、外觀 Draw Calls、手機直向／橫向（e2e-upgrades）＋ M08-C 土地模式、等級／相鄰／資金條件、確認購買與連點、不規則邊界、跨地塊道路與設施、新區域遊客／清潔／維修、營業中不能購買、結算時購買、買滿 12 塊、存檔 v6 重新整理、v0.2.0／M08-B 存檔匯入、手機直向／橫向觸控（點擊選取、拖曳／雙指不選取）（e2e-land）＋ M09-A 建造預覽與「體驗」分頁評分、與評分介面一致、色系、新建／移動／升級／外觀後不變、營運收費、存檔 v6 不含評分與重新整理、M08-B 存檔匯入、手機直向／橫向（e2e-ratings）、排版、404（截圖輸出到 screenshots/）。所有 e2e 經主選單「開始新遊戲」進入（`openPage(…, { menu: 'keep' })` 停留在主選單），每個情境使用獨立的瀏覽器儲存空間
```
每次修改後至少執行 `npm run build` 與 `npm run test:unit`；涉及輸入、鏡頭、UI、建造互動、遊客或資源路徑時執行 `npm run test:e2e`。
測試用除錯介面為 `window.__TPT__`（含 `build.*`、`guests.*`：`simulate(秒)` 以固定步長推進模擬；`rides.*`：設施列表、開放／停止、票價、鎖定原因；`ops.*`：營運狀態、開始營業、速度、門票、`simulateUntil`、`setClock`（只改時鐘）、報表、財務；`services.*`：商店／服務設施列表、開放／停止、售價、今日統計、評價；`guests.setNeeds` 測試注入需求；`staff.*`：員工列表、聘僱（可指定職業）／解僱、選取與螢幕位置；`rides.setCondition`／`requestMaintenance`／`alerts`／`upkeep`：測試注入耐久度、安排保養、故障／維修圖示、今日保養統計；`cleaning.*`：垃圾／垃圾桶／廁所狀態、注入道路垃圾、設定垃圾桶使用量與廁所清潔度；`save.*`：存檔狀態、讀取存檔位置、檢查點、主選單／對話框狀態、場景物件計數），只供測試使用。
`ops.reputation()`／`ops.setReputation(值, 最高等級?)`：M08-A 聲望、等級進度、吸引力、今日客源、聲望歷史（只在準備中注入）。
`rides.upgradeInfo／upgrade(id, 路線, 目標階?)／skins／applySkin／skinStats／investLedger`：M08-B 升級與外觀（與介面相同的 ParkOps 路徑）、縮圖與外觀替換計數、投資紀錄。
`rides.ratings(id)`／`rides.typeRatings(defId)`、`rides.list()` 的 `ratings`：M09-A 已建設施與設施類型的體驗評分（與介面相同來源）。
`land.summary／info(id)／owned／purchases／chunkAt／rect／buy(id, 已購買數?)／mode(on?)／select／chunkScreen(id)／view()／setFunds(金額)`：M08-C 土地（購買走 `ParkOps.buyLand`）、土地模式、地塊螢幕座標、場景更新次數／外框段數／樹木與圍籬灌木數／鏡頭範圍，`setFunds` 只在第一個準備中以存檔往返調整起始資金。
土地擴建效能 `node tests/bench-land.mjs`（正式建置、50 人；A 32×32／B 部分擴建／C 64×64 的 Draw Calls、三角形、模擬耗時、每次購買的場景更新耗時）。效能基準 `node tests/bench-guests.mjs`：以 `VITE_BENCH_GUESTS` 建置的獨立測試版（`dist-bench/`）才會提高同時在園上限，正式建置不得設定此變數。
手機模擬測試不等同真機測試，回報時須區分。
