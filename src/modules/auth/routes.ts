import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import { auth } from "./better-auth.js";
import { readBearerToken } from "./bearer-token.js";
import { extendAdminTokenLifetime, revokeOAuthAccessToken } from "./admin-token.js";
import { failedOAuthRedirect, startOAuthGoogleLogin, withoutBrowserSession } from "./oauth-login.js";
import { identifyAccount } from "../../shared/error-report.js";

const errorResponseSchema = z.object({
  error: z.string(),
});

export const authRoutes = new OpenAPIHono();

authRoutes.get("/better/callback/google", async (c) => withoutBrowserSession(await auth.handler(c.req.raw)));

authRoutes.get("/better/oauth2/authorize", (c) => auth.handler(c.req.raw));
authRoutes.post("/better/oauth2/token", async (c) => extendAdminTokenLifetime(await auth.handler(c.req.raw)));
authRoutes.get("/better/oauth2/userinfo", (c) => auth.handler(c.req.raw));
authRoutes.get("/oauth/login", (c) => startOAuthGoogleLogin(c.req.raw));
authRoutes.get("/oauth/failed", async (c) => {
  const redirectUrl = await failedOAuthRedirect(c.req.query());
  return redirectUrl ? c.redirect(redirectUrl) : c.json({ error: "invalid_oauth_state" }, 400);
});

const logoutRoute = createRoute({
  method: "post",
  path: "/logout",
  tags: ["auth"],
  summary: "Revoke the access token in the bearer header",
  responses: {
    204: { description: "Token revoked" },
    401: {
      description: "Missing, invalid, or already revoked token",
      content: { "application/json": { schema: errorResponseSchema } },
    },
  },
});

authRoutes.openapi(logoutRoute, async (c) => {
  const token = readBearerToken(c.req.header("authorization"));
  if (!token || !(await revokeOAuthAccessToken(token))) return c.json({ error: "unauthorized" }, 401);
  return c.body(null, 204);
});
