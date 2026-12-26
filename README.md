# parker-api 專案說明

這個專案的核心精神很簡單:**用一個精簡的單體 (Monolith) 後端,同時撐起五個完全獨立的 Side Project**。這份文件會把整個架構、資料流,還有一些技術上的設計邏輯整理清楚,方便之後回頭看的時候快速抓到重點。

---

## 🎯 專案核心架構

`parker-api` 是登入服務加後台 API。用 Hono 跑在 Node.js 上,輸入用 Zod 驗證,資料庫用 Drizzle ORM 接 PostgreSQL。

各 app 走標準的 OAuth 登入(`/api/v1/auth/better/oauth2/*`),業務資料放在各 app 自己的後端。

---

## 🛡️ 資安防禦與錯誤處理機制

以前直接拼 SQL 字串總是讓人提心吊膽,所以這次架構上直接做了兩層防護。

### 強制參數化查詢

不管是用 Drizzle 的高階查詢語法,還是比較彈性的 `sql` 模板字串,變數都會自動被編譯成 PostgreSQL 的安全 placeholder。使用者輸入的內容永遠只會被當成「資料」處理,不會被當成可執行的 SQL 指令,基本上沒有被打穿的空間。

### 錯誤訊息隔離

Hono 的入口會掛一個全域的錯誤攔截器。只要 Drizzle 或資料庫底層出現任何非預期的錯誤,詳細的 SQL 錯誤跟資料庫結構問題都只會寫進後端的 Docker log,不會傳出去。前端拿到的一律是模糊、安全的客製化 JSON 錯誤訊息,避免有心人士靠錯誤訊息反推資料庫設計。

---

## 🌐 API 路由與 Swagger 文件自動化

考慮到之後會有多個前端(Vite、Next、iOS、Flutter)要串接,路由跟文件這邊採取一體化設計,盡量省事。

### 模組化路由

API 只有登入服務 `/api/v1/auth/*` 與後台 `/api/v1/admin/*`。

### 路由 + 驗證 + 文件三合一

透過 Hono 的 OpenAPI 套件,路由定義、Zod 欄位驗證、還有 Swagger 文件的 JSON,都會在同一段程式碼裡一次生成。後端路由寫好之後,本地的 `/docs` 頁面就會自動更新出 Swagger UI,不用再手動刻 YAML 文件。

---

## 🔧 本地開發環境變數

本地開發一律用 `pnpm dev` 啟動——`dev` script 已內建 `tsx watch --env-file=.env`,會在進程啟動前把
`.env` 灌進 `process.env`,`src/shared/env.ts` 再統一驗證、提供型別安全的存取。

---

## 📚 各服務詳細規劃

各 Side Project 的目的跟功能規劃,整理在 `docs/services` 資料夾裡,另外還有一個管理這些服務的 Admin Dashboard:

- [`docs/services/auth.md`](docs/services/auth.md)
- [`docs/services/fit-track.md`](docs/services/fit-track.md)
- [`docs/services/rent-sniper.md`](docs/services/rent-sniper.md)
- [`docs/services/bill-split.md`](docs/services/bill-split.md)
- [`docs/services/admin.md`](docs/services/admin.md) — 管理其他 service 的後台 app

## 正式資料庫 migration

Vercel 部署正式環境時自動跑,不用手動執行。`vercel.json` 的 build 指令先跑 `pnpm build`,過了才跑 `db:migrate:deploy`,任一步失敗就不換版。`VERCEL_ENV` 不是 `production` 時跳過;是 `production` 但沒有 `DATABASE_URL` 時失敗。
