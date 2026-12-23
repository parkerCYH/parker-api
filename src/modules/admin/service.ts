import { listRoles, roleHasRule } from "../rbac/index.js";
import { env } from "../../shared/env.js";
import { exchangeLoginCode, getPlayerProfile } from "../auth/index.js";
import * as repo from "./repository.js";

function isBootstrapOwnerEmail(email: string): boolean {
  const allowlist = env.SUPER_ADMIN_EMAILS.split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
  return allowlist.includes(email.toLowerCase());
}

// rbac 只匯出 listRoles(),沒有 findByName——Role 目錄很小,直接查全部再找同名的就夠了。
async function findRoleIdByName(name: string): Promise<string | undefined> {
  const roles = await listRoles();
  return roles.find((role) => role.name === name)?.id;
}

export function toPublicUser(user: {
  id: string;
  email: string;
  name: string;
  avatarUrl: string | null;
  roleId: string | null;
  rejectedAt: Date | null;
}) {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    avatarUrl: user.avatarUrl,
    status: user.roleId ? ("approved" as const) : user.rejectedAt ? ("rejected" as const) : ("pending" as const),
  };
}

export type ApplyOrLoginResult =
  | { status: "pending"; userId: string }
  | { status: "approved"; user: ReturnType<typeof toPublicUser> };

// ADR-0001:User 不是自動註冊,是「申請 → 待審核 → 既有 User 核准」,除非命中下面兩種
// 自動核准情境之一:
//   1. 邀請白名單(Owner 預先登記 email + Role)——優先順序最高,是日常「已知會加入的人」用的
//   2. SUPER_ADMIN_EMAILS bootstrap——系統剛啟動、還沒有任何 User 可以核准或維護白名單時的
//      一次性特判,略過審核直接核准為 Owner(ADR-0007:Owner 才是 SuperAdmin 的規則超集)
// 兩者都沒命中才落回原本「建立待審核紀錄」的流程。
async function admit(player: { id: string; email: string }) {
  const user = await repo.findUserById(player.id);
  if (user?.roleId) return user;

  const whitelistEntry = await repo.findWhitelistEntryByEmail(player.email);
  const roleId =
    whitelistEntry?.roleId ?? (isBootstrapOwnerEmail(player.email) ? await findRoleIdByName("Owner") : undefined);
  if (!roleId) return undefined;

  const approval = { roleId, approvedBy: whitelistEntry?.createdBy, approvedAt: new Date() };
  return user ? repo.updateUserRole(player.id, approval) : repo.createUser({ id: player.id, ...approval });
}

export async function applyOrLogin(player: { id: string; email: string }): Promise<ApplyOrLoginResult> {
  const admitted = await admit(player);
  if (admitted) return { status: "approved", user: toPublicUser(admitted) };

  const user = (await repo.findUserById(player.id)) ?? (await repo.createUser({ id: player.id }));
  if (!user) {
    throw new Error("user_not_found");
  }
  return { status: "pending", userId: user.id };
}

export async function admitAdminUser(playerId: string) {
  const profile = await getPlayerProfile(playerId);
  if (!profile) return undefined;
  const user = await admit({ id: playerId, email: profile.email });
  return user ? toPublicUser(user) : undefined;
}

// ADR-0007:沒有角色名稱特判——一個 Role 能做什麼完全由 rbac.role_rules 裡實際塞了哪些規則
// 決定。canUser 只是查這個 User 的 roleId,再問 rbac 這個 roleId 有沒有這條規則。
export async function canUser(userId: string, rule: string): Promise<boolean> {
  const user = await repo.findUserById(userId);
  if (!user || !user.roleId) return false;

  return roleHasRule(user.roleId, rule);
}

export async function canApproveUsers(userId: string): Promise<boolean> {
  return canUser(userId, "admin.users.approve");
}

export async function approveUser(callerId: string, targetUserId: string, roleName: string) {
  const roleId = await findRoleIdByName(roleName);
  if (!roleId) {
    throw new Error("unknown_role");
  }

  const user = await repo.updateUserRole(targetUserId, {
    roleId,
    approvedBy: callerId,
    approvedAt: new Date(),
  });

  if (!user) {
    throw new Error("user_not_found");
  }

  return toPublicUser(user);
}

export async function canManageWhitelist(userId: string): Promise<boolean> {
  return canUser(userId, "admin.whitelist.manage");
}

export async function canViewUsers(userId: string): Promise<boolean> {
  return canUser(userId, "admin.users.view");
}

export async function listUsers(status?: repo.UserStatus) {
  const rows = await repo.listUsers(status);
  return rows.map(toPublicUser);
}

export async function rejectUser(targetUserId: string) {
  const user = await repo.rejectUser(targetUserId);
  if (!user) {
    throw new Error("user_not_found");
  }
  return toPublicUser(user);
}

export async function addToWhitelist(callerId: string, email: string, roleName: string) {
  const roleId = await findRoleIdByName(roleName);
  if (!roleId) {
    throw new Error("unknown_role");
  }

  return repo.upsertWhitelistEntry({ email, roleId, createdBy: callerId });
}

export async function listWhitelist() {
  return repo.listWhitelistEntries();
}

export async function removeFromWhitelist(email: string): Promise<void> {
  return repo.deleteWhitelistEntryByEmail(email);
}

export async function exchangeAdminLoginCode(code: string) {
  const exchanged = await exchangeLoginCode(code);
  if (!exchanged) return undefined;
  const user = await repo.findUserById(exchanged.playerId);
  if (!user) return undefined;
  return { sessionToken: exchanged.sessionToken, user: toPublicUser(user) };
}
