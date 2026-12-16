# HANDOFF — M11（v0.6.0）交接

更新：2026-12-16。給下一個對話接手用；詳細成果見 `PLAN.md`「M11 成果」，規則見 `CLAUDE.md`。

## 目前狀態
- 分支 **`m11`**（自 `main` 的 `8228e0b` 延伸）。`main` 仍是 v0.5.0（發布 commit `8227025`，標籤 `v0.5.0` 推送曾遭 403，只保留本機標籤）。
- **M11 實作已完成，尚未發布**：還沒合併 `main`、還沒部署 Pages、還沒打 v0.6.0 標籤。
- 版本號已改為 0.6.0（`src/version.ts`、`package.json`、`package-lock.json`）。
- 已完成的 commit：
  - `d1f88d9` M11-1 渲染批次合併、遊客遠距細節、園區容量 50/100/150、存檔 v10
  - `fb35374` M11-2 96×96 地圖（36 塊）
  - `e4e37e7` M11-3 專用排隊道路與出入口流程
  - `3bf3be0` M11-4 出發條件、排隊／停留統計、熱區圖、經營分析分頁
  - `98fd733` M11-4 設施面板資訊換行
  - `44eb6be` M11-5 e2e-m11、平衡測試、96×96 效能測試、手機排版、v0.6.0
  - 之後：本交接 commit（PLAN／README 的 M11 段落、`tests/e2e.mjs` 最大地圖改為 96×96、本檔）

## 已通過的驗證
- `npm run typecheck`、`npm run build` 通過（只有 chunk 大小警告）。
- `npm run test:unit`：**285／285 通過**。
- `tests/e2e-m11.mjs` 單獨執行：94／94 通過（回歸時 93／94，見下方）。
- 平衡：`node --import ./tests/register-ts.mjs tests/run-m11-parks.ts`（3 園區 × 50／100／150 × 5 日）全部檢查通過，結果在 `docs/balance/m11-capacity.md`。
- 效能：`tests/bench-m11.mjs`（64×64 前後比較，Draw Calls 約 -70%）、`tests/bench-m11-large.mjs`（96×96，13／13）。皆為 SwiftShader 軟體渲染，**不是真機數據**。

## 尚未完成：M01–M11 完整瀏覽器回歸（第 1 輪：1,816 通過、33 失敗）
全過：e2e-save、e2e-staff、e2e-ratings、e2e-profiles、e2e-coasters。失敗清單（修正時**不得弱化原有條件**，只能依 M11 規格更新已改變的預期值，或修正程式）：

1. **舊測試假設 50 人上限**（M11 新遊戲預設 100 人）
   - e2e-guests「遊客上限 50 人」（實際 85）
   - e2e-reputation 4 項：「同時在園不超過 50」「達上限計入人數上限」「提示列：園區已滿（50 人上限）」「營運面板容量不足提示」
   - e2e-groups「在園人數不超過 50（以人計）」（實際 60）
   - 建議：測試開園前以 `__TPT__.ops.setCapacity(50)`（準備中）設定 50，維持原本「達上限」情境的驗證；不要把上限檢查刪掉。
2. **64×64 → 96×96 的預期值**
   - e2e.mjs「最大地圖 64×64」：**已在工作區改為 96×96**（尚未重跑）。
   - e2e-land 3 項：B2 地塊資訊與「需要 Lv.2」、確認畫面文字、「原 64×64 全部擴建」摘要（M11-5 已把 maxArea／面板／購買數等改為 96×96，這 3 項仍需對照實際面板字串）。
3. **手機排版重疊／溢出**（真正的介面問題，要修 CSS，不改測試）
   - 手機直向／橫向的設施面板（`tile-info context-bar has-tabs`）與 `hud-top` 重疊：e2e-economy 2、e2e-maint 2、e2e-rides 4、e2e-upgrades 2。很可能是 M11 讓設施面板「營運」分頁變高（出發條件、排隊資訊）。
   - 手機「直向 → 橫向」旋轉後工具列（`toolbar`，寬 471px、新增「熱區」按鈕）超出畫面：e2e.mjs 1、e2e-build 2。
   - 手機橫向土地模式：`toolbar` 與 `land-card` 重疊：e2e-land 3。
4. **行為類**
   - e2e-rides 桌面 3 項：「面板有停止營運／移動／拆除／關閉按鈕」「運轉中剩餘秒數遞減（25 → 25）」「找到排隊中的遊客（金錢不足情境）」— 可能與設施面板按鈕列變動或出發條件有關，需查。
   - e2e-services 2 項：長椅就座截圖時遊客已不在長椅、就座資訊顯示「坐著休息中」— 可能是容量提升後時序改變，需查。
   - e2e-groups「朋友在同一條隊伍中（位置 -1、0、2、3）」— 有成員位置 -1，需查是否為排隊／出發條件的回歸。
   - e2e-m11「遊客在專用排隊道路上排隊」回歸時 0 人（單獨執行時通過），需查時序。

回歸指令（上一輪的腳本在暫存目錄，新環境不會保留）：
```bash
npm run build && for f in e2e e2e-build e2e-guests e2e-rides e2e-economy e2e-services e2e-save e2e-staff e2e-maint e2e-reputation e2e-upgrades e2e-land e2e-ratings e2e-profiles e2e-groups e2e-coasters e2e-m11; do node tests/$f.mjs --skip-build > /tmp/reg-$f.txt 2>&1; echo "$f $(grep -E '^[0-9]+ passed' /tmp/reg-$f.txt)"; done
```
（第一個檔案若不加 `--skip-build` 會自行建置 `dist-e2e/`；整輪約 2 小時，請在背景執行。失敗行以 `✘` 開頭。）

## 接下來的步驟
1. 修正上述 33 項失敗並重跑完整回歸到全部通過；重跑 `npm run test:unit`、`npm run build`。
2. （可選）在沒有其他負載時重跑 `BENCH_LABEL=current node tests/bench-m11.mjs`，更新 PLAN 效能表。
3. 更新 `PLAN.md`（M11 列改為 ✅ v0.6.0、回歸數字）、`README.md` 第 6 行改為公開版本 v0.6.0、`CLAUDE.md`（存檔 v10／`MIGRATIONS[9]`、M11 規則、除錯 API：`heatmap.*`、`ops.analysis`、`ops.capacity`／`setCapacity`、`build.queueFor`／`queueTiles`／`rails`、`rides.setDispatch`）。
4. commit、push `m11`；**fast-forward** 合併到 `main`（不可 force push）並 push；確認 GitHub Actions 部署成功。
5. 驗證正式網站 <https://lucypigr.github.io/2026-park/>：主選單 v0.6.0、容量設定、經營分析、存檔 v10、手機模擬、無主控台錯誤。
6. 嘗試推送標籤 `v0.6.0` 一次；若 403，只記錄發布 commit，不重試、不繞過。
7. 最終中文報告：測試結果、容量比較、5 日數據、效能前後、截圖、已知限制、發布 commit；註明手機為模擬、FPS 為 SwiftShader。

## 必守限制
- 不 force push、不覆蓋未提交修改、不建立無關 Repository、不做未授權的破壞性 Git 操作。
- 不刪除、跳過或弱化既有測試條件；比較結果如實回報，不挑種子、不改測試資料。
- 不使用商業遊戲素材或第三方原始碼；不以軟體渲染冒充真機效能。
- 不實作地形高度、水上樂園、軌道編輯器等範圍外功能。
- `tests/fixtures/` 的舊存檔不可修改。
