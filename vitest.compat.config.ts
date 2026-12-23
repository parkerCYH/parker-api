import { defineConfig } from "vitest/config";
import base from "./vitest.config.js";

const API = "http://localhost:3001";

export default defineConfig({
  test: {
    ...base.test,
    include: ["compat/**/*.compat.ts"],
    testTimeout: 240_000,
    hookTimeout: 240_000,
    env: {
      ...base.test?.env,
      BETTER_AUTH_URL: API,
      ADMIN_DASHBOARD_URL: "http://localhost:3005",
      PARKER_API_BASE_URL: API,
      OPEN_METEO_URL: "http://open-meteo.compat.local/v1/forecast",
      AUTH_APP_DOMAINS: JSON.stringify({
        "localhost:5173": { app: "catCare", redirectUrl: "http://localhost:5173/auth/callback" },
        "localhost:3004": { app: "weather", redirectUrl: "http://localhost:3004/login/callback" },
      }),
    },
  },
});
