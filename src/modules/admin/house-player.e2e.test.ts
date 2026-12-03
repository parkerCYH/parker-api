import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import app from "../../app.js";
import { seedFixedHousePlayer } from "../../shared/seed-fixed-house-player.js";
import { createRole, deleteRole, findRoleByName, KNOWN_RULES, listRoles, listRulesForRole, removeRuleFromRole } from "../rbac/index.js";
import { getPlayerByEmail } from "../auth/index.js";
import { deletePlayerRowsById, findPlayerRowsByEmail } from "../auth/testing.js";
import { cleanupCatCareRows, findCatIdsOfPlayers } from "../cat-care/testing.js";
import {
  cleanupHouseUserRows,
  countLoginCodesOfUsers,
  expireLoginCodesOfUser,
  failNextUserInsertInTransaction,
  findUserRowById,
  findUserRowsByEmail,
  findUserRowsByName,
  listRefreshTokenRowsOfUser,
  markUserRejectedWithoutRole,
  spyOnHouseUserTransaction,
} from "./testing.js";
import { rejectUser, updateUserRole } from "./repository.js";

const ALL_RULES = KNOWN_RULES.map((entry) => entry.rule);

const createdUserIds = new Set<string>();
const createdUserEmails = new Set<string>();
const createdPlayerEmails = new Set<string>();
const createdRoleIds = new Set<string>();
const createdRoleNames = new Set<string>();

async function trackCreated(res: Response) {
  if (res.status !== 201) return;
  const created = (await res.clone().json()) as { userId?: string; email?: string; roleId?: string };
  if (created.userId) createdUserIds.add(created.userId);
  if (created.email) createdUserEmails.add(created.email);
  if (created.roleId) createdRoleIds.add(created.roleId);
}

afterAll(async () => {
  const userIds = new Set(createdUserIds);
  for (const email of createdUserEmails) {
    for (const row of await findUserRowsByEmail(email)) userIds.add(row.id);
  }
  const playerIds: string[] = [];
  for (const email of createdPlayerEmails) {
    for (const row of await findPlayerRowsByEmail(email)) playerIds.push(row.id);
  }
  const catIds = await findCatIdsOfPlayers(playerIds);
  await cleanupCatCareRows({ catIds, playerIds });
  await deletePlayerRowsById(playerIds);
  await cleanupHouseUserRows({ emails: [...createdUserEmails], userIds: [...userIds] });
  for (const name of createdRoleNames) {
    const role = await findRoleByName(name);
    if (role) createdRoleIds.add(role.id);
  }
  for (const roleId of createdRoleIds) await deleteRole(roleId);
});

interface Created {
  userId: string;
  email: string;
  name: string;
  status: "pending" | "approved" | "rejected";
  password: string;
  roleId?: string;
  roleName?: string;
  rules: string[];
}

interface Approved {
  accessToken: string;
  refreshToken: string;
  user: { id: string; email: string; name: string; avatarUrl: string | null; status: string };
}

function post(path: string, body: unknown, headers: Record<string, string> = {}) {
  return app.request(path, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

async function createUserRaw(body: Record<string, unknown> = {}) {
  const res = await post("/api/v1/admin/house-player", body);
  await trackCreated(res);
  return res;
}

async function createUser(body: Record<string, unknown> = {}): Promise<Created> {
  const res = await createUserRaw(body);
  expect(res.status).toBe(201);
  return (await res.json()) as Created;
}

function login(email: string, password: string) {
  return post("/api/v1/admin/house-player/login", { email, password });
}

async function loginApproved(created: Created): Promise<Approved> {
  const res = await login(created.email, created.password);
  expect(res.status).toBe(200);
  return (await res.json()) as Approved;
}

function adminGet(path: string, token: string, method = "GET") {
  return app.request(`/api/v1/admin${path}`, { method, headers: { authorization: `Bearer ${token}` } });
}

function loginCode(userId: string) {
  return post("/api/v1/admin/house-player/login-code", { userId });
}

function exchange(code: string) {
  return post("/api/v1/admin/login/exchange", { code });
}

async function googleLogin(profile: { sub: string; email: string; name: string }) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("https://oauth2.googleapis.com/token")) {
        return new Response(JSON.stringify({ access_token: "fake-google-access-token" }), { status: 200 });
      }
      if (url.startsWith("https://www.googleapis.com/oauth2/v3/userinfo")) {
        return new Response(JSON.stringify({ ...profile, picture: "https://example.com/avatar.png" }), {
          status: 200,
        });
      }
      throw new Error(`unexpected fetch to ${url}`);
    }),
  );
  const start = await app.request("/api/v1/admin/login/google");
  const cookie = start.headers.get("set-cookie") ?? "";
  const state = new URL(start.headers.get("location") ?? "").searchParams.get("state") ?? "";
  const callback = await app.request(`/api/v1/admin/login/google/callback?code=fake-code&state=${state}`, {
    headers: { cookie },
  });
  const redirect = new URL(callback.headers.get("location") ?? "");
  return {
    status: redirect.searchParams.get("status"),
    code: redirect.searchParams.get("code"),
    userId: redirect.searchParams.get("userId"),
  };
}

