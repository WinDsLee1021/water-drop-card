# 💧 水滴集點卡｜私人喝水提醒 APP — 修改記錄檔（Changelog）

本文件記錄「水滴集點卡（Water Drop Card）」私人密碼保護喝水提醒與集點卡 PWA 的所有功能建置、飲水規則演進、iOS 推播整合、視覺改版、LOGO 優化與線上發布歷程。

- **專案路徑**：`C:\Users\李念臻\OneDrive\桌面\Antigravity\water-drop-card`
- **公開網站**：https://windslee1021.github.io/water-drop-card/
- **GitHub 倉庫**：https://github.com/WinDsLee1021/water-drop-card
- **專用 ntfy 轉發站（Cloudflare Worker）**：`https://water-drop-ntfy-relay.iamlee1021.workers.dev`

---

## [v30] — 2026-12-22（Commit `02daff2`）

### 進入 APP 水滴漣漪開機動畫與介面轉場
- **新增配合 `v9` 天藍主題的全螢幕開機序幕（`#appSplash`）**（`docs/index.html`、`docs/styles.css`、`docs/app.js`、`docs/manifest.json`、`docs/sw.js`）：
  - 開啟 APP 第 0 毫秒即以柔透天藍漸層進場（零白屏閃爍），呈現晶透水滴落下化為優化版經典水滴勾勾 LOGO、玻璃流光掃過（sheen）、雙圈同心水波漣漪、品牌標題與流光進度條、雙層輕擺半透明水波浪與 5 顆上升微氣泡。
  - 全程純 GPU 合成 60fps 動畫，約 `1.2～1.7` 秒自動柔光淡出揭幕，支援**輕觸畫面任意處立即略過**、2.6 秒保險計時器與系統無障礙 `prefers-reduced-motion` 設定。
- **登入進出與主畫面階梯式浮現轉場**：
  - 登入卡片具柔和上浮彈現與解鎖淡出轉場；解鎖或自動登入進入主畫面時，觸發清透**解鎖水波擴散光環**，並依序階梯式浮現頂部列、喝水進度卡、快速蓋章區、水滴集點卡與底部導覽列。
  - 通過 iPhone 寬度（`390×844`）實測驗證，零 Console 錯誤、無裁切、退場後操作完全流暢。

---

## [v29] — 2026-12-20（Commit `7e846a3`）

### 回復並高解析優化經典水滴勾勾 LOGO（全站與主畫面 100% 一致）
- **保留經典極簡構圖並升級至蘋果原生 App Icon 細膩度**（`docs/icon.svg`、`docs/apple-touch-icon.png`、`docs/icon-192.png`、`docs/icon-512.png`、`docs/favicon-64.png`、`docs/index.html`、`docs/manifest.json`、`docs/sw.js`）：
  - 回復最經典耐看的「天藍漸層底色 ＋ 潔白水滴 ＋ 水滴內藍色勾勾」設計，徹底消除舊版 `apple-touch-icon.png` 水滴左右邊緣鋸齒與折角。
  - 以 **2048×2048（4 倍超取樣）平滑貝茲曲線** 重繪並輸出 24-bit 滿版多尺寸 PNG（`512×512`、`192×192`、`180×180`、`64×64`），水滴頂端微圓潤、加上柔焦立體陰影、左上微光澤與置中立體藍色打勾。
  - 登入畫面大 LOGO、手機頂部列小 LOGO、桌機側邊欄徽章、Favicon、PWA `manifest.json` 與 iOS 主畫面圖示 100% 統一。

---

## [v28] — 2026-12-20（Commit `71a6628`）

### 品牌 LOGO 改版與全站／iOS 主畫面圖示架構統一
- 建置全站統一品牌圖示引用結構（`docs/index.html`、`docs/styles.css`、`docs/manifest.json`、`docs/sw.js`）：
  - 將原本分散的 emoji（`💧`）、行內 SVG 與舊版 PNG 全面整合為統一圖檔引用（`.logo-drop`、`.brand-badge`、`.mobile-brand-logo`、`apple-touch-icon.png`、`icon-192.png`、`icon-512.png`、`favicon-64.png`），並加上版本查詢參數防 iOS 舊快取。
  - 嘗試 3D 珠光微笑水滴郵票環立體風格 LOGO（後續於 `v29` 依偏好調整為經典優化版）。

---

## [v27] — 2026-12-18（Commit `ae258df`）

