import { eq, inArray } from "drizzle-orm";
import { db } from "../../shared/db.js";
import { playerGrants, players, refreshTokens } from "./schema.js";

export async function findPlayerRowById(id: string) {
  const [row] = await db.select().from(players).where(eq(players.id, id));
  return row;
}

export async function findPlayerRowsByEmail(email: string) {
  return db.select().from(players).where(eq(players.email, email));
}

export async function listPlayerIds(ids: string[]) {
  if (ids.length === 0) return [];
  const rows = await db.select({ id: players.id }).from(players).where(inArray(players.id, ids));
  return rows.map((row) => row.id).sort();
}

export async function listRefreshTokenIdsOfPlayers(playerIds: string[]) {
  if (playerIds.length === 0) return [];
  const rows = await db.select({ id: refreshTokens.id }).from(refreshTokens).where(inArray(refreshTokens.playerId, playerIds));
  return rows.map((row) => row.id).sort();
}

export async function listGrantRowsOfPlayers(playerIds: string[]) {
  if (playerIds.length === 0) return [];
  return db.select().from(playerGrants).where(inArray(playerGrants.playerId, playerIds));
}

export async function insertProbePlayer(googleSub: string, email: string) {
  const [row] = await db.insert(players).values({ googleSub, email, name: "Probe" }).returning();
  return row!.id;
}

export async function deletePlayerRowsById(ids: string[]) {
  if (ids.length > 0) await db.delete(players).where(inArray(players.id, ids));
}
