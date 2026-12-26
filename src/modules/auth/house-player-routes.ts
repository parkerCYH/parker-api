import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import { createHousePlayer } from "./house-player.js";

const createBodySchema = z.object({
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
  },
});

housePlayerRoutes.openapi(createRouteDef, async (c) => {
  const body = c.req.valid("json");
  const created = await createHousePlayer({ name: body.name });
  console.info(`[auth] house-player created playerId=${created.playerId}`);
  return c.json(created, 201);
});
