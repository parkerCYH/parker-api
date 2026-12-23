import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import app from "../../app.js";
import { env } from "../../shared/env.js";
import {
  OWNER_PROFILE,
  WEATHER_REFERER,
  cleanupAdminAfterAll,
  cleanupAdminAfterEach,
  loginAs,
  loginPlayerFrom,
  loginPlayerWithCatCareAccess,
  signInToAdmin,
  trackEmail,
} from "./routes.e2e.helpers.js";
import { createHouseUser } from "./house-player.js";
import { findUserRowById } from "./testing.js";

vi.mock("../../shared/env.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../shared/env.js")>();
  return { env: { ...actual.env } };
});

const mutableEnv = env as { -readonly [K in keyof typeof env]: (typeof env)[K] };

const REMOVED_ROUTES = [
  ["GET", "/login/google"],
  ["GET", "/login/google/failed"],
  ["GET", "/login/google/complete"],
  ["POST", "/login/exchange"],
  ["POST", `/users/${randomUUID()}/approve`],
  ["POST", `/users/${randomUUID()}/reject`],
  ["POST", "/house-player/login-code"],
] as const;

const REMOVED_CAT_CARE_PATHS = [
  "/cat-care/cats",
  "/cat-care/cats/{catId}",
  "/cat-care/cats/{catId}/bowel-movements",
  "/cat-care/cats/{catId}/weight-records",
  "/cat-care/cats/{catId}/fluid-injections",
  "/cat-care/cats/{catId}/vomit-records",
  "/cat-care/players",
  "/cat-care/players/{playerId}",
];

describe("後台舊登入與核准流程已移除", () => {
  beforeAll(() => {
    mutableEnv.SUPER_ADMIN_EMAILS = OWNER_PROFILE.email;
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await cleanupAdminAfterEach();
  });

  afterAll(async () => {
    await cleanupAdminAfterAll();
  });

  it.each(REMOVED_ROUTES)("%s /api/v1/admin%s 回 404,有 Owner token 也一樣", async (method, path) => {
    const owner = await loginAs(OWNER_PROFILE);
    const res = await app.request(`/api/v1/admin${path}`, {
      method,
      headers: { authorization: `Bearer ${owner.accessToken}` },
    });
    expect(res.status).toBe(404);
  });

  it.each(REMOVED_CAT_CARE_PATHS)("GET /api/v1/admin%s 回 404,有 Owner token 也一樣", async (path) => {
    const owner = await loginAs(OWNER_PROFILE);
    const res = await app.request(`/api/v1/admin${path.replace(/\{\w+\}/, randomUUID())}`, {
      headers: { authorization: `Bearer ${owner.accessToken}` },
    });
    expect(res.status).toBe(404);
  });

  it("/openapi.json 沒有後台的 cat-care 路徑", async () => {
    const doc = (await (await app.request("/openapi.json")).json()) as { paths: Record<string, unknown> };
    const paths = Object.keys(doc.paths);
    expect(paths).toContain("/api/v1/admin/users");
    expect(paths.filter((p) => p.startsWith("/api/v1/admin/cat-care"))).toEqual([]);
  });

  it.each(["approve", "reject"])("對真的待審核 User 打 %s 回 404,資料沒變", async (action) => {
    const pending = await createHouseUser({ status: "pending" });
    trackEmail(pending.email);
    const owner = await loginAs(OWNER_PROFILE);

    const res = await app.request(`/api/v1/admin/users/${pending.userId}/${action}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${owner.accessToken}` },
      body: JSON.stringify({ roleName: "Viewer" }),
    });

    expect(res.status).toBe(404);
    const row = await findUserRowById(pending.userId);
    expect(row?.roleId).toBeNull();
    expect(row?.rejectedAt).toBeNull();
  });

  it("/openapi.json 不列已移除的 API", async () => {
    const { paths } = (await (await app.request("/openapi.json")).json()) as { paths: Record<string, unknown> };
    expect(Object.keys(paths)).toContain("/api/v1/admin/users/{id}/role");
    const removed = Object.keys(paths).filter((path) =>
      /^\/api\/v1\/admin\/(login\/|users\/\{id\}\/(approve|reject)|house-player\/login-code)/.test(path),
    );
    expect(removed).toEqual([]);
  });

  it("有 Role 的人用 cat-care 舊登入的 token 打後台 API 回 401,同一 token 在 cat-care 照常能用", async () => {
    const player = await loginPlayerWithCatCareAccess();
    const profile = { ...player.profile };
    mutableEnv.SUPER_ADMIN_EMAILS = `${OWNER_PROFILE.email},${profile.email}`;
    expect((await signInToAdmin(profile)).me.status).toBe(200);
    mutableEnv.SUPER_ADMIN_EMAILS = OWNER_PROFILE.email;

    const headers = { authorization: `Bearer ${player.accessToken}` };
    for (const path of ["/api/v1/admin/me", "/api/v1/admin/users", "/api/v1/admin/roles"]) {
      expect((await app.request(path, { headers })).status).toBe(401);
    }
    expect((await app.request("/api/v1/cat-care/cats", { headers })).status).toBe(200);
  });

  it("有 Role 的人用 weather 舊登入的 token 打後台 API 回 401,同一 token 在 weather 照常能用", async () => {
    const player = await loginPlayerFrom(WEATHER_REFERER);
    mutableEnv.SUPER_ADMIN_EMAILS = `${OWNER_PROFILE.email},${player.profile.email}`;
    expect((await signInToAdmin(player.profile)).me.status).toBe(200);
    mutableEnv.SUPER_ADMIN_EMAILS = OWNER_PROFILE.email;

    const headers = { authorization: `Bearer ${player.accessToken}` };
    for (const path of ["/api/v1/admin/me", "/api/v1/admin/users", "/api/v1/admin/roles"]) {
      expect((await app.request(path, { headers })).status).toBe(401);
    }
    expect((await app.request("/api/v1/weather/favorites", { headers })).status).toBe(200);
  });
});
