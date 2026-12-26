import { and, eq, inArray } from "drizzle-orm";
import { db, type DbTransaction } from "../../shared/db.js";
import { accounts, players, sessions } from "./schema.js";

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

export async function deleteSessionsByPlayerIdsInTx(tx: DbTransaction, ids: string[]): Promise<void> {
  await tx.delete(sessions).where(inArray(sessions.userId, ids));
}

export async function listPlayersByIdsInTx(tx: DbTransaction, ids: string[]) {
  return tx.select().from(players).where(inArray(players.id, ids));
}

export async function deletePlayersInTx(tx: DbTransaction, ids: string[]): Promise<void> {
  await tx.delete(players).where(inArray(players.id, ids));
}
