import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, isNull } from "drizzle-orm";
import { db } from "../../shared/db.js";
import { verifySessionToken } from "./better-auth.js";
import { registerOAuthClient } from "./oauth-clients.js";
import { oauthAccessToken, oauthClient } from "./schema.js";

export const ADMIN_OAUTH_CLIENT_NAME = "parker-admin";
export const ADMIN_TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60;
const LOCAL_ADMIN_REDIRECT_URI = "http://localhost:3000/auth/callback";

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("base64url");
}

async function findAdminAccessToken(token: string) {
  const [row] = await db
    .select({ id: oauthAccessToken.id, userId: oauthAccessToken.userId })
    .from(oauthAccessToken)
    .innerJoin(oauthClient, eq(oauthClient.clientId, oauthAccessToken.clientId))
    .where(
      and(
        eq(oauthAccessToken.token, hashToken(token)),
        eq(oauthClient.name, ADMIN_OAUTH_CLIENT_NAME),
        gt(oauthAccessToken.expiresAt, new Date()),
        isNull(oauthAccessToken.revoked),
      ),
    );
  return row;
}

export async function verifyAdminToken(token: string): Promise<{ playerId: string } | undefined> {
  const row = await findAdminAccessToken(token);
  if (row?.userId) return { playerId: row.userId };
  return verifySessionToken(token);
}

export async function revokeOAuthAccessToken(token: string): Promise<boolean> {
  const rows = await db
    .delete(oauthAccessToken)
    .where(and(eq(oauthAccessToken.token, hashToken(token)), gt(oauthAccessToken.expiresAt, new Date())))
    .returning({ id: oauthAccessToken.id });
  return rows.length > 0;
}

async function ensureAdminClientId(): Promise<string> {
  const [row] = await db
    .select({ clientId: oauthClient.clientId })
    .from(oauthClient)
    .where(eq(oauthClient.name, ADMIN_OAUTH_CLIENT_NAME))
    .limit(1);
  if (row) return row.clientId;
  const created = await registerOAuthClient({
    name: ADMIN_OAUTH_CLIENT_NAME,
    redirectUris: [LOCAL_ADMIN_REDIRECT_URI],
  });
  return created.clientId;
}

export async function issueAdminToken(playerId: string): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  await db.insert(oauthAccessToken).values({
    token: hashToken(token),
    clientId: await ensureAdminClientId(),
    userId: playerId,
    scopes: ["openid", "profile", "email"],
    createdAt: new Date(),
    expiresAt: new Date(Date.now() + ADMIN_TOKEN_TTL_SECONDS * 1000),
  });
  return token;
}

export async function extendAdminTokenLifetime(response: Response): Promise<Response> {
  if (!response.ok) return response;
  const payload = (await response.clone().json()) as { access_token: string; expires_at?: number };
  const expiresAt = new Date(Date.now() + ADMIN_TOKEN_TTL_SECONDS * 1000);
  const row = await findAdminAccessToken(payload.access_token);
  if (!row) return response;
  await db.update(oauthAccessToken).set({ expiresAt }).where(eq(oauthAccessToken.id, row.id));
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  return new Response(
    JSON.stringify({
      ...payload,
      expires_in: ADMIN_TOKEN_TTL_SECONDS,
      expires_at: Math.floor(expiresAt.getTime() / 1000),
    }),
    { status: response.status, headers },
  );
}
