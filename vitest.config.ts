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
      BETTER_AUTH_SECRET: process.env.BETTER_AUTH_SECRET ?? "test-better-auth-secret-0123456789abcdef",
      BETTER_AUTH_URL: process.env.BETTER_AUTH_URL ?? "http://localhost:3000",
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
          "test.weather.local": {
            app: "weather",
            redirectUrl: "http://test.weather.local/login/callback",
          },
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
