import { createHash, randomBytes, randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import app from "../../app.js";
import { env } from "../../shared/env.js";
import { cookieHeaderFrom, extractState, stubGoogleFetch } from "../../shared/google-login-stub.e2e.helpers.js";
import { registerOAuthClient } from "../auth/index.js";
import { deleteOAuthClientRows, expireAccessTokensOfClient, findPlayerRowsByEmail } from "../auth/testing.js";
import { KNOWN_RULES, listRoles } from "../rbac/index.js";
import { createHouseUser, deleteHouseUsers } from "./house-player.js";
import { cleanupHouseUserRows, findUserRowById, findUserRowsByEmail } from "./testing.js";

vi.mock("../../shared/env.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../shared/env.js")>();
  return { env: { ...actual.env } };
});

const mutableEnv = env as { -readonly [K in keyof typeof env]: (typeof env)[K] };

const REDIRECT_URI = "https://test.admin.local/auth/callback";
const BASE = "/api/v1/auth/better/oauth2";
const emails: string[] = [];
let inviter: { userId: string; sessionToken?: string };
let client: { clientId: string; clientSecret: string };

function relative(location: string): string {
  const url = new URL(location, "http://localhost");
  return `${url.pathname}${url.search}`;
}

function locationOf(response: Response): URL {
  return new URL(response.headers.get("location") ?? "", "http://localhost");
}

function newEmail() {
  const email = `standard-login-${randomUUID()}@example.com`;
  emails.push(email);
  return email;
}

async function signIn(email: string) {
  stubGoogleFetch(() => ({ sub: email, email, name: "Admin Login", picture: "https://example.com/a.png" }));
  const verifier = randomBytes(32).toString("base64url");
  const query = new URLSearchParams({
    client_id: client.clientId,
    redirect_uri: REDIRECT_URI,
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
      redirect_uri: REDIRECT_URI,
      client_id: client.clientId,
      client_secret: client.clientSecret,
      code: locationOf(callback).searchParams.get("code") ?? "",
      code_verifier: verifier,
    }).toString(),
  });
  expect(response.status).toBe(200);
  return (await response.json()) as { access_token: string; expires_in: number };
}

function me(token: string) {
  return app.request("/api/v1/admin/me", { headers: { authorization: `Bearer ${token}` } });
}

async function roleNameOf(email: string) {
  const [row] = await findUserRowsByEmail(email);
  const user = await findUserRowById(row!.id);
  return (await listRoles()).find((role) => role.id === user?.roleId)?.name;
}

async function invite(email: string) {
  const response = await app.request("/api/v1/admin/whitelist", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${inviter.sessionToken}` },
    body: JSON.stringify({ email, roleName: "Viewer" }),
  });
  expect(response.ok).toBe(true);
}

describe("後台走標準登入", () => {
  beforeAll(async () => {
    inviter = await createHouseUser({ rules: KNOWN_RULES.map((entry) => entry.rule) });
    client = await registerOAuthClient({ name: "parker-admin", redirectUris: [REDIRECT_URI] });
  });

  afterEach(async () => {
    mutableEnv.SUPER_ADMIN_EMAILS = "";
    vi.unstubAllGlobals();
    const used = emails.splice(0);
    const players = (await Promise.all(used.map(findPlayerRowsByEmail))).flat().map((row) => row.id);
    await cleanupHouseUserRows({ emails: used, userIds: players });
  });

  afterAll(async () => {
    await deleteOAuthClientRows([client.clientId]);
    await deleteHouseUsers([inviter.userId]);
  });

  it("白名單的人第一次直接進得去,token 效期 30 天,過期回 401", async () => {
    const email = newEmail();
    await invite(email);
    const token = await signIn(email);
    expect(token.expires_in).toBe(30 * 24 * 60 * 60);
    expect((await me(token.access_token)).status).toBe(200);
    expect(await roleNameOf(email)).toBe("Viewer");
    await expireAccessTokensOfClient(client.clientId);
    expect((await me(token.access_token)).status).toBe(401);
  });

  it("SUPER_ADMIN_EMAILS 的人第一次登入是 Owner", async () => {
    const email = newEmail();
    mutableEnv.SUPER_ADMIN_EMAILS = email;
    const token = await signIn(email);
    expect((await me(token.access_token)).status).toBe(200);
    expect(await roleNameOf(email)).toBe("Owner");
  });

  it("不在名單的人回 403,不留 User 紀錄,token 失效", async () => {
    const email = newEmail();
    const token = await signIn(email);
    expect((await me(token.access_token)).status).toBe(403);
    expect(await findUserRowsByEmail(email)).toEqual([]);
    expect((await me(token.access_token)).status).toBe(401);
  });

  it.each(["pending", "rejected"] as const)("以前 %s 的人沒有權限,加進白名單後登得進來", async (status) => {
    const user = await createHouseUser({ status });
    const email = user.email;
    emails.push(email);
    expect((await me((await signIn(email)).access_token)).status).toBe(403);
    await invite(email);
    expect((await me((await signIn(email)).access_token)).status).toBe(200);
    expect(await roleNameOf(email)).toBe("Viewer");
  });
});
