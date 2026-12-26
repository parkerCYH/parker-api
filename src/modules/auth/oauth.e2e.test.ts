import { createHash, randomBytes, randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import app from "../../app.js";
import { cookieHeaderFrom, extractState, stubGoogleFetch } from "../../shared/google-login-stub.e2e.helpers.js";
import { registerOAuthClient, rotateOAuthClientSecret, setOAuthClientRedirectUris } from "./index.js";
import {
  deleteOAuthClientRows,
  deletePlayerRowsById,
  expireVerificationsOfOAuthClient,
  findPlayerRowsByEmail,
} from "./testing.js";

const REDIRECT_URI = "https://test.cat-care.local/auth/callback";
const BASE = "/api/v1/auth/better/oauth2";
const emails: string[] = [];
const clientIds: string[] = [];

function relative(location: string): string {
  const url = new URL(location, "http://localhost");
  return `${url.pathname}${url.search}`;
}

function locationOf(response: Response): URL {
  return new URL(response.headers.get("location") ?? "", "http://localhost");
}

async function authorize(clientId: string, overrides: Record<string, string | undefined> = {}) {
  const verifier = randomBytes(32).toString("base64url");
  const params = {
    client_id: clientId,
    redirect_uri: REDIRECT_URI,
    response_type: "code",
    scope: "openid profile email",
    state: "app-state",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    ...overrides,
  };
  const query = new URLSearchParams(Object.entries(params).filter((e): e is [string, string] => e[1] !== undefined));
  const response = await app.request(`${BASE}/authorize?${query}`, { headers: { "sec-fetch-mode": "navigate" } });
  return { response, verifier };
}

async function startGoogle(authorizeResponse: Response) {
  const start = await app.request(relative(authorizeResponse.headers.get("location") ?? ""));
  return { start, google: locationOf(start) };
}

async function login(clientId: string, overrides: Record<string, string | undefined> = {}) {
  const email = `oauth-${randomUUID()}@example.com`;
  emails.push(email);
  stubGoogleFetch(() => ({ sub: email, email, name: "OAuth Player", picture: "https://example.com/a.png" }));
  const { response, verifier } = await authorize(clientId, overrides);
  const { start, google } = await startGoogle(response);
  const callback = await app.request(
    `/api/v1/auth/better/callback/google?code=fake&state=${extractState(google.toString())}`,
    { headers: { cookie: cookieHeaderFrom(start), "sec-fetch-mode": "navigate" } },
  );
  const code = locationOf(callback).searchParams.get("code") ?? "";
  return { email, verifier, code, google, start, callback };
}

function token(fields: Record<string, string>) {
  return app.request(`${BASE}/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", redirect_uri: REDIRECT_URI, ...fields }).toString(),
  });
}

async function register(redirectUri = REDIRECT_URI) {
  const client = await registerOAuthClient({ name: "test-app", redirectUris: [redirectUri] });
  clientIds.push(client.clientId);
  return { client_id: client.clientId, client_secret: client.clientSecret };
}

describe("standard login service", () => {
  afterEach(async () => {
    vi.unstubAllGlobals();
    for (const email of emails.splice(0)) {
      const rows = await findPlayerRowsByEmail(email);
      await deletePlayerRowsById(rows.map((row) => row.id));
    }
    await deleteOAuthClientRows(clientIds.splice(0));
  });

  it("creates the player and returns the players id, with an opaque token and no refresh token", async () => {
    const client = await register();
    const { email, code, verifier, google, callback } = await login(client.client_id);
    expect(google.host).toBe("accounts.google.com");
    expect(google.searchParams.get("prompt")).toBe("select_account");
    expect(google.searchParams.get("redirect_uri")).toContain("/api/v1/auth/better/callback/google");
    expect(locationOf(callback).searchParams.get("state")).toBe("app-state");
    expect(cookieHeaderFrom(callback)).not.toContain("session_token");

    const response = await token({ ...client, code, code_verifier: verifier });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { access_token: string; refresh_token?: string };
    expect(body.refresh_token).toBeUndefined();
    expect(body.access_token.split(".")).toHaveLength(1);

    const info = await app.request(`${BASE}/userinfo`, { headers: { authorization: `Bearer ${body.access_token}` } });
    const [player] = await findPlayerRowsByEmail(email);
    expect(await info.json()).toMatchObject({
      sub: player!.id,
      email,
      name: "OAuth Player",
      picture: "https://example.com/a.png",
    });
  });

  it("keeps no browser session when the app redirect URI ends with /complete", async () => {
    const redirectUri = "https://test.cat-care.local/auth/complete";
    const client = await register(redirectUri);
    const { callback } = await login(client.client_id, { redirect_uri: redirectUri });
    expect(locationOf(callback).pathname).toBe("/auth/complete");
    expect(cookieHeaderFrom(callback)).not.toContain("session_token");
  });

  it("never issues a refresh token when the app asks for offline_access", async () => {
    const client = await register();
    const { response } = await authorize(client.client_id, { scope: "openid offline_access" });
    const target = locationOf(response);
    expect(target.searchParams.get("error")).toBe("invalid_scope");
    expect(target.searchParams.get("code")).toBeNull();
  });

  it("rejects a request without PKCE", async () => {
    const client = await register();
    const { response } = await authorize(client.client_id, { code_challenge: undefined, code_challenge_method: undefined });
    expect(locationOf(response).searchParams.get("error")).toBe("invalid_request");
  });

  it.each([`${REDIRECT_URI}/`, `${REDIRECT_URI}?a=1`, "https://test.cat-care.local/other"])(
    "rejects redirect_uri %s",
    async (redirectUri) => {
      const client = await register();
      const { response } = await authorize(client.client_id, { redirect_uri: redirectUri });
      expect(locationOf(response).host).not.toBe("test.cat-care.local");
      expect(locationOf(response).pathname).not.toContain("oauth/login");
    },
  );

  it("rejects an unregistered app", async () => {
    const { response } = await authorize("nobody");
    expect(locationOf(response).searchParams.get("error")).toBe("invalid_client");
  });

  it("rejects a wrong secret, a reused code and an expired code", async () => {
    const client = await register();
    const first = await login(client.client_id);
    const wrong = await token({ ...client, client_secret: "nope", code: first.code, code_verifier: first.verifier });
    expect(await wrong.json()).toMatchObject({ error: "invalid_client" });

    const second = await login(client.client_id);
    const fields = { ...client, code: second.code, code_verifier: second.verifier };
    expect((await token(fields)).status).toBe(200);
    expect((await token(fields)).status).toBeGreaterThanOrEqual(400);

    const third = await login(client.client_id);
    await expireVerificationsOfOAuthClient(client.client_id);
    const expired = await token({ ...client, code: third.code, code_verifier: third.verifier });
    expect(expired.status).toBeGreaterThanOrEqual(400);
  });

  it("changes redirect URIs and rotates the secret", async () => {
    const client = await register();
    const next = "https://test.cat-care.local/next";
    expect(await setOAuthClientRedirectUris(client.client_id, [next])).toBe(true);
    expect((await authorize(client.client_id, { redirect_uri: next })).response.headers.get("location")).toContain(
      "oauth/login",
    );

    expect(await setOAuthClientRedirectUris(client.client_id, [REDIRECT_URI])).toBe(true);
    const rotated = (await rotateOAuthClientSecret(client.client_id))!;
    const { code, verifier } = await login(client.client_id);
    expect(await (await token({ ...client, code, code_verifier: verifier })).json()).toMatchObject({ error: "invalid_client" });
    const again = await login(client.client_id);
    const ok = await token({ ...client, client_secret: rotated, code: again.code, code_verifier: again.verifier });
    expect(ok.status).toBe(200);
  });

  it.each([
    ["access_denied", "access_denied"],
    ["server_error", "google_auth_failed"],
  ])("returns to the app when Google answers %s", async (googleError, expected) => {
    const client = await register();
    const { response } = await authorize(client.client_id);
    const { start, google } = await startGoogle(response);
    const callback = await app.request(
      `/api/v1/auth/better/callback/google?error=${googleError}&state=${extractState(google.toString())}`,
      { headers: { cookie: cookieHeaderFrom(start) } },
    );
    const back = locationOf(await app.request(relative(callback.headers.get("location") ?? "")));
    expect(`${back.origin}${back.pathname}`).toBe(REDIRECT_URI);
    expect(back.searchParams.get("error")).toBe(expected);
    expect(back.searchParams.get("state")).toBe("app-state");
  });

  it("returns to the app when the Google code exchange fails", async () => {
    const client = await register();
    const { response } = await authorize(client.client_id);
    const { start, google } = await startGoogle(response);
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 400 })));
    const callback = await app.request(
      `/api/v1/auth/better/callback/google?code=bad&state=${extractState(google.toString())}`,
      { headers: { cookie: cookieHeaderFrom(start) } },
    );
    const back = locationOf(await app.request(relative(callback.headers.get("location") ?? "")));
    expect(back.searchParams.get("error")).toBe("google_auth_failed");
  });

  it("does not redirect failures to an unregistered address", async () => {
    const client = await register();
    const res = await app.request(
      `/api/v1/auth/oauth/failed?client_id=${client.client_id}&redirect_uri=http://evil.example.com&error=x`,
    );
    expect(res.status).toBe(400);
  });

  it("returns 400 when Google calls back with a forged state", async () => {
    const client = await register();
    const { response } = await authorize(client.client_id);
    const { start } = await startGoogle(response);
    const callback = await app.request("/api/v1/auth/better/callback/google?code=fake&state=forged-state", {
      headers: { cookie: cookieHeaderFrom(start) },
    });
    const final = await app.request(relative(callback.headers.get("location") ?? ""));
    expect(final.status).toBe(400);
    expect(final.headers.get("location")).toBeNull();
  });

  it.each([
    ["no token", {}],
    ["an unknown token", { authorization: "Bearer unknown-token" }],
  ] as Array<[string, Record<string, string>]>)("rejects logout with %s", async (_label, headers) => {
    expect((await app.request("/api/v1/auth/logout", { method: "POST", headers })).status).toBe(401);
  });

  it("exposes no registration endpoint", async () => {
    for (const path of ["register", "create-client"]) {
      expect((await app.request(`${BASE}/${path}`, { method: "POST" })).status).toBe(404);
    }
  });
});
