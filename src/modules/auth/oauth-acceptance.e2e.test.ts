import { execFile } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { genericOAuth } from "better-auth/plugins";
import { afterEach, describe, expect, it, vi } from "vitest";
import app from "../../app.js";
import {
  cookieHeaderFrom,
  extractState,
  runGoogleLogin,
  stubGoogleFetch,
} from "../../shared/google-login-stub.e2e.helpers.js";
import { registerOAuthClient, setOAuthClientRedirectUris } from "./index.js";
import {
  deleteOAuthClientRows,
  deletePlayerRowsById,
  findPlayerRowsByEmail,
  listAuthLibraryEndpoints,
} from "./testing.js";

const REDIRECT_URI = "https://test.cat-care.local/auth/callback";
const AUTH = "/api/v1/auth";
const BASE = `${AUTH}/better/oauth2`;
const emails: string[] = [];
const clientIds: string[] = [];

const root = fileURLToPath(new URL("../../../", import.meta.url));

async function cli(...args: string[]) {
  const { stdout } = await promisify(execFile)("node_modules/.bin/tsx", ["scripts/oauth-client.ts", ...args], {
    cwd: root,
  });
  return stdout;
}

const request = (path: string, init?: RequestInit) => app.request(path, init);

function locationOf(response: Response): URL {
  return new URL(response.headers.get("location") ?? "", "http://localhost");
}

function relative(url: URL): string {
  return `${url.pathname}${url.search}`;
}

function newProfile() {
  const email = `oauth-qa-${randomUUID()}@example.com`;
  emails.push(email);
  const profile = { sub: email, email, name: "QA OAuth Player", picture: "https://example.com/q.png" };
  stubGoogleFetch(() => profile);
  return profile;
}

async function register(redirectUri = REDIRECT_URI) {
  const client = await registerOAuthClient({ name: "test-app", redirectUris: [redirectUri] });
  clientIds.push(client.clientId);
  return { client_id: client.clientId, client_secret: client.clientSecret };
}

async function authorize(clientId: string, overrides: Record<string, string> = {}, cookie = "") {
  const verifier = randomBytes(32).toString("base64url");
  const query = new URLSearchParams({
    client_id: clientId,
    redirect_uri: REDIRECT_URI,
    response_type: "code",
    scope: "openid profile email",
    state: "app-state",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    ...overrides,
  });
  const response = await request(`${BASE}/authorize?${query}`, {
    headers: { "sec-fetch-mode": "navigate", cookie },
  });
  return { response, verifier };
}

async function login(clientId: string, overrides: Record<string, string> = {}) {
  const { response, verifier } = await authorize(clientId, overrides);
  const start = await request(relative(locationOf(response)));
  const google = locationOf(start);
  const callback = await request(`${AUTH}/better/callback/google?code=fake&state=${extractState(google.toString())}`, {
    headers: { cookie: cookieHeaderFrom(start), "sec-fetch-mode": "navigate" },
  });
  return { verifier, google, start, callback, code: locationOf(callback).searchParams.get("code") ?? "" };
}

