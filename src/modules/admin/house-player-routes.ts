import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import { HouseDeleteRejected } from "../../shared/house-delete-rejected.js";
import {
  HouseUserError,
  createHouseUser,
  createHouseUserLoginCode,
  deleteHouseUsers,
  loginHouseUser,
} from "./house-player.js";

const errorResponseSchema = z.object({ error: z.string() });

const publicUserSchema = z.object({
  id: z.string().uuid(),
  email: z.string(),
  name: z.string(),
  avatarUrl: z.string().nullable(),
  status: z.enum(["pending", "approved", "rejected"]),
});

const loginBodySchema = z.object({
  email: z.string().min(1),
  password: z.string().min(1),
});

const loginResponseSchema = z.union([
  z.object({ accessToken: z.string(), refreshToken: z.string(), user: publicUserSchema }),
  z.object({ status: z.literal("pending"), userId: z.string().uuid() }),
]);

const createBodySchema = z.object({
  name: z.string().min(1).optional(),
  status: z.enum(["pending", "approved", "rejected"]).optional(),
  rules: z.array(z.string()).optional(),
});

const createResponseSchema = z.object({
  userId: z.string().uuid(),
  email: z.string(),
  name: z.string(),
  status: z.enum(["pending", "approved", "rejected"]),
  password: z.string(),
  roleId: z.string().uuid().optional(),
  roleName: z.string().optional(),
  rules: z.array(z.string()),
});

const loginCodeBodySchema = z.object({ userId: z.string().uuid() });

const loginCodeResponseSchema = z.object({ code: z.string(), expiresInSeconds: z.number() });

export const adminHousePlayerRoutes = new OpenAPIHono();

const loginRoute = createRoute({
  method: "post",
  path: "/login",
  tags: ["admin-house-player"],
  summary: "House Player User email/password login (local and test environments only)",
  request: { body: { content: { "application/json": { schema: loginBodySchema } } } },
  responses: {
    200: {
      description: "Approved: tokens and user. Pending or rejected: status pending with userId, no tokens",
      content: { "application/json": { schema: loginResponseSchema } },
    },
    401: {
      description: "Unknown email, wrong password, or User has no password",
      content: { "application/json": { schema: errorResponseSchema } },
    },
  },
});

adminHousePlayerRoutes.openapi(loginRoute, async (c) => {
  const result = await loginHouseUser(c.req.valid("json"));
  if (result.kind === "invalid_credentials") return c.json({ error: "invalid_credentials" }, 401);
  if (result.kind === "pending") return c.json({ status: "pending" as const, userId: result.userId }, 200);
  return c.json({ accessToken: result.accessToken, refreshToken: result.refreshToken, user: result.user }, 200);
});

const createRouteDef = createRoute({
  method: "post",
  path: "/",
  tags: ["admin-house-player"],
  summary: "Create a House Player User with a random password (local and test environments only)",
  request: { body: { content: { "application/json": { schema: createBodySchema } }, required: false } },
  responses: {
    201: { description: "Created", content: { "application/json": { schema: createResponseSchema } } },
    400: {
      description: "Rule not in KNOWN_RULES, or rules given for a pending or rejected User",
      content: { "application/json": { schema: errorResponseSchema } },
    },
  },
});

adminHousePlayerRoutes.openapi(createRouteDef, async (c) => {
  const body = c.req.valid("json");
  try {
    const created = await createHouseUser({ name: body?.name, status: body?.status, rules: body?.rules });
    console.info(`[admin] house-player created userId=${created.userId} status=${created.status}`);
    return c.json(created, 201);
  } catch (error) {
    if (error instanceof HouseUserError) return c.json({ error: error.code }, 400);
    throw error;
  }
});

const loginCodeRoute = createRoute({
  method: "post",
  path: "/login-code",
  tags: ["admin-house-player"],
  summary: "Issue a one-time login exchange code for an approved House Player User (local and test environments only)",
  request: { body: { content: { "application/json": { schema: loginCodeBodySchema } } } },
  responses: {
    200: { description: "Issued", content: { "application/json": { schema: loginCodeResponseSchema } } },
    403: { description: "Not a House Player", content: { "application/json": { schema: errorResponseSchema } } },
    404: { description: "User not found", content: { "application/json": { schema: errorResponseSchema } } },
    409: { description: "User is not approved", content: { "application/json": { schema: errorResponseSchema } } },
  },
});

adminHousePlayerRoutes.openapi(loginCodeRoute, async (c) => {
  try {
    return c.json(await createHouseUserLoginCode(c.req.valid("json").userId), 200);
  } catch (error) {
    if (error instanceof HouseUserError) {
      if (error.code === "user_not_found") return c.json({ error: error.code }, 404);
      if (error.code === "not_house_player") return c.json({ error: error.code }, 403);
      if (error.code === "not_approved") return c.json({ error: error.code }, 409);
    }
    throw error;
  }
});

const deleteBodySchema = z.object({ userIds: z.array(z.string().uuid()).min(1) });

const deleteRouteDef = createRoute({
  method: "post",
  path: "/delete",
  tags: ["admin-house-player"],
  summary: "Delete House Player Users with their login data, whitelist entries and dedicated Roles (local and test environments only)",
  request: { body: { content: { "application/json": { schema: deleteBodySchema } } } },
  responses: {
    200: { description: "Deleted", content: { "application/json": { schema: z.object({ deleted: z.number() }) } } },
    409: {
      description: "Rejected, nothing deleted",
      content: { "application/json": { schema: z.object({ error: z.string(), reason: z.string() }) } },
    },
  },
});

adminHousePlayerRoutes.openapi(deleteRouteDef, async (c) => {
  const { userIds } = c.req.valid("json");
  try {
    await deleteHouseUsers([...new Set(userIds)]);
  } catch (error) {
    if (error instanceof HouseDeleteRejected) return c.json({ error: "delete_rejected", reason: error.reason }, 409);
    throw error;
  }
  const deleted = new Set(userIds).size;
  console.info(`[admin] house-player deleted count=${deleted}`);
  return c.json({ deleted }, 200);
});
