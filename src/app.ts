import { swaggerUI } from "@hono/swagger-ui";
import { OpenAPIHono } from "@hono/zod-openapi";
import { cors } from "hono/cors";
import { env } from "./shared/env.js";
import { housePlayerDeleteRoutes } from "./shared/house-player-delete-routes.js";
import { isHousePlayerEnabled } from "./shared/house-player-gate.js";
import { errorHandler } from "./shared/error-handler.js";
import { authRoutes, housePlayerRoutes } from "./modules/auth/index.js";
import { adminHousePlayerRoutes, adminRoutes } from "./modules/admin/index.js";
import { usageLogMiddleware } from "./modules/usage-log/index.js";

const app = new OpenAPIHono();

app.onError(errorHandler);

// 使用頻率紀錄(票 04):記錄所有請求發生的時間,排除 /pin 見 middleware 內部邏輯。
app.use("*", usageLogMiddleware);

function getAllowedOrigins(): string[] {
  if (!URL.canParse(env.ADMIN_DASHBOARD_URL)) return [];
  return [new URL(env.ADMIN_DASHBOARD_URL).origin];
}

app.use(
  "/api/v1/*",
  cors({
    origin: (origin) => (getAllowedOrigins().includes(origin) ? origin : undefined),
    allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE"],
    allowHeaders: ["Authorization", "Content-Type"],
  }),
);

// commit 本機沒有 VERCEL_GIT_COMMIT_SHA 時回 null,不因缺這個 Vercel 專屬變數而噴錯(票 10)。
app.get("/health", (c) => c.json({ status: "ok", commit: env.VERCEL_GIT_COMMIT_SHA || null }));

// pin 保持喚醒專用 endpoint(票 03),不共用 /health:避免 pin 自己發出的請求污染使用頻率紀錄(票 04)。
// 不做任何業務邏輯,單純確認服務有在跑。
app.get("/pin", (c) => c.json({ status: "ok" }));

app.route("/api/v1/auth", authRoutes);
if (isHousePlayerEnabled()) {
  app.route("/api/v1/auth/house-player", housePlayerRoutes);
  app.route("/api/v1/auth/house-player", housePlayerDeleteRoutes);
  app.route("/api/v1/admin/house-player", adminHousePlayerRoutes);
}
app.route("/api/v1/admin", adminRoutes);

app.doc("/openapi.json", {
  openapi: "3.0.0",
  info: {
    title: "parker-api",
    version: "0.1.0",
  },
});

app.get("/docs", swaggerUI({ url: "/openapi.json" }));

export default app;