function token(fields: Record<string, string>) {
  return request(`${BASE}/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", redirect_uri: REDIRECT_URI, ...fields }).toString(),
  });
}

async function userInfo(accessToken: string) {
  const response = await request(`${BASE}/userinfo`, { headers: { authorization: `Bearer ${accessToken}` } });
  return (await response.json()) as { sub: string };
}

describe("#204 acceptance", () => {
  afterEach(async () => {
    vi.unstubAllGlobals();
    for (const email of emails.splice(0)) {
      const rows = await findPlayerRowsByEmail(email);
      await deletePlayerRowsById(rows.map((row) => row.id));
    }
    await deleteOAuthClientRows(clientIds.splice(0));
  });

  it("gives a player of the old login the same id through the new login", async () => {
    newProfile();
    const old = await runGoogleLogin(request, {
      startPath: `${AUTH}/google`,
    });
    expect(old.start.status).toBe(400);
    const started = await request(`${AUTH}/google`, { headers: { referer: "http://test.cat-care.local/" } });
    const oldCallback = await request(
      `${AUTH}/better/callback/google?code=fake&state=${extractState(started.headers.get("location") ?? "")}`,
      { headers: { cookie: cookieHeaderFrom(started) } },
    );
    const complete = await request(relative(locationOf(oldCallback)), {
      headers: { cookie: cookieHeaderFrom(started, oldCallback) },
    });
    const exchanged = await request(`${AUTH}/exchange`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: locationOf(complete).searchParams.get("code") }),
    });
    const { playerId, sessionToken } = (await exchanged.json()) as { playerId: string; sessionToken: string };

    const client = await register();
    const next = await login(client.client_id);
    const issued = await token({ ...client, code: next.code, code_verifier: next.verifier });
    const { access_token } = (await issued.json()) as { access_token: string };
    expect((await userInfo(access_token)).sub).toBe(playerId);
    expect((await findPlayerRowsByEmail(emails[0]!)).map((row) => row.id)).toEqual([playerId]);
    expect(next.google.searchParams.get("redirect_uri")).toBe(
      locationOf(started).searchParams.get("redirect_uri"),
    );

    const me = await request(`${AUTH}/me`, { headers: { authorization: `Bearer ${sessionToken}` } });
    expect(me.status).toBe(200);
  });

  it.each(["/api/v1/auth/google", "/api/v1/admin/login/google", "new login"])(
    "goes to Google again with the cookies left in the browser after %s",
    async (flow) => {
      newProfile();
      const client = await register();
      let cookie: string;
      if (flow === "new login") {
        const first = await login(client.client_id);
        cookie = cookieHeaderFrom(first.start, first.callback);
      } else {
        const { start, callback, complete } = await runGoogleLogin(request, {
          startPath: flow,
          referer: "http://test.cat-care.local/",
        });
        cookie = cookieHeaderFrom(start, callback!, complete!);
      }
      expect(cookie).not.toContain("session_token");

      const { response } = await authorize(client.client_id, {}, cookie);
      expect(locationOf(response).pathname).toBe(`${AUTH}/oauth/login`);
      const google = locationOf(await request(relative(locationOf(response)), { headers: { cookie } }));
      expect(google.host).toBe("accounts.google.com");
      expect(google.searchParams.get("prompt")).toBe("select_account");
    },
  );

  it.each(["http://test.cat-care.local/auth/callback", `${REDIRECT_URI}/extra`, "https://test.cat-care.local/auth"])(
    "answers with an error and no code for redirect_uri %s",
    async (redirectUri) => {
      const client = await register();
      const { response } = await authorize(client.client_id, { redirect_uri: redirectUri });
      expect(response.status).toBe(302);
      expect(locationOf(response).searchParams.get("error")).toMatch(/^invalid_(redirect|request)$/);
      expect(locationOf(response).searchParams.get("code")).toBeNull();
    },
  );

  it("refuses the token when redirect_uri or the PKCE verifier differs, or the code is used twice", async () => {
    const client = await register();
    const attempts: Record<string, string>[] = [
      { redirect_uri: `${REDIRECT_URI}/` },
      { code_verifier: randomBytes(32).toString("base64url") },
      { code_verifier: "" },
    ];
    for (const override of attempts) {
      newProfile();
      const { code, verifier } = await login(client.client_id);
      const response = await token({ ...client, code, code_verifier: verifier, ...override });
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(await response.json()).not.toHaveProperty("access_token");
    }

    newProfile();
    const { code, verifier } = await login(client.client_id);
    const fields = { ...client, code, code_verifier: verifier };
    expect((await token(fields)).status).toBe(200);
    const reused = await token(fields);
    expect(reused.status).toBeGreaterThanOrEqual(400);
    expect(await reused.json()).toMatchObject({ error: "invalid_grant" });
  });

  it("gives no refresh token even when offline_access is sent to the token endpoint", async () => {
    const client = await register();
    newProfile();
    const { code, verifier } = await login(client.client_id);
    const response = await token({ ...client, code, code_verifier: verifier, scope: "openid offline_access" });
    expect(await response.json()).not.toHaveProperty("refresh_token");

    const refresh = await token({ ...client, grant_type: "refresh_token", refresh_token: "anything" });
    expect(refresh.status).toBeGreaterThanOrEqual(400);
    expect(await refresh.json()).not.toHaveProperty("access_token");
  });

  it("serves only authorize, token and userinfo out of every OAuth endpoint the library defines", async () => {
    const endpoints = listAuthLibraryEndpoints().filter((e) => /oauth2|register|client|consent/.test(e.path));
    expect(endpoints.map((e) => e.path)).toContain("/oauth2/register");

    const served: string[] = [];
    for (const { method, path } of endpoints) {
      const response = await request(`${AUTH}/better${path}`, { method });
      if (response.status !== 404) served.push(`${method} ${path}`);
    }
    expect(served.sort()).toEqual(["GET /oauth2/authorize", "GET /oauth2/userinfo", "POST /oauth2/token"]);
  });

  it("returns to the app with its state when the Google code exchange fails", async () => {
    const client = await register();
    const { response } = await authorize(client.client_id);
    const start = await request(relative(locationOf(response)));
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 400 })));
    const callback = await request(
      `${AUTH}/better/callback/google?code=bad&state=${extractState(start.headers.get("location") ?? "")}`,
      { headers: { cookie: cookieHeaderFrom(start) } },
    );
    const back = locationOf(await request(relative(locationOf(callback))));
    expect(`${back.origin}${back.pathname}`).toBe(REDIRECT_URI);
    expect(back.searchParams.get("error")).toBe("google_auth_failed");
    expect(back.searchParams.get("state")).toBe("app-state");
  });

  it("registers an app, changes its redirect URI and rotates its secret through the command", async () => {
    const created = await cli("create", "test-app", REDIRECT_URI);
    const client = {
      client_id: /client_id: (\S+)/.exec(created)![1]!,
      client_secret: /client_secret: (\S+)/.exec(created)![1]!,
    };
    clientIds.push(client.client_id);

    const next = "https://test.cat-care.local/next";
    expect(await cli("set-redirects", client.client_id, next)).toContain("redirect URIs updated");
    const refused = await authorize(client.client_id);
    expect(locationOf(refused.response).searchParams.get("error")).toBe("invalid_redirect");
    await cli("set-redirects", client.client_id, REDIRECT_URI);

    const rotated = /client_secret: (\S+)/.exec(await cli("rotate-secret", client.client_id))![1]!;
    expect(rotated).not.toBe(client.client_secret);
    newProfile();
    const { code, verifier } = await login(client.client_id);
    const response = await token({ ...client, client_secret: rotated, code, code_verifier: verifier });
    expect(response.status).toBe(200);
    await expect(cli("rotate-secret", "nobody")).rejects.toMatchObject({ code: 1 });
  });

  it("works with a Better Auth generic-oauth app that opens its own session", async () => {
    const issuer = "http://localhost:3000";
    const appOrigin = "https://test.cat-care.local";
    const client = await register();
    const db: Record<string, Record<string, unknown>[]> = { user: [], session: [], account: [], verification: [] };
    const appAuth = betterAuth({
      baseURL: appOrigin,
      secret: "qa-app-secret-0123456789abcdef0123456789",
      database: memoryAdapter(db),
      plugins: [
        genericOAuth({
          config: [
            {
              providerId: "parker",
              clientId: client.client_id,
              clientSecret: client.client_secret,
              authorizationUrl: `${issuer}${BASE}/authorize`,
              tokenUrl: `${issuer}${BASE}/token`,
              userInfoUrl: `${issuer}${BASE}/userinfo`,
              scopes: ["openid", "profile", "email"],
              pkce: true,
              accountSubject: ({ profile }) => String(profile.sub),
            },
          ],
        }),
      ],
    });
    const started = await appAuth.handler(
      new Request(`${appOrigin}/api/auth/sign-in/social`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: appOrigin },
        body: JSON.stringify({ provider: "parker", callbackURL: "/home" }),
      }),
    );
    const authorizeUrl = new URL(((await started.json()) as { url: string }).url);
    const redirectUri = authorizeUrl.searchParams.get("redirect_uri")!;
    await setOAuthClientRedirectUris(client.client_id, [redirectUri]);

    const profile = newProfile();
    const toLogin = await request(relative(authorizeUrl), { headers: { "sec-fetch-mode": "navigate" } });
    const start = await request(relative(locationOf(toLogin)));
    const callback = await request(
      `${AUTH}/better/callback/google?code=fake&state=${extractState(start.headers.get("location") ?? "")}`,
      { headers: { cookie: cookieHeaderFrom(start), "sec-fetch-mode": "navigate" } },
    );

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const outgoing = new Request(input, init);
        return app.request(relative(new URL(outgoing.url)), outgoing);
      }),
    );
    const finished = await appAuth.handler(
      new Request(locationOf(callback), { headers: { cookie: cookieHeaderFrom(started) } }),
    );
    expect(finished.headers.get("location")).toBe("/home");
    expect(cookieHeaderFrom(finished)).toContain("session_token");
    const [player] = await findPlayerRowsByEmail(profile.email);
    expect(db.account).toMatchObject([{ providerId: "parker", accountId: player!.id }]);
    expect(db.user).toMatchObject([{ email: profile.email, name: profile.name, image: profile.picture }]);
  });

  it("migration 0023 only creates new tables and constraints on them", () => {
    const sql = readFileSync(new URL("../../../drizzle/0023_watery_goliath.sql", import.meta.url), "utf8");
    const statements = sql.split("--> statement-breakpoint").map((statement) => statement.trim());
    const created = statements.flatMap((statement) => /^CREATE TABLE ("[^"]+"\."[^"]+")/.exec(statement)?.[1] ?? []);
    expect(created).toHaveLength(7);
    for (const statement of statements) {
      const target = /^(?:CREATE TABLE|ALTER TABLE) ("[^"]+"\."[^"]+")/.exec(statement)?.[1]
        ?? /^CREATE (?:UNIQUE )?INDEX "[^"]+" ON ("[^"]+"\."[^"]+")/.exec(statement)?.[1];
      expect(created).toContain(target);
      expect(statement).not.toMatch(/\b(DROP|RENAME|TRUNCATE|DELETE FROM|UPDATE ")/);
    }
  });
});
