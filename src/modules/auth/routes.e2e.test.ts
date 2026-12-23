import { randomUUID } from "node:crypto";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import app from "../../app.js";
import {
  cookieHeaderFrom,
  runGoogleLogin,
  stubGoogleFetch,
  type GoogleProfile,
} from "../../shared/google-login-stub.e2e.helpers.js";
import { auth, canPlayer, grantAccess, verifySessionToken } from "./index.js";
import { createLoginExchangeCode } from "./login-exchange.js";
import {
  deletePlayerRowsById,
  findPlayerRowsByEmail,
  findSessionRowByToken,
  listSessionIdsOfPlayers,
  setSessionTimes,
} from "./testing.js";

const CAT_CARE_REFERER = "http://test.cat-care.local/login";
const CAT_CARE_REDIRECT_URL = "http://test.cat-care.local/login/callback";
const WEATHER_REFERER = "http://test.weather.local/login";
const OTHER_APP_REFERER = "http://test.other-app.local/login";
const OTHER_APP_REDIRECT_URL = "http://test.other-app.local/login/callback";

const createdEmails: string[] = [];
let currentProfile = makeProfile();

function makeProfile(): GoogleProfile {
  const email = `player-${randomUUID()}@example.com`;
  createdEmails.push(email);
  return { sub: `google-${randomUUID()}`, email, name: "Test Player", picture: "https://example.com/avatar.png" };
}

async function playerIdOf(email: string) {
  const [row] = await findPlayerRowsByEmail(email);
  return row?.id;
}

async function login(referer: string = CAT_CARE_REFERER) {
  stubGoogleFetch(() => currentProfile);
  return runGoogleLogin((path, init) => app.request(path, init), { startPath: "/api/v1/auth/google", referer });
}

async function exchange(code: string) {
  return app.request("/api/v1/auth/exchange", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code }),
  });
}

async function loginToToken(referer: string = CAT_CARE_REFERER) {
  const { complete } = await login(referer);
  const code = new URL(complete?.headers.get("location") ?? "").searchParams.get("code") ?? "";
  const body = (await (await exchange(code)).json()) as { playerId: string; sessionToken: string };
  return body;
}

