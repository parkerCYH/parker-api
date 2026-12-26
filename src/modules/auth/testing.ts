import { createHash } from "node:crypto";
import { and, eq, inArray, like } from "drizzle-orm";
import { db } from "../../shared/db.js";
import { auth } from "./better-auth.js";
import { accounts, oauthAccessToken, oauthClient, players, sessions, verifications } from "./schema.js";

export async function findPlayerRowById(id: string) {
  const [row] = await db.select().from(players).where(eq(players.id, id));
  return row;
}

export async function findPlayerRowsByEmail(email: string) {
  return db.select().from(players).where(eq(players.email, email));
}

export async function listSessionIdsOfPlayers(playerIds: string[]) {
  if (playerIds.length === 0) return [];
  const rows = await db.select({ id: sessions.id }).from(sessions).where(inArray(sessions.userId, playerIds));
  return rows.map((row) => row.id).sort();
}

export async function deletePlayerRowsById(ids: string[]) {
  if (ids.length > 0) await db.delete(players).where(inArray(players.id, ids));
}

export async function findCredentialPassword(playerId: string) {
  const [row] = await db
    .select({ password: accounts.password })
    .from(accounts)
    .where(and(eq(accounts.userId, playerId), eq(accounts.providerId, "credential")));
  return row?.password ?? null;
}

export async function findPlayerRowsByName(name: string) {
  return db.select().from(players).where(eq(players.name, name));
}

export async function expireVerificationsOfOAuthClient(clientId: string) {
  await db
    .update(verifications)
    .set({ expiresAt: new Date(Date.now() - 1000) })
    .where(like(verifications.value, `%${clientId}%`));
}

export async function deleteOAuthClientRows(clientIds: string[]) {
  if (clientIds.length > 0) await db.delete(oauthClient).where(inArray(oauthClient.clientId, clientIds));
}

export function listAuthLibraryEndpoints() {
  return Object.values(auth.api).flatMap((endpoint) => {
    const { path, options } = endpoint as { path?: string; options?: { method?: string | string[] } };
    if (!path || !options?.method) return [];
    return [options.method].flat().map((method) => ({ method, path }));
  });
}

export async function insertAccessToken(input: { token: string; clientId: string; userId: string }) {
  await db.insert(oauthAccessToken).values({
    token: createHash("sha256").update(input.token).digest("base64url"),
    clientId: input.clientId,
    userId: input.userId,
    scopes: ["openid"],
    createdAt: new Date(),
    expiresAt: new Date(Date.now() + 60_000),
  });
}

export async function expireAccessTokensOfClient(clientId: string) {
  await db.update(oauthAccessToken).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(oauthAccessToken.clientId, clientId));
}

export async function listAccessTokenExpiries(clientId: string) {
  const rows = await db
    .select({ expiresAt: oauthAccessToken.expiresAt })
    .from(oauthAccessToken)
    .where(eq(oauthAccessToken.clientId, clientId));
  return rows.map((row) => row.expiresAt);
}

export async function expireAccessToken(token: string) {
  const rows = await db
    .update(oauthAccessToken)
    .set({ expiresAt: new Date(Date.now() - 1000) })
    .where(eq(oauthAccessToken.token, createHash("sha256").update(token).digest("base64url")))
    .returning({ id: oauthAccessToken.id });
  return rows.length;
}

export async function verifySessionToken(token: string): Promise<{ playerId: string; sessionId: string } | undefined> {
  const result = await auth.api.getSession({ headers: new Headers({ authorization: `Bearer ${token}` }) });
  if (!result) return undefined;
  return { playerId: result.user.id, sessionId: result.session.id };
}
