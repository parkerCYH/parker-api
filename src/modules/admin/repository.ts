import { and, eq, isNotNull, isNull } from "drizzle-orm";
import { db } from "../../shared/db.js";
import { players } from "../auth/index.js";
import { inviteWhitelist, users } from "./schema.js";

export type UserStatus = "pending" | "approved" | "rejected";

const userColumns = {
  id: users.id,
  email: players.email,
  name: players.name,
  avatarUrl: players.avatarUrl,
  roleId: users.roleId,
  approvedBy: users.approvedBy,
  approvedAt: users.approvedAt,
  rejectedAt: users.rejectedAt,
};

function selectUsers() {
  return db.select(userColumns).from(users).innerJoin(players, eq(players.id, users.id));
}

export async function findUserByEmail(email: string) {
  const [user] = await selectUsers().where(eq(players.email, email)).limit(1);
  return user;
}

export async function findUserById(id: string) {
  const [user] = await selectUsers().where(eq(users.id, id)).limit(1);
  return user;
}

export async function setHouseUserState(userId: string, input: { roleId: string; approvedAt: Date }) {
  await db
    .update(users)
    .set({ ...input, rejectedAt: null, updatedAt: new Date() })
    .where(eq(users.id, userId));
  return findUserById(userId);
}

export async function createUser(input: {
  id: string;
  roleId?: string;
  approvedBy?: string;
  approvedAt?: Date;
}) {
  await db.insert(users).values(input).onConflictDoNothing({ target: users.id });
  return findUserById(input.id);
}

export async function updateUserRole(
  userId: string,
  input: { roleId: string; approvedBy?: string; approvedAt: Date },
) {
  await db
    .update(users)
    .set({ ...input, rejectedAt: null, updatedAt: new Date() })
    .where(eq(users.id, userId));
  return findUserById(userId);
}

export async function rejectUser(userId: string) {
  await db
    .update(users)
    .set({ rejectedAt: new Date(), updatedAt: new Date() })
    .where(eq(users.id, userId));
  return findUserById(userId);
}

export async function listUsers(status?: UserStatus) {
  if (status === "pending") {
    return selectUsers().where(and(isNull(users.roleId), isNull(users.rejectedAt)));
  }
  if (status === "rejected") {
    return selectUsers().where(and(isNull(users.roleId), isNotNull(users.rejectedAt)));
  }
  if (status === "approved") {
    return selectUsers().where(isNotNull(users.roleId));
  }
  return selectUsers();
}

export async function findWhitelistEntryByEmail(email: string) {
  const [entry] = await db
    .select()
    .from(inviteWhitelist)
    .where(eq(inviteWhitelist.email, email))
    .limit(1);
  return entry;
}

export async function listWhitelistEntries() {
  return db.select().from(inviteWhitelist);
}

// upsert:Owner 改指定 email 的預先核准 Role 是合理的操作,不用先刪再加。
export async function upsertWhitelistEntry(input: { email: string; roleId: string; createdBy: string }) {
  const [entry] = await db
    .insert(inviteWhitelist)
    .values(input)
    .onConflictDoUpdate({
      target: inviteWhitelist.email,
      set: { roleId: input.roleId, createdBy: input.createdBy },
    })
    .returning();
  return entry;
}

export async function deleteWhitelistEntryByEmail(email: string): Promise<void> {
  await db.delete(inviteWhitelist).where(eq(inviteWhitelist.email, email));
}
