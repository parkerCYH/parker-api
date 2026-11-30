import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import { HouseDeleteRejected } from "./house-delete-rejected.js";
import { deleteHousePlayers } from "./house-player-delete.js";

const bodySchema = z.object({ playerIds: z.array(z.string().uuid()).min(1) });
const errorSchema = z.object({ error: z.string(), reason: z.string().optional() });

export const housePlayerDeleteRoutes = new OpenAPIHono();

const deleteRoute = createRoute({
  method: "post",
  path: "/delete",
  tags: ["auth-house-player"],
  summary: "Delete House Players with their cats and related data (local and test environments only)",
  request: { body: { content: { "application/json": { schema: bodySchema } } } },
  responses: {
    200: {
      description: "Deleted",
      content: { "application/json": { schema: z.object({ deleted: z.number() }) } },
    },
    409: { description: "Rejected, nothing deleted", content: { "application/json": { schema: errorSchema } } },
  },
});

housePlayerDeleteRoutes.openapi(deleteRoute, async (c) => {
  const { playerIds } = c.req.valid("json");
  try {
    await deleteHousePlayers(playerIds);
  } catch (error) {
    if (error instanceof HouseDeleteRejected) return c.json({ error: "delete_rejected", reason: error.reason }, 409);
    throw error;
  }
  const deleted = new Set(playerIds).size;
  console.info(`[auth] house-player deleted count=${deleted}`);
  return c.json({ deleted }, 200);
});
