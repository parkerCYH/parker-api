import {
  verifyAdminToken,
  revokeOAuthAccessToken,
  readBearerToken,
} from "../auth/index.js";
import {
  addRuleToRole,
  createRole,
  deleteRole,
  KNOWN_RULES,
  listRoles,
  listRulesForRole,
  removeRuleFromRole,
} from "../rbac/index.js";
import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import type { Context } from "hono";
import {
  addToWhitelist,
  assignUserRole,
  canAssignRoles,
  canManageWhitelist,
  canUser,
  canViewUsers,
  admitAdminUser,
  listUsers,
  listWhitelist,
  removeFromWhitelist,
} from "./service.js";
import { identifyAccount } from "../../shared/error-report.js";

const errorResponseSchema = z.object({
  error: z.string(),
});

type AuthResult = { ok: true; userId: string } | { ok: false; status: 401; error: string };

// 每個要求「既有 User」身分的 route 都過這一關:驗證 Bearer access token。回傳結果而非
// Response,讓每個 handler 自己用當下正確型別的 c.json() 產生回應(同 cat-care 的做法,避免
// zod-openapi 的 typed response 型別檢查衝突)。
async function authenticateAdminCaller(c: Context): Promise<AuthResult> {
  const bearerToken = readBearerToken(c.req.header("authorization"));

  if (!bearerToken) {
    return { ok: false, status: 401, error: "unauthorized" };
  }

  const session = await verifyAdminToken(bearerToken);
  if (!session) {
    return { ok: false, status: 401, error: "unauthorized" };
  }
  identifyAccount(c, session.playerId);
  return { ok: true, userId: session.playerId };
}

const userStatusSchema = z.enum(["pending", "approved", "rejected"]);

const userSchema = z.object({
  id: z.string().uuid(),
  email: z.string().email(),
  name: z.string(),
  avatarUrl: z.string().nullable().optional(),
  status: userStatusSchema,
});

const roleNameSchema = z.enum(["Owner", "SuperAdmin", "Viewer"]);

const roleBodySchema = z.object({
  roleName: roleNameSchema,
});

const roleSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  createdAt: z.string(),
});

const whitelistEntrySchema = z.object({
  id: z.string().uuid(),
  email: z.string().email(),
  roleId: z.string().uuid(),
  createdBy: z.string().uuid(),
  createdAt: z.string(),
});

export const adminRoutes = new OpenAPIHono();

const meRoute = createRoute({
  method: "get",
  path: "/me",
  tags: ["admin"],
  summary: "Return the approved User behind the bearer token",
  responses: {
    200: { description: "Current User", content: { "application/json": { schema: userSchema } } },
    401: {
      description: "Missing, invalid, or already revoked token",
      content: { "application/json": { schema: errorResponseSchema } },
    },
    403: {
      description: "Account is not an approved User",
      content: { "application/json": { schema: errorResponseSchema } },
    },
  },
});

adminRoutes.openapi(meRoute, async (c) => {
  const auth = await authenticateAdminCaller(c);
  if (!auth.ok) return c.json({ error: auth.error }, auth.status);
  const user = await admitAdminUser(auth.userId);
  if (!user) {
    await revokeOAuthAccessToken(readBearerToken(c.req.header("authorization"))!);
    return c.json({ error: "forbidden" }, 403);
  }
  return c.json(user, 200);
});

const listUsersRoute = createRoute({
  method: "get",
  path: "/users",
  tags: ["admin"],
  summary: "List Users, optionally filtered by status (requires admin.users.view)",
  request: {
    query: z.object({ status: userStatusSchema.optional() }),
  },
  responses: {
    200: {
      description: "Users",
      content: { "application/json": { schema: z.array(userSchema) } },
    },
    401: {
      description: "Missing or invalid caller access token",
      content: { "application/json": { schema: errorResponseSchema } },
    },
    403: {
      description: "Caller lacks admin.users.view",
      content: { "application/json": { schema: errorResponseSchema } },
    },
  },
});

adminRoutes.openapi(listUsersRoute, async (c) => {
  const auth = await authenticateAdminCaller(c);
  if (!auth.ok) return c.json({ error: auth.error }, auth.status);

  if (!(await canViewUsers(auth.userId))) {
    return c.json({ error: "forbidden" }, 403);
  }

  const { status } = c.req.valid("query");
  const users = await listUsers(status);
  return c.json(users, 200);
});