### 改為「自動接力預約下一筆」ntfy 推播並移除手動每日同步按鈕
- **大幅降低 ntfy 免費限額（HTTP 429）觸發機率**（`docs/app.js`、`docs/index.html`、`docs/sw.js`）：
  - 將原本一次連發 8～11 筆排程的批次同步，改為 **`scheduleNextSingleNtfy()` 自動接力單筆預約機制**：每次開啟 APP、蓋章、標記無法喝／取消順延、切換上班／休息日、套用排程或儲存 ntfy 設定時，自動去重並只向雲端預約「接下來最近 1 筆」未蓋章喝水提醒（晚上 22:00 後自動接續預約明日第 1 杯）。
  - 移除設定頁中冗餘的「🔄 同步每日排程」手動按鈕（`#ntfySyncScheduleBtn`）。

---

## [v26] — 2026-12-18（Commit `c7a95f6`）

### 精簡水滴集點卡版面文字
- 移除水滴集點卡蓋章下方註記文字（`.booklet-footer-note` 與 `.seal-sub-caption`），讓集點卡格面更清爽俐落（`docs/index.html`、`docs/app.js`、`docs/styles.css`）。

---

## [v25] — 2026-12-18（Commit `67208d7`）

### ntfy 限額（HTTP 429）防護與 Cloudflare 雲端預設 Token 支援
- **降速排程與錯誤體驗優化**（`docs/app.js`、`docs/styles.css`）：
  - 排程推播請求加入間隔降速、遇到突發 429 自動重試與斷點進度保存。
  - 將佔滿螢幕的大型紅色 429 Toast 改為簡潔內嵌引導提示；並搭配 Cloudflare Worker 加密 Secret `NTFY_DEFAULT_TOKEN` 讓親友無需個別手動註冊即可順暢收發通知。

---

## [v24] — 2026-12-17（Commit `8cf371a`）

### 首屏免捲動快速蓋章區、每日獎勵整合與去除四邊小花
- **集點卡首頁直覺化升級**（`docs/index.html`、`docs/styles.css`、`docs/app.js`）：
  - 於 `390×844` iPhone 首屏上方新增「**快速蓋章區（`#quickStampDock`）**」，開啟 APP 免往下滑即可直接雙擊蓋下當前這一杯。
  - 將「🎁 每天集滿點數領鼓勵（`#milestoneBar`）」直接整合進水滴集點卡卡片內。
  - 去除水滴集點卡四個角落的裝飾小花（`.paper-corner` `✿`）。

---

## [v23] — 2026-12-17（Commit `4c4bcf7`）

### ntfy 排程同步改為每日自動同步
- 將原本「未來 3 天批次同步」調整為僅同步**當日排程**，並於開啟 APP 時自動更新今日排程（`docs/app.js`、`docs/index.html`、`server.py`）。

---

## [v22] — 2026-12-17（Commit `43683f1`）

### 建立專屬 Cloudflare Worker ntfy 轉發站（徹底解決 GitHub Pages 40399 阻擋）
- **自建個人雲端推播中繼**：
  - 於 Cloudflare 部署專屬 Worker `https://water-drop-ntfy-relay.iamlee1021.workers.dev`，白名單僅允許 `https://windslee1021.github.io` 與本機測試網域，解決公開 `ntfy.sh` 封鎖所有 `*.github.io` 跨網域請求（`HTTP 403 / code 40399` 與 Safari `Load failed`）的問題。
  - 靜態 GitHub Pages 模式自動將預設 `ntfy_server` 指向此 Worker，並自動遷移舊版 `https://ntfy.sh` 設定（`docs/app.js`、`docs/local-backend.js`）。

---

## [v18 ~ v21] — 2026-12-17（Commits `9519691`、`3686bae`、`713735b`、`5c0731a`）

### 性別選項、隱藏彩蛋文案更新與全站除錯修復
- **新增性別選項與隱藏獎勵調整**（`docs/index.html`、`docs/app.js`、`docs/local-backend.js`、`server.py`）：
  - 於「首次設定密碼」與「私人密碼解鎖」畫面加入 3 顆膠囊性別選項（`👩 女性`／`👨 男性`／`✨ 保密`），並持久化保存於 SQLite 與 `localStorage`。
  - 隱藏獎勵文案更新為 **「解鎖隱藏獎勵 : 可向另一伴許一個願望」**，並修正隱藏註記 Base64 編碼為正確的 `請手下留情~揪咪 ❤️`。
- **全站除錯與相容性修正**：
  - 修正 iOS 16.4+ PWA `Notification.requestPermission()` 必須同步置於使用者點擊手勢內的順序問題。
  - 自動遷移舊版 `"off"` 排程模式至 `"weekday"`，移除失效的 `exportIcs()` 並更新 CSV 欄位為「均分補水」。
  - 停止自 `github.io` 直接開啟被阻擋的 `ntfy.sh/<topic>/publish` 分頁（`v21`）。

---

