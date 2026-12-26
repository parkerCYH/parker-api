import { afterEach, describe, expect, it, vi } from "vitest";
import app from "./app.js";

const REMOVED = [
  ["GET", "/api/v1/auth/google"],
  ["GET", "/api/v1/auth/google/failed"],
  ["GET", "/api/v1/auth/google/complete"],
  ["POST", "/api/v1/auth/exchange"],
  ["GET", "/api/v1/auth/me"],
  ["GET", "/api/v1/cat-care/cats"],
  ["POST", "/api/v1/cat-care/cats"],
  ["GET", "/api/v1/weather/favorites"],
  ["GET", "/api/v1/weather/places"],
  ["GET", "/api/v1/eve"],
  ["GET", "/api/v1/debug/eve"],
  ["GET", "/api/v1/auth/better/get-session"],
  ["POST", "/api/v1/auth/better/sign-in/social"],
] as const;

describe("removed APIs", () => {
  it.each(REMOVED)("%s %s answers 404", async (method, path) => {
    const res = await app.request(path, { method, headers: { authorization: "Bearer anything" } });
    expect(res.status).toBe(404);
  });

  it("/openapi.json lists only the login service and the admin APIs", async () => {
    const { paths } = (await (await app.request("/openapi.json")).json()) as { paths: Record<string, unknown> };
    const names = Object.keys(paths);
    expect(names).toContain("/api/v1/auth/logout");
    expect(names).toContain("/api/v1/admin/users");
    expect(names.filter((path) => !/^\/api\/v1\/(auth|admin)(\/|$)/.test(path))).toEqual([]);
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