describe("auth routes (Google via Better Auth)", () => {
  afterEach(async () => {
    vi.unstubAllGlobals();
    const ids: string[] = [];
    for (const email of createdEmails.splice(0)) {
      const id = await playerIdOf(email);
      if (id) ids.push(id);
    }
    await deletePlayerRowsById(ids);
    currentProfile = makeProfile();
  });

  afterAll(() => undefined);

  it("starts Google login with a state cookie when the Referer resolves to a known app", async () => {
    const res = await app.request("/api/v1/auth/google", { headers: { referer: CAT_CARE_REFERER } });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toContain("accounts.google.com");
    expect(cookieHeaderFrom(res)).toContain("state");
  });

  it("rejects login with no Referer or an unregistered Referer host", async () => {
    expect((await app.request("/api/v1/auth/google")).status).toBe(400);
    const unknown = await app.request("/api/v1/auth/google", { headers: { referer: "http://unknown.example.com/x" } });
    expect(unknown.status).toBe(400);
  });

  it("redirects with ?error=forbidden_app and leaves no session when the Player lacks <app>.access", async () => {
    const { complete } = await login(OTHER_APP_REFERER);
    expect(complete?.status).toBe(302);
    const location = new URL(complete?.headers.get("location") ?? "");
    expect(`${location.origin}${location.pathname}`).toBe(OTHER_APP_REDIRECT_URL);
    expect(location.searchParams.get("error")).toBe("forbidden_app");
    const playerId = (await playerIdOf(currentProfile.email)) as string;
    expect(await listSessionIdsOfPlayers([playerId])).toEqual([]);
  });

  it("redirects with a one-time code (no token in the URL) once <app>.access is granted", async () => {
    await login(OTHER_APP_REFERER);
    const playerId = (await playerIdOf(currentProfile.email)) as string;
    await grantAccess(playerId, "otherApp.access");

    const { complete } = await login(OTHER_APP_REFERER);
    const location = new URL(complete?.headers.get("location") ?? "");
    expect(`${location.origin}${location.pathname}`).toBe(OTHER_APP_REDIRECT_URL);
    const code = location.searchParams.get("code") ?? "";
    expect(code).not.toBe("");
    expect(location.search).not.toMatch(/token/i);
    expect(await listSessionIdsOfPlayers([playerId])).toEqual([]);

    const res = await exchange(code);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { playerId: string; sessionToken: string };
    expect(body.playerId).toBe(playerId);
    expect(await verifySessionToken(body.sessionToken)).toMatchObject({ playerId });
  });

  it("auto-grants catCare.access on cat-care login and weather.access on weather login", async () => {
    const catCare = await loginToToken(CAT_CARE_REFERER);
    expect(await canPlayer(catCare.playerId, "catCare.access")).toBe(true);
    const weather = await loginToToken(WEATHER_REFERER);
    expect(weather.playerId).toBe(catCare.playerId);
    expect(await canPlayer(weather.playerId, "weather.access")).toBe(true);
    expect(CAT_CARE_REDIRECT_URL).toContain("cat-care");
  });

  it("redirects with ?error=access_denied when the user cancels at Google", async () => {
    stubGoogleFetch(() => currentProfile);
    const { complete, callback } = await runGoogleLogin((path, init) => app.request(path, init), {
      startPath: "/api/v1/auth/google",
      referer: CAT_CARE_REFERER,
      callbackQuery: (state) => `error=access_denied&state=${state}`,
    });
    const final = complete ?? callback;
    expect(final?.status).toBe(302);
    expect(new URL(final?.headers.get("location") ?? "", "http://x").searchParams.get("error")).toBe("access_denied");
  });

  it("redirects with ?error=google_auth_failed when the exchange with Google fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 })),
    );
    const { complete, callback } = await runGoogleLogin((path, init) => app.request(path, init), {
      startPath: "/api/v1/auth/google",
      referer: CAT_CARE_REFERER,
    });
    const final = complete ?? callback;
    expect(final?.status).toBe(302);
    expect(new URL(final?.headers.get("location") ?? "", "http://x").searchParams.get("error")).toBe(
      "google_auth_failed",
    );
  });

  it("returns 400 when the state does not match", async () => {
    const { complete, callback } = await runGoogleLogin((path, init) => app.request(path, init), {
      startPath: "/api/v1/auth/google",
      referer: CAT_CARE_REFERER,
      callbackQuery: () => "code=fake-code&state=forged-state",
    });
    stubGoogleFetch(() => currentProfile);
    const final = complete ?? callback;
    expect(final?.status).toBe(400);
  });

  it("rejects an expired, a used and a random one-time code", async () => {
    const { playerId } = await loginToToken();
    const expired = await createLoginExchangeCode(playerId, new Date(Date.now() - 61 * 1000));
    expect((await exchange(expired)).status).toBe(400);

    const used = await createLoginExchangeCode(playerId);
    expect((await exchange(used)).status).toBe(200);
    expect((await exchange(used)).status).toBe(400);

    expect((await exchange("random-code")).status).toBe(400);
  });

  it("returns 401 for the same token after sign-out, and for an expired session", async () => {
    const { sessionToken } = await loginToToken();
    expect(await verifySessionToken(sessionToken)).toBeDefined();
    await auth.api.signOut({ headers: new Headers({ authorization: `Bearer ${sessionToken}` }) });
    expect(await verifySessionToken(sessionToken)).toBeUndefined();

    const second = await loginToToken();
    await setSessionTimes(second.sessionToken, { expiresAt: new Date(Date.now() - 1000) });
    expect(await verifySessionToken(second.sessionToken)).toBeUndefined();
  });

  it("POST /logout revokes only the given session; /me returns the Player and 401s afterwards", async () => {
    const first = await loginToToken();
    const second = await loginToToken();
    const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

    const me = await app.request("/api/v1/auth/me", { headers: bearer(first.sessionToken) });
    expect(me.status).toBe(200);
    expect(await me.json()).toEqual({
      id: first.playerId,
      email: currentProfile.email,
      name: currentProfile.name,
      avatarUrl: currentProfile.picture,
    });

    const out = await app.request("/api/v1/auth/logout", { method: "POST", headers: bearer(first.sessionToken) });
    expect(out.status).toBe(204);
    expect((await app.request("/api/v1/auth/me", { headers: bearer(first.sessionToken) })).status).toBe(401);
    expect((await app.request("/api/v1/auth/logout", { method: "POST", headers: bearer(first.sessionToken) })).status).toBe(401);
    expect((await app.request("/api/v1/auth/me", { headers: bearer(second.sessionToken) })).status).toBe(200);
  });

  it("/me and /logout return 401 without or with an invalid token", async () => {
    for (const headers of [{} as Record<string, string>, { authorization: "Bearer not-a-token" }]) {
      expect((await app.request("/api/v1/auth/me", { headers })).status).toBe(401);
      expect((await app.request("/api/v1/auth/logout", { method: "POST", headers })).status).toBe(401);
    }
  });

  it("extends a session that is used after the update age", async () => {
    const { sessionToken } = await loginToToken();
    const before = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
    await setSessionTimes(sessionToken, { updatedAt: before, expiresAt: new Date(Date.now() + 10 * 24 * 60 * 60 * 1000) });
    await verifySessionToken(sessionToken);
    const row = await findSessionRowByToken(sessionToken);
    expect((row?.expiresAt.getTime() ?? 0) - Date.now()).toBeGreaterThan(29 * 24 * 60 * 60 * 1000);
  });

  it("does not expose Better Auth native routes other than the Google callback", async () => {
    const paths = ["sign-in/email", "sign-in/social", "get-session", "sign-up/email", "change-password"];
    for (const path of paths) {
      for (const method of ["GET", "POST"]) {
        const res = await app.request(`/api/v1/auth/better/${path}`, {
          method,
          headers: { "content-type": "application/json" },
          body: method === "POST" ? JSON.stringify({ email: "a@example.com", password: "x", provider: "google" }) : undefined,
        });
        expect(res.status, `${method} ${path}`).toBe(404);
      }
    }
  });
});