## [v17] — 2026-12-13（Commit `790b315`）

### 修正手機端喝水明細文字重疊並美化排版
- 重構 `.history-log-item` 為乾淨的雙列圓角卡片（第 1 列時間＋備註／來源標籤，第 2 列水量＋編輯刪除鈕），徹底消除 iPhone 窄螢幕文字重疊（`docs/styles.css`、`docs/app.js`）。
- 調整手機端頂部列 `.topbar-left` 標題與日期各自單行堆疊，且僅有 1 天紀錄時自動隱藏 `‹ 1/1 ›` 切換箭頭。

---

## [v16] — 2026-12-13（Commit `3e34d3d`）

### 補記喝水連動扣減剩餘水量、百分比圓餅趨勢圖與滑動式喝水明細
- **補記先前喝水資訊同步扣減當日剩餘目標與未蓋章格水量**（`server.py`、`docs/local-backend.js`、`docs/app.js`）：
  - 新增補記喝水時，同步扣除當日剩餘應喝水量並平均減少當日未蓋章格的建議飲水量（已驗證蓋章後不會重複扣除）。
- **喝水趨勢升級為互動式百分比圓餅圖**：支援 `今日`／`近 7 天`／`近 14 天` 切換，直觀呈現「集點蓋章 %」、「補記喝水 %」、「剩餘應喝 %」與 14 天迷你圓餅橫向滑動列。
- **喝水明細改為橫向滑動日卡（Carousel）**：採 `scroll-snap-type: x mandatory` 左右滑動切換日期卡片，卡片內可上下捲動檢視當日明細。

---

## [v15] — 2026-12-13（Commit `c471565`）

### 修正「無法喝水」補水規則：改為平均分配至今日剩餘次數
- 修正先前將漏喝水量加倍疊加於下一次的規則，改為**平均分配至當日所有剩餘未蓋章時段**，讓飲水負擔更平順（同步修正 `server.py`、`docs/local-backend.js`、`docs/app.js` 並通過邊界情境單元測試）。

---

## [v14] — 2026-12-13（Commit `205ea79`）

### 三大飲水時段、防誤觸雙擊蓋章、連續 5 天隱藏獎勵與回復 `v9` 清透天藍主題
- **飲水模式大改版**：
  - 上班日分為 **上班前／上班中（防頻尿少量）／下班後** 三大時段自訂時間、間隔與單次水量，並於晚上 22:00 前自動依總目標水量均分剩餘喝水時間。
  - 休假日改為「**休息日**」連續不分段模式（移除「平日」與「額外補水」）。
- **蓋章體驗與獎勵升級**：
  - 「點我蓋章」按鈕改為**連續按兩次防誤觸**機制；最後一杯蓋章加入輕盈撒花小動畫。
  - 每日集點卡自動重置並改為「每天集滿點數領鼓勵」；隱藏獎勵條件改為**連續 5 天達標解鎖**並保留絢麗撒花慶祝視窗。
  - 回復並定案為清爽耐看的 **`v9` 天藍色主題**，搭配可愛紙本連續集點卡視覺。

---

## [v1 ~ v9] — 2026-12-13（Commits `2410c4e` ~ `569c4fe`）

### 初版建置、iOS PWA 全面適配、ntfy 推播與 GitHub Pages 上線
- **核心初版架構（`v1`、`2410c4e`）**：
  - 建立私人密碼保護喝水提醒 APP（支援本機 Python SQLite `server.py` 與 GitHub Pages 瀏覽器離線引擎 `docs/local-backend.js` 雙模式）。
  - 預設體重 `60 kg`（`體重 × 50 ml` 目標）、預設間隔 `60` 分鐘、圓形蓋章按鈕與蓋章特效、右下角設定入口、補記先前喝水資訊（日期／時間選擇器與 `50 / 100 / 200 / 500 / 1000 ml` 累加按鈕、不計集點數）。
- **推播與 iOS 手機體驗精修（`v2`～`v9`）**：
  - 取消 `.ics` 匯出行事曆，全面改用 **ntfy 推播** 支援 iOS 鎖屏提醒（`d82885c`）。
  - 根治 iOS Safari 輸入框自動放大（強制 `16px`）、登入頁強制縮放與初設對齊問題（`dca19e1`、`c66c4ae`）。
  - 修復 iPhone 畫面右側裁切、Service Worker `no-store` 防舊頁快取、登入頁 LOGO 保持正方比例與近 14 天趨勢日期重疊（`03e4199`、`40ec0d9`、`8bffb3d`）。
  - 手機端集點格調整為 **直列 2 排 × 橫列 4 排（由左上至右下）** 呈現（`v9`、`569c4fe`）。
