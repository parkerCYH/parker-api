import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import { resolveAppByName, resolveAppByReferer } from "./app-domains.js";
import { readBearerToken } from "./bearer-token.js";
import { createLoginExchangeCode, exchangeLoginCode } from "./login-exchange.js";
import {
  GOOGLE_COMPLETE_PATH,
  GOOGLE_FAILED_PATH,
  isStateError,
  mapGoogleError,
  redirectWithCookies,
  startGoogleLogin,
  takeSocialSession,
} from "./google-login.js";
import { auth, revokeCurrentSession, verifySessionToken } from "./better-auth.js";
import { getPlayerProfile } from "./service.js";
import { grantAndCheckAppAccess } from "./house-player.js";
import { extendAdminTokenLifetime, revokeOAuthAccessToken } from "./admin-token.js";
import { failedOAuthRedirect, startOAuthGoogleLogin, withoutBrowserSession } from "./oauth-login.js";
import { identifyAccount } from "../../shared/error-report.js";

const errorResponseSchema = z.object({
  error: z.string(),
});

const exchangeBodySchema = z.object({
  code: z.string(),
});

const exchangeResponseSchema = z.object({
  playerId: z.string().uuid(),
  sessionToken: z.string(),
});

export const authRoutes = new OpenAPIHono();

function redirectWithError(redirectUrl: string, code: string): string {
  const url = new URL(redirectUrl);
  url.searchParams.set("error", code);
  return url.toString();
}

authRoutes.get("/google", async (c) => {
  const resolved = resolveAppByReferer(c.req.header("referer"));
  if (!resolved) return c.json({ error: "unknown_app_domain" }, 400);
  return startGoogleLogin({ completePath: GOOGLE_COMPLETE_PATH, failedPath: GOOGLE_FAILED_PATH, app: resolved.app });
});

authRoutes.get("/google/failed", (c) => {
  const error = c.req.query("error");
  const resolved = resolveAppByName(c.req.query("app"));
  if (!resolved || isStateError(error)) return c.json({ error: "invalid_oauth_state" }, 400);
  return c.redirect(redirectWithError(resolved.redirectUrl, mapGoogleError(error)));
});

authRoutes.get("/google/complete", async (c) => {
  const resolved = resolveAppByName(c.req.query("app"));
  if (!resolved) return c.json({ error: "invalid_oauth_state" }, 400);
  const session = await takeSocialSession(c.req.raw.headers);
  if (!session) return c.json({ error: "invalid_oauth_state" }, 400);

  if ((await grantAndCheckAppAccess(session.playerId, resolved.app)) === "forbidden_app") {
    return redirectWithCookies(redirectWithError(resolved.redirectUrl, "forbidden_app"), session.clearCookies);
  }

  const exchangeCode = await createLoginExchangeCode(session.playerId);
  const redirectUrl = new URL(resolved.redirectUrl);
  redirectUrl.searchParams.set("code", exchangeCode);
  return redirectWithCookies(redirectUrl.toString(), session.clearCookies);
});

authRoutes.get("/better/callback/google", async (c) => withoutBrowserSession(await auth.handler(c.req.raw)));

authRoutes.get("/better/oauth2/authorize", (c) => auth.handler(c.req.raw));
authRoutes.post("/better/oauth2/token", async (c) => extendAdminTokenLifetime(await auth.handler(c.req.raw)));
authRoutes.get("/better/oauth2/userinfo", (c) => auth.handler(c.req.raw));
authRoutes.get("/oauth/login", (c) => startOAuthGoogleLogin(c.req.raw));
authRoutes.get("/oauth/failed", async (c) => {
  const redirectUrl = await failedOAuthRedirect(c.req.query());
  return redirectUrl ? c.redirect(redirectUrl) : c.json({ error: "invalid_oauth_state" }, 400);
});

const exchangeRoute = createRoute({
  method: "post",
  path: "/exchange",
  tags: ["auth"],
  summary: "Exchange a one-time login code (from the OAuth callback redirect) for a session token",
  request: { body: { content: { "application/json": { schema: exchangeBodySchema } } } },
  responses: {
    200: {
      description: "Session token issued",
      content: { "application/json": { schema: exchangeResponseSchema } },
    },
    400: {
      description: "Invalid, already-used, or expired code",
      content: { "application/json": { schema: errorResponseSchema } },
    },
  },
});

authRoutes.openapi(exchangeRoute, async (c) => {
  const { code } = c.req.valid("json");
  const exchanged = await exchangeLoginCode(code);
  if (!exchanged) return c.json({ error: "invalid_exchange_code" }, 400);
  return c.json(exchanged, 200);
});

const meResponseSchema = z.object({
  id: z.string().uuid(),
  email: z.string(),
  name: z.string(),
  avatarUrl: z.string().nullable(),
});

const logoutRoute = createRoute({
  method: "post",
  path: "/logout",
  tags: ["auth"],
  summary: "Revoke the session behind the bearer token",
  responses: {
    204: { description: "Session revoked" },
    401: {
      description: "Missing, invalid, or already revoked token",
      content: { "application/json": { schema: errorResponseSchema } },
    },
  },
});

authRoutes.openapi(logoutRoute, async (c) => {
  const token = readBearerToken(c.req.header("authorization"));
  if (!token || !((await revokeCurrentSession(token)) || (await revokeOAuthAccessToken(token)))) return c.json({ error: "unauthorized" }, 401);
  return c.body(null, 204);
});

const meRoute = createRoute({
  method: "get",
  path: "/me",
  tags: ["auth"],
  summary: "Return the Player behind the bearer token",
  responses: {
    200: { description: "Current Player", content: { "application/json": { schema: meResponseSchema } } },
    401: {
      description: "Missing, invalid, or already revoked token",
      content: { "application/json": { schema: errorResponseSchema } },
    },
  },
});

authRoutes.openapi(meRoute, async (c) => {
  const token = readBearerToken(c.req.header("authorization"));
  const session = token ? await verifySessionToken(token) : undefined;
  if (session) identifyAccount(c, session.playerId);
  const player = session ? await getPlayerProfile(session.playerId) : undefined;
  if (!player) return c.json({ error: "unauthorized" }, 401);
  return c.json(player, 200);
});
