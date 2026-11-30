import { randomUUID } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";

const failure = vi.hoisted(() => ({ failDeleteRoles: false }));

vi.mock("../rbac/index.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../rbac/index.js")>();
  return {
    ...original,
    deleteRolesInTx: async (...args: Parameters<typeof original.deleteRolesInTx>) => {
      if (failure.failDeleteRoles) throw new Error("boom");
      return original.deleteRolesInTx(...args);
    },
  };
});

import app from "../../app.js";
import { db } from "../../shared/db.js";
import { createRole, deleteRole, findRoleByName, listRoles, listRulesForRole } from "../rbac/index.js";
import { inviteWhitelist, loginExchangeCodes, refreshTokens, users } from "./schema.js";

const DELETE_PATH = "/api/v1/admin/house-player/delete";

interface Created {
  userId: string;
  email: string;
  password: string;
  roleId?: string;
  roleName?: string;
  status: string;
}

const createdUserIds: string[] = [];
const createdRoleIds: string[] = [];
const createdEmails: string[] = [];

function post(path: string, body: unknown, target: typeof app = app) {
  return target.request(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function createUser(body: Record<string, unknown> = {}): Promise<Created> {
  const res = await post("/api/v1/admin/house-player", body);
  expect(res.status).toBe(201);
  const created = (await res.json()) as Created;
  createdUserIds.push(created.userId);
  if (created.roleId) createdRoleIds.push(created.roleId);
  return created;
}

async function approvedUser(): Promise<Created> {
  return createUser({ status: "approved", rules: ["admin.users.view"] });
}

async function issueLoginCode(userId: string) {
  const res = await post("/api/v1/admin/house-player/login-code", { userId });
  expect(res.status).toBe(200);
}

async function loginUser(created: Created) {
  const res = await post("/api/v1/admin/house-player/login", { email: created.email, password: created.password });
  expect(res.status).toBe(200);
}

async function addWhitelist(createdBy: string, roleId: string) {
  const email = `whitelist-${randomUUID()}@example.com`;
  createdEmails.push(email);
  await db.insert(inviteWhitelist).values({ email, roleId, createdBy });
  return email;
}

async function snapshot(userIds: string[], roleIds: string[], emails: string[]) {
  const roles = (await listRoles()).filter((role) => roleIds.includes(role.id)).map((role) => role.id);
  return {
    users: (await db.select().from(users).where(inArray(users.id, userIds))).map((row) => [row.id, row.roleId, row.approvedBy]),
    refresh: (await db.select({ id: refreshTokens.id }).from(refreshTokens).where(inArray(refreshTokens.userId, userIds))).map((row) => row.id).sort(),
    codes: (await db.select({ id: loginExchangeCodes.id }).from(loginExchangeCodes).where(inArray(loginExchangeCodes.userId, userIds))).map((row) => row.id).sort(),
    whitelist: (await db.select({ email: inviteWhitelist.email }).from(inviteWhitelist).where(inArray(inviteWhitelist.email, emails))).map((row) => row.email).sort(),
    roles: roles.sort(),
  };
}

const FIXED_USER_EMAIL = "fixed-user@test.parker.local";
const FIXED_PLAYER_EMAIL = "fixed-player@test.parker.local";
const FIXED_ROLE_NAME = "House Player Fixed User";

async function fixedState(): Promise<string> {
  const fixedUsers = await db.select().from(users).where(eq(users.email, FIXED_USER_EMAIL));
  const fixedPlayers = (await db.execute(sql`select to_jsonb(t)::text as r from app_auth.players t where t.email = ${FIXED_PLAYER_EMAIL}`)).rows;
  const fixedRole = await findRoleByName(FIXED_ROLE_NAME);
  expect([fixedUsers.length, fixedPlayers.length, fixedRole === undefined ? 0 : 1]).toEqual([1, 1, 1]);
  const rules = (await listRulesForRole(fixedRole!.id)).sort();
  expect(rules.length).toBeGreaterThan(0);
  const roles = (await listRoles()).filter((role) => role.name === "Owner" || role.name === "SuperAdmin" || role.name === "Viewer");
  const baseRoles = await Promise.all(roles.map(async (role) => [role, (await listRulesForRole(role.id)).sort()]));
  return JSON.stringify([fixedUsers, fixedPlayers, fixedRole, rules, baseRoles]);
}

afterEach(async () => {
  failure.failDeleteRoles = false;
  vi.restoreAllMocks();
  if (createdEmails.length > 0) await db.delete(inviteWhitelist).where(inArray(inviteWhitelist.email, createdEmails));
  if (createdUserIds.length > 0) {
    await db.delete(inviteWhitelist).where(inArray(inviteWhitelist.createdBy, createdUserIds));
    await db.update(users).set({ approvedBy: null }).where(inArray(users.approvedBy, createdUserIds));
    await db.delete(users).where(inArray(users.id, createdUserIds));
  }
  for (const roleId of createdRoleIds) await deleteRole(roleId).catch(() => undefined);
  createdEmails.length = 0;
  createdUserIds.length = 0;
  createdRoleIds.length = 0;
});

describe("House Player User delete: gate", () => {
  async function freshApp(env: Record<string, string>) {
    vi.resetModules();
    for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
    return (await import("../../app.js")).default;
  }

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it.each([
    ["switch off", { HOUSE_PLAYER_ENABLED: "" }],
    ["VERCEL_ENV production", { HOUSE_PLAYER_ENABLED: "true", VERCEL_ENV: "production" }],
    ["NODE_ENV production only", { HOUSE_PLAYER_ENABLED: "true", NODE_ENV: "production" }],
  ])("returns 404 when %s", async (_label, env) => {
    const target = await freshApp(env);
    const victim = await createUser();
    const res = await post(DELETE_PATH, { userIds: [victim.userId] }, target);
    expect(res.status).toBe(404);
    expect(await db.select().from(users).where(eq(users.id, victim.userId))).toHaveLength(1);
  });

  it("deletes when the switch is on in a non-production environment", async () => {
    const target = await freshApp({ HOUSE_PLAYER_ENABLED: "true" });
    const victim = await createUser();
    const res = await post(DELETE_PATH, { userIds: [victim.userId] }, target);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ deleted: 1 });
    expect(await db.select().from(users).where(eq(users.id, victim.userId))).toEqual([]);
  });
});

