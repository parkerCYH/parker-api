import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import { DatabaseGuardError } from "../../shared/local-database-guard.js";
import { resolveAppByReferer } from "./app-domains.js";
import { createHousePlayer, loginHousePlayer } from "./house-player.js";

const errorResponseSchema = z.object({ error: z.string() });

const loginBodySchema = z.object({
  email: z.string().min(1),
  password: z.string().min(1),
});

const loginResponseSchema = z.object({
  playerId: z.string().uuid(),
  accessToken: z.string(),
  refreshToken: z.string(),
});

const createBodySchema = z.object({ name: z.string().min(1).optional() });

const createResponseSchema = z.object({
  playerId: z.string().uuid(),
  email: z.string(),
  name: z.string(),
  password: z.string(),
});

export const housePlayerRoutes = new OpenAPIHono();

const loginRoute = createRoute({
  method: "post",
  path: "/login",
  tags: ["house-player"],
  summary: "House Player email/password login (local and test environments only; app resolved from Referer)",
  request: { body: { content: { "application/json": { schema: loginBodySchema } } } },
  responses: {
    200: { description: "Session issued", content: { "application/json": { schema: loginResponseSchema } } },
    400: {
      description: "Missing or unrecognized Referer domain",
      content: { "application/json": { schema: errorResponseSchema } },
    },
    401: {
      description: "Unknown email, wrong password, or Player has no password",
      content: { "application/json": { schema: errorResponseSchema } },
    },
    403: {
      description: "Player lacks <app>.access",
      content: { "application/json": { schema: errorResponseSchema.extend({ playerId: z.string().uuid() }) } },
    },
  },
});

housePlayerRoutes.openapi(loginRoute, async (c) => {
  const resolved = resolveAppByReferer(c.req.header("referer"));
  if (!resolved) return c.json({ error: "unknown_app_domain" }, 400);

  const { email, password } = c.req.valid("json");
  const result = await loginHousePlayer({ email, password, app: resolved.app });
  if (result.kind === "invalid_credentials") return c.json({ error: "invalid_credentials" }, 401);
  if (result.kind === "forbidden_app") {
    return c.json({ error: "forbidden_app", playerId: result.playerId }, 403);
  }
  return c.json(
    { playerId: result.playerId, accessToken: result.accessToken, refreshToken: result.refreshToken },
    200,
  );
});

const createRouteDef = createRoute({
  method: "post",
  path: "/",
  tags: ["house-player"],
  summary: "Create a House Player with a random password (local and test environments only)",
  request: { body: { content: { "application/json": { schema: createBodySchema } }, required: false } },
  responses: {
    201: { description: "Created", content: { "application/json": { schema: createResponseSchema } } },
    403: {
      description: "Active database is not the local parker_api database; nothing was written",
      content: { "application/json": { schema: errorResponseSchema } },
    },
  },
});

housePlayerRoutes.openapi(createRouteDef, async (c) => {
  const body = c.req.valid("json");
  let created;
  try {
    created = await createHousePlayer({ name: body?.name });
  } catch (error) {
    if (error instanceof DatabaseGuardError) {
      console.warn(`[auth] house-player creation refused: ${error.message}`);
      return c.json({ error: "database_not_local" }, 403);
    }
    throw error;
  }
  console.info(`[auth] house-player created playerId=${created.playerId}`);
  return c.json(created, 201);
});
