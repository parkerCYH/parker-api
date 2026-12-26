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
    testTimeout: 30_000,
    hookTimeout: 30_000,
    poolOptions: { forks: { minForks: 1, maxForks: 4 } },
    env: {
      DATABASE_URL: databaseUrl,
      BETTER_AUTH_SECRET: process.env.BETTER_AUTH_SECRET ?? "test-better-auth-secret-0123456789abcdef",
      BETTER_AUTH_URL: process.env.BETTER_AUTH_URL ?? "http://localhost:3000",
      GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID ?? "test-google-client-id",
      GOOGLE_CLIENT_SECRET: process.env.GOOGLE_CLIENT_SECRET ?? "test-google-client-secret",
      ADMIN_DASHBOARD_URL: process.env.ADMIN_DASHBOARD_URL ?? "http://test.admin-dashboard.local",
      HOUSE_PLAYER_ENABLED: "true",
      VERCEL_ENV: "",
      SENTRY_DSN: "",
      VERCEL_GIT_COMMIT_SHA: process.env.VERCEL_GIT_COMMIT_SHA ?? "test-commit-sha",
    },
  },
});
