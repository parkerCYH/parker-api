import { createEnv } from "@t3-oss/env-core";
import { z } from "zod";

// 型別安全的環境變數集中存取點(票 01 定案):process.env.X 散落在十個檔案裡各自 `?? ""` 兜底,
// 缺漏的變數不會在啟動時被發現,而是拖到對應 route 被打到才噴出一句看不懂的業務錯誤(見
// parker-api-env-loading/spec.md)。改用 createEnv() 在啟動時一次驗證,缺漏或格式錯誤直接讓
// 進程無法啟動。
//
// DATABASE_URL、BETTER_AUTH_SECRET 是「少了就無法正確運作」的必要變數,改成 required。
// 其餘變數(Google OAuth 相關、ADMIN_DASHBOARD_URL、SUPER_ADMIN_EMAILS)在系統生命週期的某些
// 階段本來就合法留空(例如還沒申請 Google OAuth client、還沒有需要 bootstrap 的 SuperAdmin),
// 維持原本 `?? ""` 的寬鬆語意,只是集中定義、給型別。
export const env = createEnv({
  server: {
    DATABASE_URL: z.string().min(1),
    BETTER_AUTH_SECRET: z.string().min(32),
    BETTER_AUTH_URL: z.string().min(1),
    PORT: z.coerce.number().int().positive().default(3001),
    GOOGLE_CLIENT_ID: z.string().default(""),
    GOOGLE_CLIENT_SECRET: z.string().default(""),
    ADMIN_DASHBOARD_URL: z.string().default(""),
    SUPER_ADMIN_EMAILS: z.string().default(""),
    SENTRY_DSN: z.string().optional(),
    VERCEL_GIT_COMMIT_SHA: z.string().default(""),
    HOUSE_PLAYER_ENABLED: z.string().default(""),
    VERCEL_ENV: z.string().default(""),
    NODE_ENV: z.string().default(""),
  },
  runtimeEnv: process.env,
  emptyStringAsUndefined: true,
});
