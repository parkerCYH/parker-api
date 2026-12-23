import { oauthProvider } from "@better-auth/oauth-provider";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { bearer } from "better-auth/plugins";
import { db } from "../../shared/db.js";
import { env } from "../../shared/env.js";
import {
  accounts,
  oauthAccessToken,
  oauthClient,
  oauthClientAssertion,
  oauthClientResource,
  oauthConsent,
  oauthRefreshToken,
  oauthResource,
  players,
  sessions,
  verifications,
} from "./schema.js";
import { logAuthEvent } from "../../shared/error-scrub.js";

const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;
const SESSION_UPDATE_AGE_SECONDS = 24 * 60 * 60;

export const AUTH_BASE_PATH = "/api/v1/auth/better";
export const OAUTH_LOGIN_PATH = "/api/v1/auth/oauth/login";
const OAUTH_CONSENT_PATH = "/api/v1/auth/oauth/consent";

export const auth = betterAuth({
  baseURL: env.BETTER_AUTH_URL,
  basePath: AUTH_BASE_PATH,
  secret: env.BETTER_AUTH_SECRET,
  database: drizzleAdapter(db, {
    provider: "pg",
    schema: {
      user: players,
      session: sessions,
      account: accounts,
      verification: verifications,
      oauthClient,
      oauthResource,
      oauthClientResource,
      oauthRefreshToken,
      oauthAccessToken,
      oauthConsent,
      oauthClientAssertion,
    },
  }),
  user: { fields: { image: "avatarUrl" } },
  session: { expiresIn: SESSION_TTL_SECONDS, updateAge: SESSION_UPDATE_AGE_SECONDS },
  socialProviders:
    env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET
      ? { google: { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET } }
      : {},
  logger: { log: logAuthEvent },
  onAPIError: { throw: true, errorURL: "/api/v1/auth/google/failed" },
  advanced: { database: { generateId: "uuid" } },
  plugins: [
    bearer(),
    oauthProvider({
      loginPage: OAUTH_LOGIN_PATH,
      consentPage: OAUTH_CONSENT_PATH,
      scopes: ["openid", "profile", "email"],
      grantTypes: ["authorization_code"],
      disableJwtPlugin: true,
      silenceWarnings: { oauthAuthServerConfig: true, openidConfig: true },
    }),
  ],
});

export async function verifySessionToken(token: string): Promise<{ playerId: string; sessionId: string } | undefined> {
  const result = await auth.api.getSession({ headers: new Headers({ authorization: `Bearer ${token}` }) });
  if (!result) return undefined;
  return { playerId: result.user.id, sessionId: result.session.id };
}

export async function revokeCurrentSession(token: string): Promise<boolean> {
  const session = await verifySessionToken(token);
  if (!session) return false;
  await auth.api.signOut({ headers: new Headers({ authorization: `Bearer ${token}` }) });
  return true;
}
