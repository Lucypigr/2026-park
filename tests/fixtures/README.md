# 測試用存檔（舊存檔相容性）

| 檔案 | 來源 |
| --- | --- |
| `save-v0.1.0-day3.json` | 以 `v0.1.0` 標籤的原始程式碼產生（`git archive v0.1.0 src tests/register-ts.mjs package.json` 解壓後執行 `make-v0.1.0-save.ts.txt`）：測試園區營運 2 日（含 2 份結算報表、漢堡店售價 $14），存檔時為 Day 3 準備中。存檔格式 v1、`gameVersion` 0.1.0，並已通過 v0.1.0 自身的 `parseSave` 驗證。 |
| `save-m07a-day3.json` | 以 M07-A 分支最終 commit `3faed7f` 的原始程式碼產生（`git archive 3faed7f src tests/register-ts.mjs package.json` 解壓後執行 `make-m07a-save.ts.txt`，種子 20261210）：測試園區＋1 名清潔人員營運 2 日（漢堡店售價 $13），存檔時為 Day 3 準備中。存檔格式 v2、`gameVersion` 0.1.0（M07-A 未改版本號），含員工、垃圾桶使用量、廁所清潔度與員工薪資，並已通過 M07-A 自身的 `parseSave` 驗證。 |
| `save-v0.2.0-day4.json` | 以 `v0.2.0` 標籤（commit `143f547`）的原始程式碼產生（`git archive v0.2.0 src tests/register-ts.mjs package.json` 解壓後執行 `make-v0.2.0-save.ts.txt`，種子 20261211）：測試園區＋1 名清潔人員＋1 名維修技師營運 3 日，之後為摩天輪安排保養，存檔時為 Day 4 準備中。存檔格式 v3、`gameVersion` 0.2.0，含耐久度、保養／維修統計與技師薪資，並已通過 v0.2.0 自身的 `parseSave` 驗證。 |
| `save-m08a-day4.json` | 以 M08-A 分支最終 commit `31f4cc3` 的原始程式碼產生（`git archive 31f4cc3 src tests/register-ts.mjs package.json` 解壓後執行 `make-m08a-save.ts.txt`，種子 20261212）：同 v0.2.0 存檔的園區營運 3 日，之後為摩天輪安排保養，存檔時為 Day 4 準備中。存檔格式 v4、`gameVersion` 0.2.0，含聲望 71.0、歷史最高 Lv.2、3 日聲望歷史與報表客源，並已通過 M08-A 自身的 `parseSave` 驗證。 |
| `save-v0.1.0-browser-day1.json` | M06-B 驗收時由 v0.1.0 瀏覽器版本（`tests/e2e-save.mjs`）「匯出存檔」下載的檔案：Day 1 準備中、門票 $12。 |

這些檔案是舊版本的真實輸出，**不可手動修改**。`tests/unit/staff.test.ts` 以 v0.1.0 存檔驗證 v1 → v2 遷移（無員工、無垃圾、廁所清潔度 100、新統計為 0、不重複扣薪）；`tests/unit/maintenance.test.ts` 以全部三個檔案驗證遷移到 v3（M07-B：耐久度 100、未故障、沒有維修技師、保養／維修統計 0，保留員工、垃圾與財務）。 `tests/unit/reputation.test.ts` 以 v0.1.0、M07-A、v0.2.0 四個檔案驗證遷移到 v4（M08-A：聲望 50、Lv.1、無聲望歷史，原有資料完全保留）；`tests/unit/upgrades.test.ts` 以全部五個檔案驗證遷移到 v5（M08-B：設施 0 階、只擁有並使用經典外觀、升級／外觀費用 0）。
