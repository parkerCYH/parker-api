import { createHash } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { db } from "../../shared/db.js";
import { loginExchangeCodes, players, sessions } from "../auth/schema.js";
import { inviteWhitelist, users } from "./schema.js";

export async function expireLoginExchangeCode(code: string) {
  await db
    .update(loginExchangeCodes)
    .set({ expiresAt: new Date(Date.now() - 1000) })
    .where(eq(loginExchangeCodes.codeHash, createHash("sha256").update(code).digest("hex")));
}

export async function spyOnHouseUserTransaction() {
  const { vi } = await import("vitest");
  return vi.spyOn(db, "transaction");
}

export async function failNextUserInsertInTransaction() {
  const { vi } = await import("vitest");
  const realTransaction = db.transaction.bind(db);
  const state: { createdRoleName?: string } = {};
  vi.spyOn(db, "transaction").mockImplementationOnce((callback) =>
    realTransaction(async (tx) => {
      const wrapped = new Proxy(tx, {
        get(target, prop, receiver) {
          if (prop !== "insert") return Reflect.get(target, prop, receiver);
          return (table: never) => {
            if (table === users) throw new Error("forced user insert failure");
            return {
              values: (value: { name?: string } | object[]) => {
                if (!Array.isArray(value) && typeof value.name === "string") state.createdRoleName = value.name;
                return target.insert(table).values(value as never);
              },
            };
          };
        },
      });
      return callback(wrapped as never);
    }),
  );
  return state;
}

export async function findUserRowById(id: string) {
  const [row] = await db.select().from(users).where(eq(users.id, id));
  return row;
}

export async function findUserRowsByEmail(email: string) {
  return db.select({ id: users.id }).from(users).innerJoin(players, eq(players.id, users.id)).where(eq(players.email, email));
}

export async function findUserRowsByName(name: string) {
  return db.select({ id: users.id }).from(users).innerJoin(players, eq(players.id, users.id)).where(eq(players.name, name));
}

export async function expireLoginCodesOfUser(userId: string) {
  await db
    .update(loginExchangeCodes)
    .set({ expiresAt: new Date(Date.now() - 1000) })
    .where(eq(loginExchangeCodes.userId, userId));
}

export async function countLoginCodesOfUsers(userIds: string[]) {
  const rows = await db.select().from(loginExchangeCodes).where(inArray(loginExchangeCodes.userId, userIds));
  return rows.length;
}

export async function listSessionRowsOfUser(userId: string) {
  return db.select().from(sessions).where(eq(sessions.userId, userId));
}

export async function markUserRejectedWithoutRole(userId: string) {
  await db.update(users).set({ roleId: null, rejectedAt: new Date() }).where(eq(users.id, userId));
}

export async function insertWhitelistRow(input: { email: string; roleId: string; createdBy: string }) {
  await db.insert(inviteWhitelist).values(input);
}

export async function snapshotUserRows(userIds: string[]) {
  const rows = await db.select().from(users).where(inArray(users.id, userIds));
  return rows.map((row) => [row.id, row.roleId, row.approvedBy]);
}

export async function listSessionIdsOfUsers(userIds: string[]) {
  const rows = await db.select({ id: sessions.id }).from(sessions).where(inArray(sessions.userId, userIds));
  return rows.map((row) => row.id).sort();
}

export async function listLoginCodeIdsOfUsers(userIds: string[]) {
  const rows = await db.select({ id: loginExchangeCodes.id }).from(loginExchangeCodes).where(inArray(loginExchangeCodes.userId, userIds));
  return rows.map((row) => row.id).sort();
}

export async function listWhitelistEmailsIn(emails: string[]) {
  const rows = await db.select({ email: inviteWhitelist.email }).from(inviteWhitelist).where(inArray(inviteWhitelist.email, emails));
  return rows.map((row) => row.email).sort();
}

export async function cleanupHouseUserRows(input: { emails: string[]; userIds: string[] }) {
  if (input.emails.length > 0) await db.delete(inviteWhitelist).where(inArray(inviteWhitelist.email, input.emails));
  if (input.userIds.length > 0) {
    await db.delete(inviteWhitelist).where(inArray(inviteWhitelist.createdBy, input.userIds));
    await db.update(users).set({ approvedBy: null }).where(inArray(users.approvedBy, input.userIds));
    await db.delete(users).where(inArray(users.id, input.userIds));
    await db.delete(players).where(inArray(players.id, input.userIds));
  }
}

export async function insertProbeUser(email: string) {
  const [player] = await db.insert(players).values({ email, name: "Probe" }).returning();
  await db.insert(users).values({ id: player!.id });
  return player!.id;
}

export async function setUserRoleRow(userId: string, roleId: string | null | undefined) {
  await db.update(users).set({ roleId }).where(eq(users.id, userId));
}

export async function approveUserRow(userId: string, input: { roleId: string; approvedBy: string }) {
  await db.update(users).set({ roleId: input.roleId, approvedBy: input.approvedBy, approvedAt: new Date() }).where(eq(users.id, userId));
}
