import { randomUUID } from "node:crypto";
import { and, inArray, isNotNull, notInArray, or } from "drizzle-orm";
import { generatePassword, hashPassword, verifyPassword } from "../auth/index.js";
import { db, type DbTransaction } from "../../shared/db.js";
import { HouseDeleteRejected } from "../../shared/house-delete-rejected.js";
import {
  addRuleToRole,
  createRole,
  createRoleWithRules,
  deleteRolesInTx,
  findRoleByName,
  KNOWN_RULES,
  listRolesByNamesInTx,
} from "../rbac/index.js";
import * as repo from "./repository.js";
import { inviteWhitelist, loginExchangeCodes, refreshTokens, users } from "./schema.js";
import { createLoginExchangeCode, issueSession, toPublicUser } from "./service.js";

export const HOUSE_USER_EMAIL_DOMAIN = "test.parker.local";
const HOUSE_USER_GOOGLE_SUB_PREFIX = "house-player-user-";
const LOGIN_CODE_TTL_SECONDS = 60;

export type HouseUserStatus = "pending" | "approved" | "rejected";

export class HouseUserError extends Error {
  constructor(
    readonly code: "unknown_rule" | "rules_not_allowed" | "user_not_found" | "not_house_player" | "not_approved",
  ) {
    super(code);
  }
}

export async function createHouseUser(input: { name?: string; status?: HouseUserStatus; rules?: string[] }) {
  const status = input.status ?? "approved";
  const rules = [...new Set(input.rules ?? [])];
  const known = new Set(KNOWN_RULES.map((entry) => entry.rule));
  if (rules.some((rule) => !known.has(rule))) throw new HouseUserError("unknown_rule");
  if (status !== "approved" && rules.length > 0) throw new HouseUserError("rules_not_allowed");

  const id = randomUUID();
  const password = generatePassword();
  const passwordHash = await hashPassword(password);
  const email = `house-player-user-${id}@${HOUSE_USER_EMAIL_DOMAIN}`;
  const name = input.name ?? `House User ${id.slice(0, 8)}`;

  return db.transaction(async (tx) => {
    let role: { id: string; name: string } | undefined;
    if (status === "approved") {
      role = await createRoleWithRules(tx, `house-player-role-${id}`, rules);
    }
    const [user] = await tx
      .insert(users)
      .values({
        googleSub: `${HOUSE_USER_GOOGLE_SUB_PREFIX}${id}`,
        email,
        name,
        passwordHash,
        roleId: role?.id,
        approvedAt: role ? new Date() : undefined,
        rejectedAt: status === "rejected" ? new Date() : undefined,
      })
      .returning();
    return {
      userId: user.id,
      email: user.email,
      name: user.name,
      status,
      password,
      roleId: role?.id,
      roleName: role?.name,
      rules,
    };
  });
}

export type HouseUserLoginResult =
  | { kind: "invalid_credentials" }
  | { kind: "pending"; userId: string }
  | {
      kind: "approved";
      accessToken: string;
      refreshToken: string;
      user: ReturnType<typeof toPublicUser>;
    };

export async function loginHouseUser(input: { email: string; password: string }): Promise<HouseUserLoginResult> {
  const user = await repo.findUserByEmail(input.email);
  const passwordOk = await verifyPassword(input.password, user?.passwordHash);
  if (!user || !passwordOk) return { kind: "invalid_credentials" };

  if (!user.roleId) {
    console.info(`[admin] house-player login pending userId=${user.id}`);
    return { kind: "pending", userId: user.id };
  }

  const session = await issueSession(user.id);
  console.info(`[admin] house-player login userId=${user.id}`);
  return { kind: "approved", ...session, user: toPublicUser(user) };
}

export async function createHouseUserLoginCode(userId: string) {
  const user = await repo.findUserById(userId);
  if (!user) throw new HouseUserError("user_not_found");
  const isHouseUser =
    user.googleSub.startsWith(HOUSE_USER_GOOGLE_SUB_PREFIX) && user.email.endsWith(`@${HOUSE_USER_EMAIL_DOMAIN}`);
  if (!isHouseUser) throw new HouseUserError("not_house_player");
  if (!user.roleId) throw new HouseUserError("not_approved");

  const code = await createLoginExchangeCode(user.id);
  console.info(`[admin] house-player login code issued userId=${user.id}`);
  return { code, expiresInSeconds: LOGIN_CODE_TTL_SECONDS };
}