function googleProfile(label: string) {
  const id = randomUUID();
  return { sub: `google-${label}-${id}`, email: `${label}-${id}@example.com`, name: `Google ${label}` };
}

async function createGoogleOnlyUser(label: string) {
  const profile = googleProfile(label);
  createdUserEmails.add(profile.email);
  const result = await googleLogin(profile);
  expect(result.status).toBe("pending");
  return { profile, userId: result.userId as string };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const RULE_PROBES: Record<string, { call: (token: string) => Response | Promise<Response>; allowed: number }> = {
  "admin.users.view": { call: (token) => adminGet("/users", token), allowed: 200 },
  "admin.users.approve": {
    call: (token) => adminGet(`/users/${randomUUID()}/reject`, token, "POST"),
    allowed: 404,
  },
  "admin.whitelist.manage": { call: (token) => adminGet("/whitelist", token), allowed: 200 },
  "rbac.roles.manage": { call: (token) => adminGet("/roles", token), allowed: 200 },
  "admin.catCare.viewAll": { call: (token) => adminGet("/cat-care/cats", token), allowed: 200 },
};

describe("House Player User login by status", () => {
  it("approved: returns the same shape as /login/exchange, access token works, refresh token refreshes", async () => {
    const created = await createUser({ rules: ["admin.users.view"] });
    const session = await loginApproved(created);
    expect(Object.keys(session).sort()).toEqual(["accessToken", "refreshToken", "user"]);
    expect(session.user).toMatchObject({ id: created.userId, email: created.email, status: "approved" });

    const code = (await (await loginCode(created.userId)).json()) as { code: string };
    const viaExchange = (await (await exchange(code.code)).json()) as Approved;
    expect(Object.keys(viaExchange).sort()).toEqual(Object.keys(session).sort());
    expect(Object.keys(viaExchange.user).sort()).toEqual(Object.keys(session.user).sort());

    expect((await adminGet("/users", session.accessToken)).status).toBe(200);
    const refreshRes = await post("/api/v1/admin/refresh", { refreshToken: session.refreshToken });
    expect(refreshRes.status).toBe(200);
    const refreshed = (await refreshRes.json()) as { accessToken: string };
    expect((await adminGet("/users", refreshed.accessToken)).status).toBe(200);
  });

  it.each(["pending", "rejected"] as const)("%s: pending with own userId, no tokens", async (status) => {
    const created = await createUser({ status });
    const res = await login(created.email, created.password);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "pending", userId: created.userId });
    const tokens = await listRefreshTokenRowsOfUser(created.userId);
    expect(tokens).toHaveLength(0);
  });

  it("matches Google login: pending and rejected Users both come back pending", async () => {
    const pending = await createGoogleOnlyUser("pending");
    const rejected = await createGoogleOnlyUser("rejected");
    await rejectUser(rejected.userId);
    const pendingAgain = await googleLogin(pending.profile);
    const rejectedAgain = await googleLogin(rejected.profile);
    expect(pendingAgain).toEqual({ status: "pending", code: null, userId: pending.userId });
    expect(rejectedAgain).toEqual({ status: "pending", code: null, userId: rejected.userId });

    const housePending = await createUser({ status: "pending" });
    const houseRejected = await createUser({ status: "rejected" });
    expect(await (await login(housePending.email, housePending.password)).json()).toMatchObject({ status: "pending" });
    expect(await (await login(houseRejected.email, houseRejected.password)).json()).toMatchObject({
      status: "pending",
    });
  });

  it("gives identical errors for unknown email, wrong password, no password, in every status", async () => {
    const approved = await createUser();
    const pending = await createUser({ status: "pending" });
    const rejected = await createUser({ status: "rejected" });
    const googleOnly = await createGoogleOnlyUser("nopassword");

    const responses = await Promise.all([
      login(`nobody-${randomUUID()}@test.parker.local`, "fake-password"),
      login(approved.email, "wrong-password"),
      login(pending.email, "wrong-password"),
      login(rejected.email, "wrong-password"),
      login(googleOnly.profile.email, "fake-password"),
    ]);
    const bodies = await Promise.all(responses.map((res) => res.text()));
    for (const res of responses) expect(res.status).toBe(401);
    for (const body of bodies) expect(body).toBe(bodies[0]);
  });
});

