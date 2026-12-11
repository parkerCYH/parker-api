import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import { HOUSE_PLAYER_APPS, createHousePlayer } from "./house-player.js";

const createBodySchema = z.object({
  app: z.enum(HOUSE_PLAYER_APPS),
  name: z.string().min(1).optional(),
});

const createResponseSchema = z.object({
  playerId: z.string().uuid(),
  email: z.string(),
  name: z.string(),
  sessionToken: z.string(),
});

export const housePlayerRoutes = new OpenAPIHono();

const createRouteDef = createRoute({
  method: "post",
  path: "/",
  tags: ["house-player"],
  summary: "Create a House Player and issue its session token (local and test environments only)",
  request: { body: { content: { "application/json": { schema: createBodySchema } }, required: true } },
  responses: {
    201: { description: "Created", content: { "application/json": { schema: createResponseSchema } } },
    400: { description: "App is not catCare or weather; nothing created" },
  },
});

housePlayerRoutes.openapi(createRouteDef, async (c) => {
  const body = c.req.valid("json");
  const created = await createHousePlayer({ name: body.name, app: body.app });
  console.info(`[auth] house-player created playerId=${created.playerId} app=${body.app}`);
  return c.json(created, 201);
});