const updateUserRoleRoute = createRoute({
  method: "patch",
  path: "/users/{id}/role",
  tags: ["admin"],
  summary: "Adjust an existing User's Role (requires admin.users.approve)",
  request: {
    params: z.object({ id: z.string().uuid() }),
    body: {
      content: { "application/json": { schema: roleBodySchema } },
    },
  },
  responses: {
    200: {
      description: "Role updated",
      content: { "application/json": { schema: userSchema } },
    },
    401: {
      description: "Missing or invalid caller access token",
      content: { "application/json": { schema: errorResponseSchema } },
    },
    403: {
      description: "Caller lacks admin.users.approve",
      content: { "application/json": { schema: errorResponseSchema } },
    },
    404: {
      description: "Target user not found",
      content: { "application/json": { schema: errorResponseSchema } },
    },
  },
});

adminRoutes.openapi(updateUserRoleRoute, async (c) => {
  const auth = await authenticateAdminCaller(c);
  if (!auth.ok) return c.json({ error: auth.error }, auth.status);

  if (!(await canAssignRoles(auth.userId))) {
    return c.json({ error: "forbidden" }, 403);
  }

  const { id } = c.req.valid("param");
  const { roleName } = c.req.valid("json");

  try {
    const user = await assignUserRole(auth.userId, id, roleName);
    return c.json(user, 200);
  } catch (err) {
    if (err instanceof Error && err.message === "user_not_found") {
      return c.json({ error: "user_not_found" }, 404);
    }
    throw err;
  }
});

// Role/Rule 管理(ADR-0007):所有這些 route 都要求 rbac.roles.manage,通過後直接呼叫
// rbac 匯出的管理函式——admin 只做權限檢查這一層,Role/Rule 本身的存取邏輯完全在 rbac。
// 回傳結果而非 Response(同 authenticateAdminCaller 的理由),讓每個 handler 自己用當下
// 正確型別的 c.json() 產生回應,避免 zod-openapi 的 typed response 型別檢查衝突。
type RoleManagerGuard = { ok: true } | { ok: false; status: 401 | 403; error: string };

async function requireRoleManager(c: Context): Promise<RoleManagerGuard> {
  const auth = await authenticateAdminCaller(c);
  if (!auth.ok) {
    return { ok: false, status: auth.status, error: auth.error };
  }

  if (!(await canUser(auth.userId, "rbac.roles.manage"))) {
    return { ok: false, status: 403, error: "forbidden" };
  }

  return { ok: true };
}

const listRolesRoute = createRoute({
  method: "get",
  path: "/roles",
  tags: ["admin"],
  summary: "List all Roles (requires rbac.roles.manage)",
  responses: {
    200: { description: "Roles", content: { "application/json": { schema: z.array(roleSchema) } } },
    401: {
      description: "Missing or invalid caller access token",
      content: { "application/json": { schema: errorResponseSchema } },
    },
    403: {
      description: "Caller lacks rbac.roles.manage",
      content: { "application/json": { schema: errorResponseSchema } },
    },
  },
});

adminRoutes.openapi(listRolesRoute, async (c) => {
  const guard = await requireRoleManager(c);
  if (!guard.ok) return c.json({ error: guard.error }, guard.status);

  const roles = await listRoles();
  return c.json(roles, 200);
});

const createRoleRoute = createRoute({
  method: "post",
  path: "/roles",
  tags: ["admin"],
  summary: "Create a Role (requires rbac.roles.manage)",
  request: {
    body: {
      content: { "application/json": { schema: z.object({ name: z.string().min(1) }) } },
    },
  },
  responses: {
    201: { description: "Role created", content: { "application/json": { schema: roleSchema } } },
    401: {
      description: "Missing or invalid caller access token",
      content: { "application/json": { schema: errorResponseSchema } },
    },
    403: {
      description: "Caller lacks rbac.roles.manage",
      content: { "application/json": { schema: errorResponseSchema } },
    },
  },
});

adminRoutes.openapi(createRoleRoute, async (c) => {
  const guard = await requireRoleManager(c);
  if (!guard.ok) return c.json({ error: guard.error }, guard.status);

  const { name } = c.req.valid("json");
  const role = await createRole(name);
  return c.json(role, 201);
});

