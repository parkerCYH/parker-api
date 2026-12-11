import { randomUUID } from "node:crypto";
import { and, eq, inArray, isNotNull, notInArray, or } from "drizzle-orm";
import { players } from "../auth/index.js";
import { createLoginExchangeCode, createSessionToken, createVerifiedPlayer, deleteHousePlayerRows } from "../auth/index.js";
import { db, type DbTransaction } from "../../shared/db.js";
import { HouseDeleteRejected } from "../../shared/house-delete-rejected.js";
import {
  createRoleWithRules,
  deleteRolesInTx,
  KNOWN_RULES,
  listRolesByNamesInTx,
} from "../rbac/index.js";
import * as repo from "./repository.js";
import { inviteWhitelist, users } from "./schema.js";

export const HOUSE_USER_EMAIL_DOMAIN = "test.parker.local";
const LOGIN_CODE_TTL_SECONDS = 60;

const HOUSE_USER_EMAIL = new RegExp(
  `^house-player-user-[0-9a-f-]{36}@${HOUSE_USER_EMAIL_DOMAIN.replaceAll(".", "\\.")}$`,
);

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
  const email = `house-player-user-${id}@${HOUSE_USER_EMAIL_DOMAIN}`;
  const name = input.name ?? `House User ${id.slice(0, 8)}`;

  const player = await createVerifiedPlayer({ id, email, name });
  try {
    const created = await db.transaction(async (tx) => {
      let role: { id: string; name: string } | undefined;
      if (status === "approved") {
        role = await createRoleWithRules(tx, `house-player-role-${id}`, rules);
      }
      await tx.insert(users).values({
        id: player.id,
        roleId: role?.id,
        approvedAt: role ? new Date() : undefined,
        rejectedAt: status === "rejected" ? new Date() : undefined,
      });
      return {
        userId: player.id,
        email: player.email,
        name: player.name,
        status,
        roleId: role?.id,
        roleName: role?.name,
        rules,
      };
    });
    const sessionToken = status === "approved" ? await createSessionToken(player.id) : undefined;
    return { ...created, sessionToken };
  } catch (error) {
    await db.transaction((tx) => deleteHousePlayerRows(tx, [player.id]));
    throw error;
  }
}

export async function createHouseUserLoginCode(userId: string) {
  const user = await repo.findUserById(userId);
  if (!user) throw new HouseUserError("user_not_found");
  if (!HOUSE_USER_EMAIL.test(user.email)) throw new HouseUserError("not_house_player");
  if (!user.roleId) throw new HouseUserError("not_approved");

  const code = await createLoginExchangeCode(user.id);
  console.info(`[admin] house-player login code issued userId=${user.id}`);
  return { code, expiresInSeconds: LOGIN_CODE_TTL_SECONDS };
}

const GENERATED_USER_EMAIL = new RegExp(
  `^house-player-user-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})@${HOUSE_USER_EMAIL_DOMAIN.replaceAll(".", "\\.")}$`,
);

export async function deleteHouseUsers(userIds: string[]): Promise<void> {
  await db.transaction(async (tx) => {
    await deleteHouseUsersInTx(tx, userIds);
  });
}

export async function deleteHouseUsersInTx(tx: DbTransaction, ids: string[]): Promise<void> {
  const found = await tx
    .select({ id: users.id, email: players.email })
    .from(users)
    .innerJoin(players, eq(players.id, users.id))
    .where(inArray(users.id, ids));
  if (found.length !== ids.length) throw new HouseDeleteRejected("not_found");

  const roleNames: string[] = [];
  for (const user of found) {
    const match = GENERATED_USER_EMAIL.exec(user.email);
    if (!match) throw new HouseDeleteRejected("not_house_player");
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
  await tx.delete(users).where(inArray(users.id, ids));
  await deleteHousePlayerRows(tx, ids);
  if (roleIds.length > 0) await deleteRolesInTx(tx, roleIds);
}