export async function upsertFixedHouseUser(input: {
  email: string;
  name: string;
  password: string;
  roleName: string;
}) {
  const passwordHash = await hashPassword(input.password);
  const role = (await findRoleByName(input.roleName)) ?? (await createRole(input.roleName));
  for (const { rule } of KNOWN_RULES) {
    await addRuleToRole(role.id, rule);
  }

  const existing = await repo.findUserByEmail(input.email);
  if (existing) {
    await repo.setHouseUserState(existing.id, { passwordHash, roleId: role.id, approvedAt: new Date() });
    return existing.id;
  }
  const user = await repo.createUser({
    googleSub: `${HOUSE_USER_GOOGLE_SUB_PREFIX}fixed-${input.email}`,
    email: input.email,
    name: input.name,
    roleId: role.id,
    approvedAt: new Date(),
  });
  await repo.setHouseUserState(user.id, { passwordHash, roleId: role.id, approvedAt: user.approvedAt ?? new Date() });
  return user.id;
}

const GENERATED_USER_GOOGLE_SUB = /^house-player-user-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

export async function deleteHouseUsers(userIds: string[]): Promise<void> {
  await db.transaction(async (tx) => {
    await deleteHouseUsersInTx(tx, userIds);
  });
}

export async function deleteHouseUsersInTx(tx: DbTransaction, ids: string[]): Promise<void> {
  const found = await tx.select().from(users).where(inArray(users.id, ids));
  if (found.length !== ids.length) throw new HouseDeleteRejected("not_found");

  const roleNames: string[] = [];
  for (const user of found) {
    if (user.googleSub.startsWith(`${HOUSE_USER_GOOGLE_SUB_PREFIX}fixed-`)) {
      throw new HouseDeleteRejected("fixed_account");
    }
    const match = GENERATED_USER_GOOGLE_SUB.exec(user.googleSub);
    if (!match || user.email !== `house-player-user-${match[1]}@${HOUSE_USER_EMAIL_DOMAIN}`) {
      throw new HouseDeleteRejected("not_house_player");
    }
    roleNames.push(`house-player-role-${match[1]}`);
  }

  const roleIds = (await listRolesByNamesInTx(tx, roleNames)).map((role) => role.id);

  const approvedOthers = await tx
    .select({ id: users.id })
    .from(users)
    .where(and(isNotNull(users.approvedBy), inArray(users.approvedBy, ids), notInArray(users.id, ids)))
    .limit(1);
  if (approvedOthers.length > 0) throw new HouseDeleteRejected("approved_other_user");

  if (roleIds.length > 0) {
    const roleUsers = await tx
      .select({ id: users.id })
      .from(users)
      .where(and(inArray(users.roleId, roleIds), notInArray(users.id, ids)))
      .limit(1);
    const roleEntries = await tx
      .select({ id: inviteWhitelist.id })
      .from(inviteWhitelist)
      .where(and(inArray(inviteWhitelist.roleId, roleIds), notInArray(inviteWhitelist.createdBy, ids)))
      .limit(1);
    if (roleUsers.length > 0 || roleEntries.length > 0) throw new HouseDeleteRejected("role_in_use");
  }

  const whitelistFilter =
    roleIds.length > 0
      ? or(inArray(inviteWhitelist.createdBy, ids), inArray(inviteWhitelist.roleId, roleIds))
      : inArray(inviteWhitelist.createdBy, ids);
  await tx.delete(inviteWhitelist).where(whitelistFilter);
  await tx.delete(loginExchangeCodes).where(inArray(loginExchangeCodes.userId, ids));
  await tx.delete(refreshTokens).where(inArray(refreshTokens.userId, ids));
  await tx.delete(users).where(inArray(users.id, ids));
  if (roleIds.length > 0) await deleteRolesInTx(tx, roleIds);
}
