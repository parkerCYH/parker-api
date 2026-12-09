import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import app from "../../app.js";
import { env } from "../../shared/env.js";
import {
  OWNER_PROFILE,
  ApprovedResponse,
  loginAs,
  loginPlayerWithCatCareAccess,
  cleanupAdminAfterEach,
  cleanupAdminAfterAll,
} from "./routes.e2e.helpers.js";

vi.mock("../../shared/env.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../shared/env.js")>();
  return { env: { ...actual.env } };
});

const mutableEnv = env as { -readonly [K in keyof typeof env]: (typeof env)[K] };

function bearer(token: string) {
  return { authorization: `Bearer ${token}` };
}

describe("admin routes me and logout", () => {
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

  it("GET /me returns the same user as login/exchange; logout revokes only that session", async () => {
    const first = (await (await loginAs(OWNER_PROFILE)).json()) as ApprovedResponse;
    const second = (await (await loginAs(OWNER_PROFILE)).json()) as ApprovedResponse;

    const me = await app.request("/api/v1/admin/me", { headers: bearer(first.accessToken) });
    expect(me.status).toBe(200);
    expect(await me.json()).toEqual(first.user);

    const out = await app.request("/api/v1/auth/logout", { method: "POST", headers: bearer(first.accessToken) });
    expect(out.status).toBe(204);
    expect((await app.request("/api/v1/admin/me", { headers: bearer(first.accessToken) })).status).toBe(401);
    expect((await app.request("/api/v1/admin/me", { headers: bearer(second.accessToken) })).status).toBe(200);
  });

  it("GET /me returns 401 without or with an invalid token", async () => {
    expect((await app.request("/api/v1/admin/me")).status).toBe(401);
    expect((await app.request("/api/v1/admin/me", { headers: bearer("not-a-token") })).status).toBe(401);
  });

  it("GET /me returns 403 for an account that is not an approved User", async () => {
    const player = await loginPlayerWithCatCareAccess();
    const res = await app.request("/api/v1/admin/me", { headers: bearer(player.accessToken) });
    expect(res.status).toBe(403);
  });
});
