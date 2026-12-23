import { createEnv } from "@t3-oss/env-core";
import { z } from "zod";
import type { AppDomainConfig } from "../modules/auth/index.js";
import { parseDisabledApps } from "./disabled-apps.js";

// 型別安全的環境變數集中存取點(票 01 定案):process.env.X 散落在十個檔案裡各自 `?? ""` 兜底,
// 缺漏的變數不會在啟動時被發現,而是拖到對應 route 被打到才噴出一句看不懂的業務錯誤(見
// parker-api-env-loading/spec.md)。改用 createEnv() 在啟動時一次驗證,缺漏或格式錯誤直接讓
// 進程無法啟動。
//
// DATABASE_URL、BETTER_AUTH_SECRET、AUTH_APP_DOMAINS 是「少了就無法正確運作」的必要變數,改成 required。
// 其餘變數(Google OAuth 相關、ADMIN_DASHBOARD_URL、SUPER_ADMIN_EMAILS)在系統生命週期的某些
// 階段本來就合法留空(例如還沒申請 Google OAuth client、還沒有需要 bootstrap 的 SuperAdmin),
// 維持原本 `?? ""` 的寬鬆語意,只是集中定義、給型別。
export const env = createEnv({
  server: {
    DATABASE_URL: z.string().min(1),
    BETTER_AUTH_SECRET: z.string().min(32),
    BETTER_AUTH_URL: z.string().min(1),
    AUTH_APP_DOMAINS: z.string().transform((value, ctx) => {
      try {
        return JSON.parse(value) as Record<string, AppDomainConfig>;
      } catch {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: "AUTH_APP_DOMAINS must be valid JSON" });
        return z.NEVER;
      }
    }),
    PORT: z.coerce.number().int().positive().default(3001),
    GOOGLE_CLIENT_ID: z.string().default(""),
    GOOGLE_CLIENT_SECRET: z.string().default(""),
    ADMIN_DASHBOARD_URL: z.string().default(""),
    SUPER_ADMIN_EMAILS: z.string().default(""),
    SENTRY_DSN: z.string().optional(),
    VERCEL_GIT_COMMIT_SHA: z.string().default(""),
    // apps/eve 呼叫（票 07/17 定案的兩組共享密鑰）。eve 尚未接上真正的 AI 情境前留空也不影響
    // 其他功能，維持跟 GOOGLE_CLIENT_ID 等選填變數一樣的寬鬆語意。
    EVE_BASE_URL: z.string().default("http://localhost:3003"),
    PARKER_TO_EVE_KEY: z.string().default(""),
    EVE_TO_PARKER_KEY: z.string().default(""),
    // parker-api 自己對外可被呼叫到的位址(票 20):組成給 eve 的 callback URL 用
    // （`${PARKER_API_BASE_URL}/api/v1/cat-care/eve-callback/...`）。本機開發預設對應
    // .claude/launch.json 的 parker-api-dev port；正式環境要填 Render 對外網域。
    PARKER_API_BASE_URL: z.string().default("http://localhost:3002"),
    OPEN_METEO_URL: z.string().url().optional(),
    KV_REST_API_URL: z.string().optional(),
    KV_REST_API_TOKEN: z.string().optional(),
    DISABLED_APPS: z
      .string()
      .default("")
      .transform((value, ctx) => {
        try {
          return parseDisabledApps(value);
        } catch (error) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, message: (error as Error).message });
          return z.NEVER;
        }
      }),
    HOUSE_PLAYER_ENABLED: z.string().default(""),
    EVE_DOUBLE_ENABLED: z.string().default(""),
    VERCEL_ENV: z.string().default(""),
    NODE_ENV: z.string().default(""),
  },
  runtimeEnv: process.env,
  emptyStringAsUndefined: true,
});
