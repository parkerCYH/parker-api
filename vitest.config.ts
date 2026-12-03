import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { defineConfig } from "vitest/config";

const fileEnv = existsSync(".env") ? parseEnv(readFileSync(".env", "utf8")) : {};
const databaseUrl =
  process.env.DATABASE_URL ?? fileEnv.DATABASE_URL ?? "postgres://parker:parker@localhost:5433/parker_api";
process.env.VITEST_DB_URL = databaseUrl;

export default defineConfig({
  test: {
    environment: "node",
    globalSetup: ["./vitest.global-setup.ts"],
    include: ["src/**/*.test.ts"],
    passWithNoTests: true,
    poolOptions: { forks: { minForks: 1, maxForks: 4 } },
    env: {
      DATABASE_URL: databaseUrl,
      JWT_SECRET: process.env.JWT_SECRET ?? "test-jwt-secret",
      GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID ?? "test-google-client-id",
      GOOGLE_CLIENT_SECRET: process.env.GOOGLE_CLIENT_SECRET ?? "test-google-client-secret",
      GOOGLE_REDIRECT_URI:
        process.env.GOOGLE_REDIRECT_URI ?? "http://localhost:3001/api/v1/auth/google/callback",
      ADMIN_GOOGLE_REDIRECT_URI:
        process.env.ADMIN_GOOGLE_REDIRECT_URI ??
        "http://localhost:3001/api/v1/admin/login/google/callback",
      ADMIN_DASHBOARD_URL: process.env.ADMIN_DASHBOARD_URL ?? "http://test.admin-dashboard.local",
      AUTH_APP_DOMAINS:
        process.env.AUTH_APP_DOMAINS ??
        JSON.stringify({
          "test.cat-care.local": {
            app: "catCare",
            redirectUrl: "http://test.cat-care.local/login/callback",
          },
          // 給跨 module 測試用:證明「已透過某個 app 登入、拿到有效 token」跟「對 catCare 有
          // 權限」是兩件事——一個只登入過 otherApp 的 Player 仍然會被 cat-care 自己的
          // canPlayer(playerId, 'catCare.access') 擋下來(見 cat-care/routes.e2e.test.ts)。
          "test.other-app.local": {
            app: "otherApp",
            redirectUrl: "http://test.other-app.local/login/callback",
          },
        }),
      EVE_BASE_URL: process.env.EVE_BASE_URL ?? "http://127.0.0.1:38173",
      PARKER_TO_EVE_KEY: process.env.PARKER_TO_EVE_KEY ?? "test-parker-to-eve-key",
      EVE_TO_PARKER_KEY: process.env.EVE_TO_PARKER_KEY ?? "test-eve-to-parker-key",
      PARKER_API_BASE_URL: process.env.PARKER_API_BASE_URL ?? "http://test.parker-api.local",
      HOUSE_PLAYER_ENABLED: "true",
      VERCEL_ENV: "",
      VERCEL_GIT_COMMIT_SHA: process.env.VERCEL_GIT_COMMIT_SHA ?? "test-commit-sha",
    },
  },
});