describe("House Player User creation", () => {
  it.each(ALL_RULES)("rule %s alone allows only its own API", async (rule) => {
    const only = await loginApproved(await createUser({ rules: [rule] }));
    const probe = RULE_PROBES[rule];
    expect((await probe.call(only.accessToken)).status).toBe(probe.allowed);

    const others = ALL_RULES.filter((other) => other !== rule);
    const missing = await loginApproved(await createUser({ rules: others }));
    expect((await probe.call(missing.accessToken)).status).toBe(403);
  });

  it("approved without rules logs in but every admin API is blocked", async () => {
    const created = await createUser();
    expect(created.rules).toEqual([]);
    const session = await loginApproved(created);
    for (const probe of Object.values(RULE_PROBES)) {
      expect((await probe.call(session.accessToken)).status).toBe(403);
    }
  });

  it("gives each approved identity its own Role and reports it", async () => {
    const first = await createUser({ rules: ["admin.users.view"] });
    const second = await createUser({ rules: ["admin.users.view"] });
    expect(first.roleId).toBeTruthy();
    expect(first.roleId).not.toBe(second.roleId);
    expect(first.roleName).not.toBe(second.roleName);
    expect(await listRulesForRole(first.roleId as string)).toEqual(["admin.users.view"]);
    const pending = await createUser({ status: "pending" });
    expect(pending.roleId).toBeUndefined();
    expect(pending.status).toBe("pending");
  });

  it("rejects unknown rules, mixed rules, and rules on pending or rejected, writing nothing", async () => {
    const transaction = await spyOnHouseUserTransaction();
    const name = `Rejected ${randomUUID()}`;
    const bad = [
      { rules: ["not.a.rule"] },
      { rules: ["admin.users.view", "not.a.rule"] },
      { status: "pending", rules: ["admin.users.view"] },
      { status: "rejected", rules: ["admin.users.view"] },
    ];
    for (const body of bad) {
      const res = await createUserRaw({ ...body, name });
      expect(res.status).toBe(400);
    }
    expect(transaction).not.toHaveBeenCalled();
    expect(await findUserRowsByName(name)).toHaveLength(0);
  });

  it("leaves no User, Role or Rule when the User insert fails", async () => {
    const name = `Failing ${randomUUID()}`;
    const fault = await failNextUserInsertInTransaction();
    const res = await createUserRaw({ name, rules: ["admin.users.view"] });
    expect(res.status).toBe(500);
    expect(fault.createdRoleName).toBeTruthy();
    expect(await findRoleByName(fault.createdRoleName as string)).toBeUndefined();
    expect(await findUserRowsByName(name)).toHaveLength(0);
  });
});

describe("House Player User one-time login code", () => {
  it("exchanges once, then fails; expired fails", async () => {
    const created = await createUser();
    const { code } = (await (await loginCode(created.userId)).json()) as { code: string };
    const first = await exchange(code);
    expect(first.status).toBe(200);
    expect(((await first.json()) as Approved).user.id).toBe(created.userId);
    expect((await exchange(code)).status).not.toBe(200);

    const expiring = (await (await loginCode(created.userId)).json()) as { code: string };
    await expireLoginCodesOfUser(created.userId);
    expect((await exchange(expiring.code)).status).not.toBe(200);
  });

  it("refuses real Users and unapproved House Players and stores nothing", async () => {
    const real = await createGoogleOnlyUser("real");
    const role = await createRole(`real-role-${randomUUID()}`);
    createdRoleIds.add(role.id);
    await updateUserRole(real.userId, { roleId: role.id, approvedBy: real.userId, approvedAt: new Date() });
    const pending = await createUser({ status: "pending" });
    const rejected = await createUser({ status: "rejected" });

    expect((await loginCode(real.userId)).status).toBe(403);
    expect((await loginCode(pending.userId)).status).toBe(409);
    expect((await loginCode(rejected.userId)).status).toBe(409);
    expect((await loginCode(randomUUID())).status).toBe(404);

    expect(await countLoginCodesOfUsers([real.userId, pending.userId, rejected.userId])).toBe(0);
  });
});

