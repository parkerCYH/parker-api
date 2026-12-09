import { and, eq, gt, inArray, isNull } from "drizzle-orm";
import { db, type DbTransaction } from "../../shared/db.js";
import { accounts, loginExchangeCodes, players, playerGrants, sessions } from "./schema.js";

export async function findPlayerById(id: string) {
  const [player] = await db.select().from(players).where(eq(players.id, id)).limit(1);
  return player;
}

export async function findPlayerByEmail(email: string) {
  const [player] = await db.select().from(players).where(eq(players.email, email)).limit(1);
  return player;
}

export async function createPlayer(input: { id?: string; email: string; name: string; avatarUrl?: string; emailVerified?: boolean }) {
  const [player] = await db.insert(players).values(input).returning();
  return player;
}

export async function createAccount(input: { userId: string; providerId: string; accountId: string; password?: string }) {
  await db.insert(accounts).values(input);
}

export async function findAccount(providerId: string, accountId: string) {
  const [row] = await db
    .select()
    .from(accounts)
    .where(and(eq(accounts.providerId, providerId), eq(accounts.accountId, accountId)))
    .limit(1);
  return row;
}

export async function findCredentialAccount(playerId: string) {
  const [row] = await db
    .select()
    .from(accounts)
    .where(and(eq(accounts.userId, playerId), eq(accounts.providerId, "credential")))
    .limit(1);
  return row;
}

export async function setCredentialPassword(playerId: string, passwordHash: string): Promise<void> {
  const existing = await findCredentialAccount(playerId);
  if (existing) {
    await db.update(accounts).set({ password: passwordHash }).where(eq(accounts.id, existing.id));
    return;
  }
  await db.insert(accounts).values({
    userId: playerId,
    providerId: "credential",
    accountId: playerId,
    password: passwordHash,
  });
}

export async function hasCredentialAccount(playerId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: accounts.id })
    .from(accounts)
    .where(and(eq(accounts.userId, playerId), eq(accounts.providerId, "credential")))
    .limit(1);
  return Boolean(row);
}

export async function insertLoginExchangeCode(input: { codeHash: string; playerId: string; expiresAt: Date }) {
  await db
    .insert(loginExchangeCodes)
    .values({ codeHash: input.codeHash, userId: input.playerId, expiresAt: input.expiresAt });
}

export async function consumeLoginExchangeCode(codeHash: string, now: Date) {
  const [row] = await db
    .update(loginExchangeCodes)
    .set({ usedAt: now })
    .where(
      and(
        eq(loginExchangeCodes.codeHash, codeHash),
        isNull(loginExchangeCodes.usedAt),
        gt(loginExchangeCodes.expiresAt, now),
      ),
    )
    .returning();
  return row;
}

export async function deleteSessionsByPlayerIdsInTx(tx: DbTransaction, ids: string[]): Promise<void> {
  await tx.delete(sessions).where(inArray(sessions.userId, ids));
}

export async function hasGrant(playerId: string, rule: string): Promise<boolean> {
  const [row] = await db
    .select({ id: playerGrants.id })
    .from(playerGrants)
    .where(and(eq(playerGrants.playerId, playerId), eq(playerGrants.rule, rule)))
    .limit(1);
  return Boolean(row);
}

export async function grantAccess(playerId: string, rule: string): Promise<void> {
  await db
    .insert(playerGrants)
    .values({ playerId, rule })
    .onConflictDoNothing({ target: [playerGrants.playerId, playerGrants.rule] });
}

export async function listPlayerIdsWithGrant(rule: string): Promise<string[]> {
  const rows = await db
    .select({ playerId: playerGrants.playerId })
    .from(playerGrants)
    .where(eq(playerGrants.rule, rule));
  return rows.map((row) => row.playerId);
}

export async function revokeAccess(playerId: string, rule: string): Promise<void> {
  await db.delete(playerGrants).where(and(eq(playerGrants.playerId, playerId), eq(playerGrants.rule, rule)));
}

export async function listPlayersByIdsInTx(tx: DbTransaction, ids: string[]) {
  return tx.select().from(players).where(inArray(players.id, ids));
}

export async function deletePlayersInTx(tx: DbTransaction, ids: string[]): Promise<void> {
  await tx.delete(players).where(inArray(players.id, ids));
}