describe("House Player User delete: removal", () => {
  it.each(["pending", "approved", "rejected"])("deletes a %s User", async (status) => {
    const user = await createUser({ status });
    const res = await post(DELETE_PATH, { userIds: [user.userId] });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ deleted: 1 });
    const after = await snapshot([user.userId], user.roleId ? [user.roleId] : [], []);
    expect(after).toEqual({ users: [], refresh: [], codes: [], whitelist: [], roles: [] });
  });

  it("removes login data, codes, whitelist and both the dedicated and replaced Roles for related Users", async () => {
    const approver = await approvedUser();
    const approved = await approvedUser();
    await issueLoginCode(approver.userId);
    await loginUser(approver);
    await loginUser(approved);
    const viewer = await findRoleByName("Viewer");
    const replaced = await createRole(`house-player-test-viewer-${randomUUID()}`);
    createdRoleIds.push(replaced.id);
    await db
      .update(users)
      .set({ roleId: viewer?.id ?? replaced.id, approvedBy: approver.userId, approvedAt: new Date() })
      .where(eq(users.id, approved.userId));
    const email = await addWhitelist(approver.userId, approved.roleId as string);
    const userIds = [approver.userId, approved.userId];
    const roleIds = [approver.roleId as string, approved.roleId as string];
    const before = await snapshot(userIds, roleIds, [email]);
    expect(before.refresh.length).toBeGreaterThan(0);
    expect(before.codes.length).toBeGreaterThan(0);
    expect(before.whitelist).toEqual([email]);
    expect(before.roles).toHaveLength(2);

    const rejected = await post(DELETE_PATH, { userIds: [approver.userId] });
    expect(rejected.status).toBe(409);
    expect(await rejected.json()).toEqual({ error: "delete_rejected", reason: "approved_other_user" });
    expect(await snapshot(userIds, roleIds, [email])).toEqual(before);

    const ok = await post(DELETE_PATH, { userIds });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ deleted: 2 });
    expect(await snapshot(userIds, roleIds, [email])).toEqual({ users: [], refresh: [], codes: [], whitelist: [], roles: [] });
    expect(await findRoleByName("Viewer")).toBeDefined();
  });
});