describe("environment gate", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  async function freshApp(env: Record<string, string>) {
    vi.resetModules();
    for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
    return (await import("../../app.js")).default;
  }

  async function statusesOf(target: typeof app) {
    const send = async (path: string, body: unknown) => {
      const res = await target.request(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      await trackCreated(res);
      return res;
    };
    return [
      (await send("/api/v1/admin/house-player/login", { email: approved.email, password: approved.password })).status,
      (await send("/api/v1/admin/house-player", {})).status,
      (await send("/api/v1/admin/house-player/login-code", { userId: approved.userId })).status,
    ];
  }

  let approved: Created;

  beforeAll(async () => {
    approved = await createUser();
  });

  it("has no routes when the switch is off, VERCEL_ENV is production, or only NODE_ENV is production", async () => {
    expect(await statusesOf(await freshApp({ HOUSE_PLAYER_ENABLED: "" }))).toEqual([404, 404, 404]);
    expect(await statusesOf(await freshApp({ HOUSE_PLAYER_ENABLED: "true", VERCEL_ENV: "production" }))).toEqual([
      404, 404, 404,
    ]);
    expect(await statusesOf(await freshApp({ HOUSE_PLAYER_ENABLED: "true", NODE_ENV: "production" }))).toEqual([
      404, 404, 404,
    ]);
  });

  it("has routes when the switch is on in a non-production environment", async () => {
    expect(await statusesOf(await freshApp({ HOUSE_PLAYER_ENABLED: "true" }))).toEqual([200, 201, 200]);
  });
});

describe("password storage, responses and logs", () => {
  it("keeps the hash out of responses and logs, plaintext only in the create response", async () => {
    const info = vi.spyOn(console, "info");
    const created = await createUser({ rules: ALL_RULES });
    const loginRes = await login(created.email, created.password);
    const loginText = await loginRes.text();
    const token = (JSON.parse(loginText) as Approved).accessToken;

    const listText = await (await adminGet("/users", token)).text();
    const approvedTarget = await createUser({ status: "pending" });
    const rejectedTarget = await createUser({ status: "pending" });
    const approveRes = await app.request(`/api/v1/admin/users/${approvedTarget.userId}/approve`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ roleName: "Viewer" }),
    });
    expect(approveRes.status).toBe(200);
    const rejectRes = await adminGet(`/users/${rejectedTarget.userId}/reject`, token, "POST");
    expect(rejectRes.status).toBe(200);
    const approveText = await approveRes.text();
    const rejectText = await rejectRes.text();
    for (const text of [loginText, listText, approveText, rejectText]) {
      expect(text).not.toContain("scrypt$");
      expect(text).not.toContain("passwordHash");
      expect(text).not.toContain(created.password);
    }
    for (const text of [approveText, rejectText]) {
      expect(text).not.toContain(approvedTarget.password);
      expect(text).not.toContain(rejectedTarget.password);
    }

    const row = (await findUserRowById(created.userId))!;
    expect(row.passwordHash).toMatch(/^scrypt\$/);
    expect(JSON.stringify(row)).not.toContain(created.password);

    const logged = info.mock.calls.map((call) => call.join(" "));
    expect(logged.some((line) => line.includes("house-player login") && line.includes(created.userId))).toBe(true);
    for (const line of logged) {
      expect(line).not.toContain("scrypt$");
      expect(line).not.toContain(created.password);
    }
  });
});