const deleteRoleRoute = createRoute({
  method: "delete",
  path: "/roles/{roleId}",
  tags: ["admin"],
  summary: "Delete a Role (requires rbac.roles.manage)",
  request: { params: z.object({ roleId: z.string().uuid() }) },
  responses: {
    204: { description: "Role deleted" },
    401: {
      description: "Missing or invalid caller access token",
      content: { "application/json": { schema: errorResponseSchema } },
    },
    403: {
      description: "Caller lacks rbac.roles.manage",
      content: { "application/json": { schema: errorResponseSchema } },
    },
  },
});

adminRoutes.openapi(deleteRoleRoute, async (c) => {
  const guard = await requireRoleManager(c);
  if (!guard.ok) return c.json({ error: guard.error }, guard.status);

  const { roleId } = c.req.valid("param");
  await deleteRole(roleId);
  return c.body(null, 204);
});

const addRuleRoute = createRoute({
  method: "post",
  path: "/roles/{roleId}/rules",
  tags: ["admin"],
  summary: "Add a rule to a Role (requires rbac.roles.manage)",
  request: {
    params: z.object({ roleId: z.string().uuid() }),
    body: {
      content: { "application/json": { schema: z.object({ rule: z.string().min(1) }) } },
    },
  },
  responses: {
    204: { description: "Rule added" },
    401: {
      description: "Missing or invalid caller access token",
      content: { "application/json": { schema: errorResponseSchema } },
    },
    403: {
      description: "Caller lacks rbac.roles.manage",
      content: { "application/json": { schema: errorResponseSchema } },
    },
  },
});

adminRoutes.openapi(addRuleRoute, async (c) => {
  const guard = await requireRoleManager(c);
  if (!guard.ok) return c.json({ error: guard.error }, guard.status);

  const { roleId } = c.req.valid("param");
  const { rule } = c.req.valid("json");
  await addRuleToRole(roleId, rule);
  return c.body(null, 204);
});

const removeRuleRoute = createRoute({
  method: "delete",
  path: "/roles/{roleId}/rules/{rule}",
  tags: ["admin"],
  summary: "Remove a rule from a Role (requires rbac.roles.manage)",
  request: {
    params: z.object({ roleId: z.string().uuid(), rule: z.string() }),
  },
  responses: {
    204: { description: "Rule removed" },
    401: {
      description: "Missing or invalid caller access token",
      content: { "application/json": { schema: errorResponseSchema } },
    },
    403: {
      description: "Caller lacks rbac.roles.manage",
      content: { "application/json": { schema: errorResponseSchema } },
    },
  },
});

adminRoutes.openapi(removeRuleRoute, async (c) => {
  const guard = await requireRoleManager(c);
  if (!guard.ok) return c.json({ error: guard.error }, guard.status);

  const { roleId, rule } = c.req.valid("param");
  await removeRuleFromRole(roleId, rule);
  return c.body(null, 204);
});

// ticket #21:查詢用的兩支,讓 Owner 在管理介面能看到「這個 Role 現在有哪些規則」跟「系統裡
// 全部可用規則」,不用手動打字。都沿用 rbac.roles.manage,跟建立/刪除 Role/Rule 是同一種能力。
const listRulesForRoleRoute = createRoute({
  method: "get",
  path: "/roles/{roleId}/rules",
  tags: ["admin"],
  summary: "List the rules a Role currently has (requires rbac.roles.manage)",
  request: { params: z.object({ roleId: z.string().uuid() }) },
  responses: {
    200: {
      description: "Rules",
      content: { "application/json": { schema: z.array(z.string()) } },
    },
    401: {
      description: "Missing or invalid caller access token",
      content: { "application/json": { schema: errorResponseSchema } },
    },
    403: {
      description: "Caller lacks rbac.roles.manage",
      content: { "application/json": { schema: errorResponseSchema } },
    },
  },
});

adminRoutes.openapi(listRulesForRoleRoute, async (c) => {
  const guard = await requireRoleManager(c);
  if (!guard.ok) return c.json({ error: guard.error }, guard.status);

  const { roleId } = c.req.valid("param");
  const rules = await listRulesForRole(roleId);
  return c.json(rules, 200);
});

const knownRuleSchema = z.object({
  rule: z.string(),
  description: z.string(),
});

