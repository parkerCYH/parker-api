import { randomBytes } from "node:crypto";
import { symmetricEncrypt } from "better-auth/crypto";
import { eq } from "drizzle-orm";
import { db } from "../../shared/db.js";
import { env } from "../../shared/env.js";
import { oauthClient } from "./schema.js";

function randomToken(): string {
  return randomBytes(32).toString("base64url");
}

async function createSecret() {
  const clientSecret = randomToken();
  const stored = await symmetricEncrypt({ key: env.BETTER_AUTH_SECRET, data: clientSecret });
  return { clientSecret, stored };
}

export async function findOAuthClient(clientId: string) {
  const [row] = await db.select().from(oauthClient).where(eq(oauthClient.clientId, clientId));
  return row;
}

export async function registerOAuthClient(input: { name: string; redirectUris: string[] }) {
  const clientId = randomToken();
  const { clientSecret, stored } = await createSecret();
  await db.insert(oauthClient).values({
    clientId,
    clientSecret: stored,
    name: input.name,
    redirectUris: input.redirectUris,
    scopes: ["openid", "profile", "email"],
    grantTypes: ["authorization_code"],
    responseTypes: ["code"],
    tokenEndpointAuthMethod: "client_secret_post",
    skipConsent: true,
    requirePKCE: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  return { clientId, clientSecret };
}

export async function setOAuthClientRedirectUris(clientId: string, redirectUris: string[]): Promise<boolean> {
  const rows = await db
    .update(oauthClient)
    .set({ redirectUris, updatedAt: new Date() })
    .where(eq(oauthClient.clientId, clientId))
    .returning({ id: oauthClient.id });
  return rows.length > 0;
}

export async function rotateOAuthClientSecret(clientId: string): Promise<string | undefined> {
  const { clientSecret, stored } = await createSecret();
  const rows = await db
    .update(oauthClient)
    .set({ clientSecret: stored, updatedAt: new Date() })
    .where(eq(oauthClient.clientId, clientId))
    .returning({ id: oauthClient.id });
  return rows.length > 0 ? clientSecret : undefined;
}