describe("House Player User delete: rejections", () => {
  async function insertUser(googleSub: string, email: string) {
    const [row] = await db.insert(users).values({ googleSub, email, name: "Probe" }).returning();
    createdUserIds.push(row!.id);
    return row!.id;
  }

  it.each([
    ["ordinary User", () => insertUser(`google-${randomUUID()}`, `ordinary-${randomUUID()}@example.com`), "not_house_player"],
    [
      "User whose google_sub alone matches the House Player format",
      () => insertUser(`house-player-user-${randomUUID()}`, `ordinary-${randomUUID()}@example.com`),
      "not_house_player",
    ],
    [
      "User whose email alone matches the House Player format",
      () => insertUser(`google-${randomUUID()}`, `house-player-user-${randomUUID()}@test.parker.local`),
      "not_house_player",
    ],
    [
      "fixed-format User",
      () => insertUser(`house-player-user-fixed-${randomUUID()}`, `fixed-${randomUUID()}@test.parker.local`),
      "fixed_account",
    ],
    ["unknown id", async () => randomUUID(), "not_found"],
  ])("rejects the whole request when it contains a %s", async (_label, makeBad, reason) => {
    const good = await approvedUser();
    const badId = await makeBad();
    const fixedBefore = await fixedState();
    const ids = [good.userId, badId];
    const roleIds = [good.roleId as string];
    const before = await snapshot(ids, roleIds, []);

    const res = await post(DELETE_PATH, { userIds: ids });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "delete_rejected", reason });
    expect(await snapshot(ids, roleIds, [])).toEqual(before);
    expect((await fixedState()) === fixedBefore).toBe(true);
  });

  it("rejects when a User outside the request still uses the dedicated Role", async () => {
    const target = await approvedUser();
    const bystander = await createUser({ status: "approved" });
    await db.update(users).set({ roleId: target.roleId }).where(eq(users.id, bystander.userId));
    const ids = [target.userId, bystander.userId];
    const roleIds = [target.roleId as string];
    const before = await snapshot(ids, roleIds, []);
    const res = await post(DELETE_PATH, { userIds: [target.userId] });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { reason: string }).reason).toBe("role_in_use");
    expect(await snapshot(ids, roleIds, [])).toEqual(before);
  });

  it("rejects when a whitelist entry outside the request still uses the dedicated Role", async () => {
    const target = await approvedUser();
    const bystander = await createUser();
    const email = await addWhitelist(bystander.userId, target.roleId as string);
    const ids = [target.userId, bystander.userId];
    const roleIds = [target.roleId as string];
    const before = await snapshot(ids, roleIds, [email]);
    const res = await post(DELETE_PATH, { userIds: [target.userId] });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { reason: string }).reason).toBe("role_in_use");
    expect(await snapshot(ids, roleIds, [email])).toEqual(before);
  });

  it("deletes nothing when the transaction fails midway", async () => {
    const user = await approvedUser();
    await loginUser(user);
    const email = await addWhitelist(user.userId, user.roleId as string);
    const ids = [user.userId];
    const roleIds = [user.roleId as string];
    const before = await snapshot(ids, roleIds, [email]);
    failure.failDeleteRoles = true;
    const res = await post(DELETE_PATH, { userIds: ids });
    failure.failDeleteRoles = false;
    expect(res.status).toBe(500);
    expect(await snapshot(ids, roleIds, [email])).toEqual(before);
  });
});
