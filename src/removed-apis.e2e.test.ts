import { afterEach, describe, expect, it, vi } from "vitest";
import app from "./app.js";

const REMOVED = [
  ["GET", "/api/v1/auth/google"],
  ["GET", "/api/v1/auth/google/failed"],
  ["GET", "/api/v1/auth/google/complete"],
  ["POST", "/api/v1/auth/exchange"],
  ["GET", "/api/v1/auth/me"],
  ["POST", "/api/v1/cat-care/cats"],
  ["GET", "/api/v1/cat-care/cats"],
  ["GET", "/api/v1/cat-care/cats/1"],
  ["PATCH", "/api/v1/cat-care/cats/1"],
  ["DELETE", "/api/v1/cat-care/cats/1"],
  ["POST", "/api/v1/cat-care/cats/1/bowel-movements"],
  ["GET", "/api/v1/cat-care/cats/1/bowel-movements"],
  ["PATCH", "/api/v1/cat-care/cats/1/bowel-movements/1"],
  ["DELETE", "/api/v1/cat-care/cats/1/bowel-movements/1"],
  ["POST", "/api/v1/cat-care/cats/1/weight-records"],
  ["GET", "/api/v1/cat-care/cats/1/weight-records"],
  ["PATCH", "/api/v1/cat-care/cats/1/weight-records/1"],
  ["DELETE", "/api/v1/cat-care/cats/1/weight-records/1"],
  ["POST", "/api/v1/cat-care/cats/1/fluid-injections"],
  ["GET", "/api/v1/cat-care/cats/1/fluid-injections"],
  ["PATCH", "/api/v1/cat-care/cats/1/fluid-injections/1"],
  ["DELETE", "/api/v1/cat-care/cats/1/fluid-injections/1"],
  ["POST", "/api/v1/cat-care/cats/1/vomit-records"],
  ["GET", "/api/v1/cat-care/cats/1/vomit-records"],
  ["PATCH", "/api/v1/cat-care/cats/1/vomit-records/1"],
  ["DELETE", "/api/v1/cat-care/cats/1/vomit-records/1"],
  ["POST", "/api/v1/cat-care/cats/1/bloodwork-records"],
  ["GET", "/api/v1/cat-care/cats/1/bloodwork-records"],
  ["PATCH", "/api/v1/cat-care/cats/1/bloodwork-records/1"],
  ["DELETE", "/api/v1/cat-care/cats/1/bloodwork-records/1"],
  ["POST", "/api/v1/cat-care/cats/1/bloodwork-records/recognize"],
  ["POST", "/api/v1/cat-care/cats/1/bloodwork-records/health-advice"],
  ["GET", "/api/v1/cat-care/cats/1/bloodwork-records/1/health-advice"],
  ["POST", "/api/v1/cat-care/cats/1/conversations"],
  ["GET", "/api/v1/cat-care/cats/1/conversations"],
  ["GET", "/api/v1/cat-care/cats/1/conversations/1/messages"],
  ["POST", "/api/v1/cat-care/cats/1/conversations/1/messages"],
  ["POST", "/api/v1/cat-care/eve-callback/bloodwork-recognition/1"],
  ["GET", "/api/v1/cat-care/cats/1/bloodwork-jobs/1"],
  ["GET", "/api/v1/cat-care/cats/1/players"],
  ["POST", "/api/v1/cat-care/cats/1/players"],
  ["DELETE", "/api/v1/cat-care/cats/1/players/me"],
  ["PUT", "/api/v1/cat-care/cats/1/chip-player"],
  ["GET", "/api/v1/cat-care/cats/1/timeline"],
  ["GET", "/api/v1/weather/forecast"],
  ["GET", "/api/v1/weather/places/search"],
  ["POST", "/api/v1/weather/places"],
  ["GET", "/api/v1/weather/favorites"],
  ["POST", "/api/v1/weather/favorites"],
  ["DELETE", "/api/v1/weather/favorites/1"],
  ["GET", "/api/v1/weather/summary"],
  ["GET", "/api/v1/debug/eve/ping"],
  ["GET", "/api/v1/auth/better/get-session"],
  ["POST", "/api/v1/auth/better/sign-in/social"],
] as const;

const KEPT_PATHS = [
  "/api/v1/admin/house-player",
  "/api/v1/admin/house-player/delete",
  "/api/v1/admin/me",
  "/api/v1/admin/roles",
  "/api/v1/admin/roles/{roleId}",
  "/api/v1/admin/roles/{roleId}/rules",
  "/api/v1/admin/roles/{roleId}/rules/{rule}",
  "/api/v1/admin/rules",
  "/api/v1/admin/users",
  "/api/v1/admin/users/{id}/role",
  "/api/v1/admin/whitelist",
  "/api/v1/admin/whitelist/{email}",
  "/api/v1/auth/house-player",
  "/api/v1/auth/house-player/delete",
  "/api/v1/auth/logout",
];

describe("removed APIs", () => {
  it.each(REMOVED)("%s %s answers 404", async (method, path) => {
    const res = await app.request(path, { method, headers: { authorization: "Bearer anything" } });
    expect(res.status).toBe(404);
  });

  it("/openapi.json lists only the login service and the admin APIs", async () => {
    const { paths } = (await (await app.request("/openapi.json")).json()) as { paths: Record<string, unknown> };
    expect(Object.keys(paths).sort()).toEqual(KEPT_PATHS);
  });
});

describe("startup without the removed settings", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("starts and answers /health with every removed setting empty", async () => {
    for (const key of [
      "AUTH_APP_DOMAINS",
      "EVE_BASE_URL",
      "PARKER_TO_EVE_KEY",
      "EVE_TO_PARKER_KEY",
      "KV_REST_API_URL",
      "KV_REST_API_TOKEN",
      "DISABLED_APPS",
      "EVE_DOUBLE_ENABLED",
      "OPEN_METEO_URL",
      "PARKER_API_BASE_URL",
    ]) {
      vi.stubEnv(key, "");
    }
    vi.resetModules();
    const { default: freshApp } = await import("./app.js");
    expect((await freshApp.request("/health")).status).toBe(200);
  });
});
