import { createHash, randomBytes, randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import app from "../../app.js";
import { cookieHeaderFrom, extractState, stubGoogleFetch } from "../../shared/google-login-stub.e2e.helpers.js";
import { registerOAuthClient } from "../auth/index.js";
import { deleteOAuthClientRows, findPlayerRowsByEmail, listAccessTokenExpiries } from "../auth/testing.js";
import { KNOWN_RULES } from "../rbac/index.js";
import { createHouseUser, deleteHouseUsers } from "./house-player.js";
import { cleanupHouseUserRows } from "./testing.js";

const BASE = "/api/v1/auth/better/oauth2";
const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
const clientIds: string[] = [];
const emails: string[] = [];
let inviter: { userId: string; sessionToken?: string };

type Client = { clientId: string; clientSecret: string; redirectUri: string };

async function newClient(name: string): Promise<Client> {
  const redirectUri = `https://${randomUUID()}.example.com/auth/callback`;
  const client = await registerOAuthClient({ name, redirectUris: [redirectUri] });
  clientIds.push(client.clientId);
  return { ...client, redirectUri };
}

function relative(location: string): string {
  const url = new URL(location, "http://localhost");
  return `${url.pathname}${url.search}`;
}

function locationOf(response: Response): URL {
  return new URL(response.headers.get("location") ?? "", "http://localhost");
}

async function signIn(client: Client, email: string) {
  stubGoogleFetch(() => ({ sub: email, email, name: "Admin Login", picture: "https://example.com/a.png" }));
  const verifier = randomBytes(32).toString("base64url");
  const query = new URLSearchParams({
    client_id: client.clientId,
    redirect_uri: client.redirectUri,
    response_type: "code",
    scope: "openid profile email",
    state: "app-state",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
  });
  const authorize = await app.request(`${BASE}/authorize?${query}`, { headers: { "sec-fetch-mode": "navigate" } });
  const start = await app.request(relative(authorize.headers.get("location") ?? ""));
  const callback = await app.request(
    `/api/v1/auth/better/callback/google?code=fake&state=${extractState(locationOf(start).toString())}`,
    { headers: { cookie: cookieHeaderFrom(start), "sec-fetch-mode": "navigate" } },
  );
  const response = await app.request(`${BASE}/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      redirect_uri: client.redirectUri,
      client_id: client.clientId,
      client_secret: client.clientSecret,
      code: locationOf(callback).searchParams.get("code") ?? "",
      code_verifier: verifier,
    }).toString(),
  });
  expect(response.status).toBe(200);
  return (await response.json()) as { access_token: string; expires_in: number; refresh_token?: string };
}

function call(path: string, token: string) {
  return app.request(path, { headers: { authorization: `Bearer ${token}` } });
}

async function invite(email: string) {
  const response = await app.request("/api/v1/admin/whitelist", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${inviter.sessionToken}` },
    body: JSON.stringify({ email, roleName: "Viewer" }),
  });
  expect(response.ok).toBe(true);
}

async function approvedEmails() {
  const response = await call("/api/v1/admin/users?status=approved", inviter.sessionToken!);
  expect(response.status).toBe(200);
  return ((await response.json()) as { email: string }[]).map((user) => user.email);
}

describe("後台標準登入驗收", () => {
  beforeAll(async () => {
    inviter = await createHouseUser({ rules: KNOWN_RULES.map((entry) => entry.rule) });
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    const used = emails.splice(0);
    const players = (await Promise.all(used.map(findPlayerRowsByEmail))).flat().map((row) => row.id);
    await cleanupHouseUserRows({ emails: used, userIds: players });
  });

  afterAll(async () => {
    await deleteOAuthClientRows(clientIds);
    await deleteHouseUsers([inviter.userId]);
  });

  it("資料庫裡的到期時間是 30 天後,使用 token 不會往後延,不發 refresh token", async () => {
    const client = await newClient("parker-admin");
    const email = `acceptance-${randomUUID()}@example.com`;
    emails.push(email);
    await invite(email);
    const before = Date.now();
    const token = await signIn(client, email);
    const after = Date.now();
    expect(token.refresh_token).toBeUndefined();
    const [expiresAt] = await listAccessTokenExpiries(client.clientId);
    expect(expiresAt!.getTime()).toBeGreaterThanOrEqual(before + THIRTY_DAYS_MS - 1000);
    expect(expiresAt!.getTime()).toBeLessThanOrEqual(after + THIRTY_DAYS_MS + 1000);
    expect((await call("/api/v1/admin/me", token.access_token)).status).toBe(200);
    expect((await call("/api/v1/admin/users", token.access_token)).status).toBe(200);
    expect(await listAccessTokenExpiries(client.clientId)).toEqual([expiresAt]);
  });

  it("走完整授權流程發給別的 app 的 token 被後台 API 擋下,有 Role 的同一個人也一樣", async () => {
    const admin = await newClient("parker-admin");
    const other = await newClient("cat-care");
    const email = `acceptance-${randomUUID()}@example.com`;
    emails.push(email);
    await invite(email);
    const adminToken = await signIn(admin, email);
    expect((await call("/api/v1/admin/me", adminToken.access_token)).status).toBe(200);
    const otherToken = await signIn(other, email);
    expect(otherToken.expires_in).toBeLessThan(30 * 24 * 60 * 60);
    for (const path of ["/api/v1/admin/me", "/api/v1/admin/users", "/api/v1/admin/whitelist", "/api/v1/admin/roles"]) {
      expect((await call(path, otherToken.access_token)).status).toBe(401);
    }
  });

  it.each(["pending", "rejected"] as const)("以前 %s 的人進得來以後列在使用者頁,之前不列", async (status) => {
    const client = await newClient("parker-admin");
    const user = await createHouseUser({ status });
    emails.push(user.email);
    expect(await approvedEmails()).not.toContain(user.email);
    await invite(user.email);
    const token = await signIn(client, user.email);
    const me = await call("/api/v1/admin/me", token.access_token);
    expect(await me.json()).toMatchObject({ email: user.email, status: "approved" });
    expect(await approvedEmails()).toContain(user.email);
  });
});
