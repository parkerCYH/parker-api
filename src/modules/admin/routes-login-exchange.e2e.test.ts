import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import app from "../../app.js";
import { env } from "../../shared/env.js";
import { expireLoginExchangeCode } from "./testing.js";
import {
  OWNER_PROFILE,
  stubGoogleFetch,
  extractState,
  ApprovedResponse,
  parseAdminCallbackRedirect,
  loginAs,
  setCurrentProfile,
  cleanupAdminTestData,
} from "./routes.e2e.helpers.js";

vi.mock("../../shared/env.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../shared/env.js")>();
  return { env: { ...actual.env } };
});

const mutableEnv = env as { -readonly [K in keyof typeof env]: (typeof env)[K] };

describe("admin routes login-exchange", () => {
  beforeAll(() => {
    mutableEnv.SUPER_ADMIN_EMAILS = OWNER_PROFILE.email;
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await cleanupAdminTestData({ includeShared: false });
  });

  afterAll(async () => {
    await cleanupAdminTestData({ includeShared: true });
  });

  it("redirects an approved login to ADMIN_DASHBOARD_URL with a one-time code, exchangeable for real tokens (ADR-0008)", async () => {
    const profile = {
      sub: `google-exchange-${randomUUID()}`,
      email: `exchange-${randomUUID()}@example.com`,
      name: "Exchange Flow User",
      picture: "https://example.com/avatar.png",
    };
    mutableEnv.SUPER_ADMIN_EMAILS = `${OWNER_PROFILE.email},${profile.email}`;

    setCurrentProfile(profile);
    stubGoogleFetch();

    const startRes = await app.request("/api/v1/admin/login/google");
    const cookie = startRes.headers.get("set-cookie") ?? "";
    const state = extractState(startRes.headers.get("location") ?? "");

    const callbackRes = await app.request(
      `/api/v1/admin/login/google/callback?code=fake-code&state=${state}`,
      { headers: { cookie } },
    );
    expect(callbackRes.status).toBe(302);

    const location = callbackRes.headers.get("location") ?? "";
    expect(location.startsWith("http://test.admin-dashboard.local/auth/callback")).toBe(true);
    const redirect = parseAdminCallbackRedirect(location);
    expect(redirect.status).toBe("approved");
    expect(redirect.code).toEqual(expect.any(String));

    const exchangeRes = await app.request("/api/v1/admin/login/exchange", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: redirect.code }),
    });
    expect(exchangeRes.status).toBe(200);
    const session = (await exchangeRes.json()) as {
      accessToken: string;
      refreshToken: string;
      user: { email: string };
    };
    expect(session.accessToken).toEqual(expect.any(String));
    expect(session.refreshToken).toEqual(expect.any(String));
    expect(session.user.email).toBe(profile.email);

    mutableEnv.SUPER_ADMIN_EMAILS = OWNER_PROFILE.email;
  });

  it("redirects a pending application to ADMIN_DASHBOARD_URL with userId, no exchange needed", async () => {
    const profile = {
      sub: `google-pending-redirect-${randomUUID()}`,
      email: `pending-redirect-${randomUUID()}@example.com`,
      name: "Pending Redirect User",
      picture: "https://example.com/avatar.png",
    };

    setCurrentProfile(profile);
    stubGoogleFetch();

    const startRes = await app.request("/api/v1/admin/login/google");
    const cookie = startRes.headers.get("set-cookie") ?? "";
    const state = extractState(startRes.headers.get("location") ?? "");

    const callbackRes = await app.request(
      `/api/v1/admin/login/google/callback?code=fake-code&state=${state}`,
      { headers: { cookie } },
    );
    expect(callbackRes.status).toBe(302);

    const location = callbackRes.headers.get("location") ?? "";
    expect(location.startsWith("http://test.admin-dashboard.local/auth/callback")).toBe(true);
    const redirect = parseAdminCallbackRedirect(location);
    expect(redirect.status).toBe("pending");
    expect(redirect.userId).toEqual(expect.any(String));
    expect(redirect.code).toBeNull();
  });

  it("rejects exchanging the same code a second time", async () => {
    const login = (await (await loginAs(OWNER_PROFILE)).json()) as ApprovedResponse;

    // loginAs 已經內部用掉了那組 code(exchange 只能用一次),用它拿到的 accessToken 反推
    // 不到原始 code,所以這裡自己重新走一次 callback 拿一組新的 code 來測「用兩次」。
    setCurrentProfile(OWNER_PROFILE);
    stubGoogleFetch();

    const startRes = await app.request("/api/v1/admin/login/google");
    const cookie = startRes.headers.get("set-cookie") ?? "";
    const state = extractState(startRes.headers.get("location") ?? "");
    const callbackRes = await app.request(
      `/api/v1/admin/login/google/callback?code=fake-code&state=${state}`,
      { headers: { cookie } },
    );
    const { code } = parseAdminCallbackRedirect(callbackRes.headers.get("location") ?? "");

    const firstExchange = await app.request("/api/v1/admin/login/exchange", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code }),
    });
    expect(firstExchange.status).toBe(200);

    const secondExchange = await app.request("/api/v1/admin/login/exchange", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code }),
    });
    expect(secondExchange.status).toBe(400);

    expect(login.accessToken).toEqual(expect.any(String));
  });

  it("rejects exchanging an expired code", async () => {
    const profile = {
      sub: `google-expired-code-${randomUUID()}`,
      email: `expired-code-${randomUUID()}@example.com`,
      name: "Expired Code User",
      picture: "https://example.com/avatar.png",
    };
    mutableEnv.SUPER_ADMIN_EMAILS = `${OWNER_PROFILE.email},${profile.email}`;

    setCurrentProfile(profile);
    stubGoogleFetch();

    const startRes = await app.request("/api/v1/admin/login/google");
    const cookie = startRes.headers.get("set-cookie") ?? "";
    const state = extractState(startRes.headers.get("location") ?? "");
    const callbackRes = await app.request(
      `/api/v1/admin/login/google/callback?code=fake-code&state=${state}`,
      { headers: { cookie } },
    );
    const { code } = parseAdminCallbackRedirect(callbackRes.headers.get("location") ?? "");

    await expireLoginExchangeCode(code ?? "");

    const exchangeRes = await app.request("/api/v1/admin/login/exchange", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code }),
    });
    expect(exchangeRes.status).toBe(400);

    mutableEnv.SUPER_ADMIN_EMAILS = OWNER_PROFILE.email;
  });

  it("rejects exchanging an unknown code", async () => {
    const res = await app.request("/api/v1/admin/login/exchange", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: "not-a-real-code" }),
    });
    expect(res.status).toBe(400);
  });
});
