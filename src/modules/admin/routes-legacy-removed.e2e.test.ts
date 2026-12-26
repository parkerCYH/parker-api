import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import app from "../../app.js";
import { env } from "../../shared/env.js";
import {
  OWNER_PROFILE,
  cleanupAdminAfterAll,
  cleanupAdminAfterEach,
  loginAs,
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

  it("後台的 Rule 清單沒有 admin.catCare.viewAll", async () => {
    const owner = await loginAs(OWNER_PROFILE);
    const res = await app.request("/api/v1/admin/rules", {
      headers: { authorization: `Bearer ${owner.accessToken}` },
    });
    expect(res.status).toBe(200);
    const rules = ((await res.json()) as Array<{ rule: string }>).map((r) => r.rule);
    expect(rules).toContain("admin.users.view");
    expect(rules).not.toContain("admin.catCare.viewAll");
  });
});