const listKnownRulesRoute = createRoute({
  method: "get",
  path: "/rules",
  tags: ["admin"],
  summary: "List the KNOWN_RULES catalog of every grantable rule (requires rbac.roles.manage)",
  responses: {
    200: {
      description: "Known rules",
      content: { "application/json": { schema: z.array(knownRuleSchema) } },
    },
    401: {
      description: "Missing or invalid caller access token",
      content: { "application/json": { schema: errorResponseSchema } },
    },
    403: {
      description: "Caller lacks rbac.roles.manage",
      content: { "application/json": { schema: errorResponseSchema } },
    },
  },
});

adminRoutes.openapi(listKnownRulesRoute, async (c) => {
  const guard = await requireRoleManager(c);
  if (!guard.ok) return c.json({ error: guard.error }, guard.status);

  return c.json(KNOWN_RULES, 200);
});

type WhitelistGuard =
  | { ok: true; userId: string }
  | { ok: false; status: 401 | 403; error: string };

async function requireWhitelistManager(c: Context): Promise<WhitelistGuard> {
  const auth = await authenticateAdminCaller(c);
  if (!auth.ok) {
    return { ok: false, status: auth.status, error: auth.error };
  }

  if (!(await canManageWhitelist(auth.userId))) {
    return { ok: false, status: 403, error: "forbidden" };
  }

  return { ok: true, userId: auth.userId };
}

const listWhitelistRoute = createRoute({
  method: "get",
  path: "/whitelist",
  tags: ["admin"],
  summary: "List invite whitelist entries (requires admin.whitelist.manage)",
  responses: {
    200: {
      description: "Whitelist entries",
      content: { "application/json": { schema: z.array(whitelistEntrySchema) } },
    },
    401: {
      description: "Missing or invalid caller access token",
      content: { "application/json": { schema: errorResponseSchema } },
    },
    403: {
      description: "Caller lacks admin.whitelist.manage",
      content: { "application/json": { schema: errorResponseSchema } },
    },
  },
});

adminRoutes.openapi(listWhitelistRoute, async (c) => {
  const guard = await requireWhitelistManager(c);
  if (!guard.ok) return c.json({ error: guard.error }, guard.status);

  const entries = await listWhitelist();
  return c.json(entries, 200);
});

const addToWhitelistRoute = createRoute({
  method: "post",
  path: "/whitelist",
  tags: ["admin"],
  summary: "Add (or update) an invite whitelist entry (requires admin.whitelist.manage)",
  request: {
    body: {
      content: {
        "application/json": {
          schema: z.object({ email: z.string().email(), roleName: roleNameSchema }),
        },
      },
    },
  },
  responses: {
    201: {
      description: "Whitelist entry created or updated",
      content: { "application/json": { schema: whitelistEntrySchema } },
    },
    401: {
      description: "Missing or invalid caller access token",
      content: { "application/json": { schema: errorResponseSchema } },
    },
    403: {
      description: "Caller lacks admin.whitelist.manage",
      content: { "application/json": { schema: errorResponseSchema } },
    },
  },
});

adminRoutes.openapi(addToWhitelistRoute, async (c) => {
  const guard = await requireWhitelistManager(c);
  if (!guard.ok) return c.json({ error: guard.error }, guard.status);

  const { email, roleName } = c.req.valid("json");
  const entry = await addToWhitelist(guard.userId, email, roleName);
  return c.json(entry, 201);
});

const removeFromWhitelistRoute = createRoute({
  method: "delete",
  path: "/whitelist/{email}",
  tags: ["admin"],
  summary: "Remove an invite whitelist entry (requires admin.whitelist.manage)",
  request: { params: z.object({ email: z.string().email() }) },
  responses: {
    204: { description: "Whitelist entry removed" },
    401: {
      description: "Missing or invalid caller access token",
      content: { "application/json": { schema: errorResponseSchema } },
    },
    403: {
      description: "Caller lacks admin.whitelist.manage",
      content: { "application/json": { schema: errorResponseSchema } },
    },
  },
});

adminRoutes.openapi(removeFromWhitelistRoute, async (c) => {
  const guard = await requireWhitelistManager(c);
  if (!guard.ok) return c.json({ error: guard.error }, guard.status);

  const { email } = c.req.valid("param");
  await removeFromWhitelist(email);
  return c.body(null, 204);
});
