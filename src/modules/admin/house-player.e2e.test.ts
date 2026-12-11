import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import app from "../../app.js";
import { runGoogleLogin, stubGoogleFetch } from "../../shared/google-login-stub.e2e.helpers.js";
import { createRole, deleteRole, findRoleByName, KNOWN_RULES, listRulesForRole } from "../rbac/index.js";
import { deletePlayerRowsById, findCredentialPassword, findPlayerRowsByEmail } from "../auth/testing.js";
import { cleanupCatCareRows, findCatIdsOfPlayers } from "../cat-care/testing.js";
import {
  cleanupHouseUserRows,
  countLoginCodesOfUsers,
  expireLoginCodesOfUser,
  failNextUserInsertInTransaction,
  findUserRowById,
  findUserRowsByEmail,
  findUserRowsByName,
  listSessionRowsOfUser,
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
  sessionToken?: string;
  roleId?: string;
  roleName?: string;
  rules: string[];
}

interface Approved {
  sessionToken: string;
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

async function loginApproved(created: Created): Promise<{ sessionToken: string }> {
  expect(created.status).toBe("approved");
  expect(created.sessionToken).toBeTruthy();
  return { sessionToken: created.sessionToken as string };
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
  stubGoogleFetch(() => ({ ...profile, picture: "https://example.com/avatar.png" }));
  const result = await runGoogleLogin((path, init) => app.request(path, init), {
    startPath: "/api/v1/admin/login/google",
  });
  const redirect = new URL(result.complete?.headers.get("location") ?? "");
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

describe("House Player User session on creation", () => {
  it("approved: returns a session token that works and applies the given Rule", async () => {
    const created = await createUser({ rules: ["admin.users.view"] });
    expect(created.status).toBe("approved");
    const session = await loginApproved(created);
    expect((await adminGet("/users", session.sessionToken)).status).toBe(200);
    expect((await adminGet("/whitelist", session.sessionToken)).status).toBe(403);
    expect(created.rules).toEqual(["admin.users.view"]);
    expect(Object.keys(created)).not.toContain("password");
  });

  it.each(["pending", "rejected"] as const)("%s: no session token and no session, status in the response", async (status) => {
    const created = await createUser({ status });
    expect(created.status).toBe(status);
    expect(created.sessionToken).toBeUndefined();
    expect(await listSessionRowsOfUser(created.userId)).toHaveLength(0);
  });

  it("has no password login route and no stored password", async () => {
    const created = await createUser();
    const res = await post("/api/v1/admin/house-player/login", { email: created.email, password: "x" });
    expect(res.status).toBe(404);
    expect(await findCredentialPassword(created.userId)).toBeNull();
    expect(await listSessionRowsOfUser(created.userId)).toHaveLength(1);
  });

  it("matches Google login: pending and rejected Users both come back pending", async () => {
    const pending = await createGoogleOnlyUser("pending");
    const rejected = await createGoogleOnlyUser("rejected");
    await rejectUser(rejected.userId);
    const pendingAgain = await googleLogin(pending.profile);
    const rejectedAgain = await googleLogin(rejected.profile);
    expect(pendingAgain).toEqual({ status: "pending", code: null, userId: pending.userId });
    expect(rejectedAgain).toEqual({ status: "pending", code: null, userId: rejected.userId });
  });
});

describe("House Player User creation", () => {
  it.each(ALL_RULES)("rule %s alone allows only its own API", async (rule) => {
    const only = await loginApproved(await createUser({ rules: [rule] }));
    const probe = RULE_PROBES[rule];
    expect((await probe.call(only.sessionToken)).status).toBe(probe.allowed);

    const others = ALL_RULES.filter((other) => other !== rule);
    const missing = await loginApproved(await createUser({ rules: others }));
    expect((await probe.call(missing.sessionToken)).status).toBe(403);
  });

  it("approved without rules gets a session but every admin API is blocked", async () => {
    const created = await createUser();
    expect(created.rules).toEqual([]);
    const session = await loginApproved(created);
    for (const probe of Object.values(RULE_PROBES)) {
      expect((await probe.call(session.sessionToken)).status).toBe(403);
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
      (await send("/api/v1/admin/house-player/login", { email: approved.email, password: "x" })).status,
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
    expect(await statusesOf(await freshApp({ HOUSE_PLAYER_ENABLED: "true" }))).toEqual([404, 201, 200]);
  });
});

describe("responses and logs", () => {
  it("keeps the session token out of logs and error responses, marks the source as House Player", async () => {
    const info = vi.spyOn(console, "info");
    const created = await createUser({ rules: ALL_RULES });
    const token = created.sessionToken as string;
    const pending = await createUser({ status: "pending" });
    const approveRes = await app.request(`/api/v1/admin/users/${pending.userId}/approve`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ roleName: "Viewer" }),
    });
    expect(approveRes.status).toBe(200);
    expect(await approveRes.text()).not.toContain(token);
    const bad = await createUserRaw({ rules: ["not.a.rule"] });
    expect(bad.status).toBe(400);
    expect(await bad.text()).not.toContain("sessionToken");

    const row = (await findUserRowById(created.userId))!;
    expect(JSON.stringify(row)).not.toContain(token);

    const logged = info.mock.calls.map((call) => call.join(" "));
    expect(logged.some((line) => line.includes("house-player created") && line.includes(created.userId))).toBe(true);
    for (const line of logged) expect(line).not.toContain(token);
  });
});

describe("Player and User tokens do not cross", () => {
  async function createPlayerSession() {
    const res = await post("/api/v1/auth/house-player", { app: "catCare" });
    const player = (await res.json()) as { playerId: string; email: string; sessionToken: string };
    createdPlayerEmails.add(player.email);
    return player;
  }

  it("blocks each token on the other side's API after proving it works on its own", async () => {
    const player = await createPlayerSession();
    const user = await loginApproved(await createUser({ rules: ALL_RULES }));
    const playerApi = (token: string) =>
      app.request("/api/v1/cat-care/cats", { headers: { authorization: `Bearer ${token}` } });

    expect((await playerApi(player.sessionToken)).status).toBe(200);
    expect((await adminGet("/users", user.sessionToken)).status).toBe(200);

    expect((await adminGet("/users", player.sessionToken)).status).toBe(403);
    expect((await playerApi(user.sessionToken)).status).toBe(403);
  });
});
