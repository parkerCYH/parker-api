import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import { resolveAppByReferer } from "./app-domains.js";
import { createLoginExchangeCode, exchangeLoginCode } from "./login-exchange.js";
import {
  betterAuthHandler,
  GOOGLE_COMPLETE_PATH,
  GOOGLE_FAILED_PATH,
  isStateError,
  mapGoogleError,
  redirectWithCookies,
  startGoogleLogin,
  takeSocialSession,
} from "./google-login.js";
import { resolveAppByName } from "./app-domains.js";
import { canPlayer, grantAccess } from "./service.js";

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

  if (resolved.app === "catCare" || resolved.app === "weather") {
    await grantAccess(session.playerId, `${resolved.app}.access`);
  }
  if (!(await canPlayer(session.playerId, `${resolved.app}.access`))) {
    return redirectWithCookies(redirectWithError(resolved.redirectUrl, "forbidden_app"), session.clearCookies);
  }

  const exchangeCode = await createLoginExchangeCode(session.playerId);
  const redirectUrl = new URL(resolved.redirectUrl);
  redirectUrl.searchParams.set("code", exchangeCode);
  return redirectWithCookies(redirectUrl.toString(), session.clearCookies);
});

authRoutes.on(["GET", "POST"], "/better/*", (c) => betterAuthHandler(c.req.raw));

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
