import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { bearer } from "better-auth/plugins";
import { db } from "../../shared/db.js";
import { env } from "../../shared/env.js";
import { hashPassword, verifyPassword } from "./password.js";
import { accounts, players, sessions, verifications } from "./schema.js";

const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;
const SESSION_UPDATE_AGE_SECONDS = 24 * 60 * 60;

export const AUTH_BASE_PATH = "/api/v1/auth/better";

export const auth = betterAuth({
  baseURL: env.BETTER_AUTH_URL,
  basePath: AUTH_BASE_PATH,
  secret: env.BETTER_AUTH_SECRET,
  database: drizzleAdapter(db, {
    provider: "pg",
    schema: { user: players, session: sessions, account: accounts, verification: verifications },
  }),
  user: { fields: { image: "avatarUrl" } },
  session: { expiresIn: SESSION_TTL_SECONDS, updateAge: SESSION_UPDATE_AGE_SECONDS },
  emailAndPassword: {
    enabled: true,
    disableSignUp: true,
    password: {
      hash: hashPassword,
      verify: ({ hash, password }) => verifyPassword(password, hash),
    },
  },
  socialProviders:
    env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET
      ? { google: { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET } }
      : {},
  onAPIError: { errorURL: "/api/v1/auth/google/failed" },
  advanced: { database: { generateId: "uuid" } },
  plugins: [bearer()],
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
