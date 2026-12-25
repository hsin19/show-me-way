# 下面一way (ShowMeWay) 行程小助手

[![codecov](https://codecov.io/gh/hsin19/show-me-way/branch/main/graph/badge.svg)](https://codecov.io/gh/hsin19/show-me-way)

一個用 YAML 驅動的旅行行程隨身 PWA。把行程寫成一份 YAML，就能在手機上得到每日時間軸、行前清單與乘車助手，並可離線使用。

## 功能

- **行程時間軸**：依日期切換每日行程，事件分類（預訂 / 必訪 / 一般 / 備選），可一鍵開啟或複製 NAVER 地圖搜尋關鍵字。
- **App 內編輯**：每天的標題卡或總覽卡按 ⋯ →「編輯行程」，畫面上的字就變成輸入框：事件、住宿、每一天的標題與行程設定（含起訖日期）都能直接改，事件可以插入、刪除、上下移動或搬到別天。改完按右上角 ✓ 一次存檔，存完可以復原；按 ✕ 則整個放棄。
- **行前準備**：待辦與打包清單，勾選狀態自動快取於裝置。
- **乘車助手**：飯店外文地址全螢幕放大給司機看，標題依 `trip.lang` 切成當地語言。
- **出發倒數**：依班機時間顯示倒數，旅程中／結束自動切換狀態。
- **雲端同步與備份**：可選擇連線 Google 雲端硬碟，一鍵備份與跨裝置同步行程。同步的是完整行程，存放在你自己的 Drive。上傳與下載都不會自己發生：行程改完會提醒你同步，開啟時發現雲端或分享連結有新版本也只是詢問，按下去才會傳。
- **附件**：電子票、訂房確認、保險證明這類檔案跟行程放在同一個 Drive 資料夾（`ShowMeWay/YYYYMM 行程名`，建立後可以自己改名），事件卡或總覽頁上點了用 Google Drive 開啟，只有你自己的帳號看得到。在編輯模式按「上傳附件」就能上傳（要先連線 Google 雲端硬碟），也可以用 `pnpm run trip:sync attach`。
- **離線可用**：以 PWA 安裝到主畫面，行程存於裝置的 localStorage。行程資料只在你主動操作時離開裝置：連線雲端硬碟同步、使用 AI 助手（每次都會附上整份行程），或產生分享連結（行程先在瀏覽器加密，只有密文上傳到短連結服務，金鑰留在連結的 `#` 片段裡）。自動發生的只有兩種查詢：行程填了城市時向 Open-Meteo 查天氣（只送城市名稱與座標），以及已連線雲端硬碟或匯入過分享連結時查有沒有新版本（只查詢、不上傳）。詳見[隱私權政策](https://trip.hsin19.com/privacy)。
- **可更新的分享連結**：每趟行程一條加密短連結，發佈時會自動去除個人清單勾選與打卡進度；再按一次分享就以同一把金鑰更新同一條連結的密文，印成 QR code 也不會過時；可在「行程管理」的「同步與分享」卡片一次檢視 Google Drive 與分享連結狀態，或隨時撤銷。連結本身（短代碼、金鑰、更新憑證與上次發佈指紋）會跟著雲端同步存在你自己 Drive 檔案的屬性上，所以換一台裝置也知道連結是否落後並更新同一條連結；那份資料不進行程內容，收到連結的人看不到。收到別人分享的行程時，短代碼與金鑰會留在你的裝置上（若你也同步到自己的 Google Drive，會一起存在你自己的檔案屬性裡跨裝置延續），對方更新時會主動詢問並在套用時保留你的清單勾選與打卡進度，也可以在「行程管理」手動檢查更新或停止追蹤。

## 技術

Svelte 5（runes）、TypeScript、[Vite+](https://viteplus.dev)、Tailwind CSS v4、`vite-plugin-pwa`、`js-yaml`。

## 開發

```bash
pnpm install
pnpm dev         # 啟動開發伺服器
pnpm build       # 打包到 dist/
pnpm preview     # 預覽打包結果
pnpm fix         # 自動修復可修復項（schema、沒用到的 export、lint、format、共用檢查）
pnpm check:slim  # 每次改完跑：format、lint、型別、單元測試、build、共用檢查，不會改檔案
pnpm check       # 開 PR 前跑：再加上 e2e，就是 CI 跑的全部
```

`vite.shared.ts`（排版）和 `eslint.shared.js`（Svelte 專案的 lint 規則）在我的每個 TypeScript 專案都一樣，正本在 [hsin19/actions](https://github.com/hsin19/actions)。那裡的 `lint-repo` 會比對這裡的複本，也檢查 workflow；`pnpm run lint:repo` 就是跑它，要先裝 [uv](https://docs.astral.sh/uv/)。

## 設定你的行程

行程資料來源優先順序：

1. 在 App 裡編輯，或在「工具 → 行程管理」貼上並儲存的 YAML（存於 localStorage）。
2. `public/itinerary.local.yaml`（個人用，已加入 `.gitignore`，不會進版控）。
3. `public/itinerary.yaml`（專案預設範本）。

編輯 YAML 時，檔案頂部已指向 [`showmeway-schema.json`](./schema/showmeway-schema.json)，在 VS Code（搭配 YAML 擴充套件）中可獲得欄位自動補全與驗證。完整欄位定義請見該 schema。

最小範例：

```yaml
trip:
  name: "我的探索之旅"
  hotels:
    - title: "極簡設計精選飯店"
      address: "東京都新宿區西新宿 1-1-1" # 外文地址，供司機觀看
      start: "2026-10-01" # 入住
      end: "2026-10-03" # 退房

days:
  - date: "2026-10-01" # YYYY-MM-DD
    title: "經典商圈漫步"
    pace: "輕鬆漫遊"
    timeline:
      - time: "08:00"
        title: "前往目的地"
        type: "booked" # booked | must-go | standard | option
        desc: "出發！"
  - date: "2026-10-03" # 中間跳過的日期會自動補成自由活動
    title: "返程"
    timeline: []
```

天數、行程的起訖日與出發倒數都由 `days[].date` 和第一天的第一個事件自動推算，不用填；存檔時手寫的這些欄位會被丟掉。`todo`、`packing` 等其餘區塊為選填，詳見 schema。

## 自行部署

雲端同步用的 Google OAuth client id 從 `VITE_GOOGLE_CLIENT_ID` 讀取，設定方式見 [`.env.example`](./.env.example)。

**fork 或換網域一定要自己申請一組**：沒設定時會退回程式碼裡內建的 id，而那個 id 綁定本專案的 authorized JavaScript origins，所以在別的來源登入會直接失敗，而且錯誤訊息看不出原因。

`BASE_PATH`（GitHub Pages 專案站的子路徑）與 `VITE_GIT_SHA`（顯示在「關於」的版本）由 `vite.config.ts` 從 shell 讀取、不吃 `.env`，要在 build 指令上帶入 —— `.github/workflows/deploy.yml` 就是這樣做的。