describe("Player and User tokens do not cross", () => {
  async function createPlayerSession() {
    const res = await app.request("/api/v1/auth/house-player", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    const player = (await res.json()) as { playerId: string; email: string; password: string };
    createdPlayerEmails.add(player.email);
    const loginRes = await app.request("/api/v1/auth/house-player/login", {
      method: "POST",
      headers: { "content-type": "application/json", referer: "http://test.cat-care.local/login" },
      body: JSON.stringify({ email: player.email, password: player.password }),
    });
    expect(loginRes.status).toBe(200);
    return (await loginRes.json()) as { playerId: string; accessToken: string; refreshToken: string };
  }

  it("blocks each token on the other side's API after proving it works on its own", async () => {
    const player = await createPlayerSession();
    const user = await loginApproved(await createUser({ rules: ALL_RULES }));
    const playerApi = (token: string) =>
      app.request("/api/v1/cat-care/cats", { headers: { authorization: `Bearer ${token}` } });

    expect((await playerApi(player.accessToken)).status).toBe(200);
    expect((await adminGet("/users", user.accessToken)).status).toBe(200);

    expect((await adminGet("/users", player.accessToken)).status).toBe(403);
    expect((await playerApi(user.accessToken)).status).toBe(403);
  });

  it("rejects each refresh token on the other side's refresh API", async () => {
    const player = await createPlayerSession();
    const user = await loginApproved(await createUser());
    const playerRefresh = await post("/api/v1/auth/refresh", { refreshToken: user.refreshToken });
    const userRefresh = await post("/api/v1/admin/refresh", { refreshToken: player.refreshToken });
    expect(playerRefresh.status).toBe(401);
    expect(userRefresh.status).toBe(401);
  });
});

describe("fixed House Player User seed", () => {
  const url = process.env.DATABASE_URL;

  function names() {
    const id = randomUUID();
    const result = {
      playerEmail: `seed-player-${id}@test.parker.local`,
      userEmail: `seed-user-${id}@test.parker.local`,
      roleName: `seed-role-${id}`,
    };
    createdPlayerEmails.add(result.playerEmail);
    createdUserEmails.add(result.userEmail);
    createdRoleNames.add(result.roleName);
    return result;
  }

  async function userRows(email: string) {
    return findUserRowsByEmail(email);
  }

  async function roleRows(name: string) {
    return (await listRoles()).filter((role) => role.name === name);
  }

  it("is repeatable, keeps one User and one Role, new password wins", async () => {
    const { playerEmail, userEmail, roleName } = names();
    await seedFixedHousePlayer(url, "fake-seed-password-one", { playerEmail, userEmail, userRoleName: roleName });
    await seedFixedHousePlayer(url, "fake-seed-password-two", { playerEmail, userEmail, userRoleName: roleName });

    const userList = await userRows(userEmail);
    const roleList = await roleRows(roleName);
    expect(userList).toHaveLength(1);
    expect(roleList).toHaveLength(1);
    expect([...(await listRulesForRole(roleList[0].id))].sort()).toEqual([...ALL_RULES].sort());
    expect(roleList[0].id).not.toBe(undefined);

    expect((await login(userEmail, "fake-seed-password-one")).status).toBe(401);
    const session = await login(userEmail, "fake-seed-password-two");
    expect(session.status).toBe(200);
    const token = ((await session.json()) as Approved).accessToken;
    for (const probe of Object.values(RULE_PROBES)) {
      expect((await probe.call(token)).status).toBe(probe.allowed);
    }
  });

  it("restores a removed rule and an unapproved state on re-run", async () => {
    const { playerEmail, userEmail, roleName } = names();
    await seedFixedHousePlayer(url, "fake-seed-password", { playerEmail, userEmail, userRoleName: roleName });
    const [role] = await roleRows(roleName);
    const [user] = await userRows(userEmail);

    for (const rule of ALL_RULES) await removeRuleFromRole(role.id, rule);
    await markUserRejectedWithoutRole(user.id);

    await seedFixedHousePlayer(url, "fake-seed-password", { playerEmail, userEmail, userRoleName: roleName });
    expect([...(await listRulesForRole(role.id))].sort()).toEqual([...ALL_RULES].sort());
    const [restored] = await userRows(userEmail);
    expect(restored.roleId).toBe(role.id);
    expect(restored.rejectedAt).toBeNull();
    expect(restored.approvedAt).not.toBeNull();
  });

  it.each([
    ["remote host", "postgres://parker:parker@db.example.com:5432/parker_api"],
    ["other local database", "postgres://parker:parker@localhost:5433/other_db"],
  ])("refuses %s and writes nothing", async (_label, badUrl) => {
    const { playerEmail, userEmail, roleName } = names();
    await expect(seedFixedHousePlayer(badUrl, "fake-seed-password", { playerEmail, userEmail, userRoleName: roleName })).rejects.toThrow();
    expect(await userRows(userEmail)).toHaveLength(0);
    expect(await roleRows(roleName)).toHaveLength(0);
    expect(await getPlayerByEmail(playerEmail)).toBeUndefined();
  });

  it("refuses without a password and writes nothing", async () => {
    const { playerEmail, userEmail, roleName } = names();
    await expect(seedFixedHousePlayer(url, undefined, { playerEmail, userEmail, userRoleName: roleName })).rejects.toThrow(
      "HOUSE_PLAYER_SEED_PASSWORD",
    );
    expect(await userRows(userEmail)).toHaveLength(0);
    expect(await roleRows(roleName)).toHaveLength(0);
    expect(await getPlayerByEmail(playerEmail)).toBeUndefined();
  });
});
