import { hashPassword, verifyPassword } from "./password.js";
import * as repo from "./repository.js";
import type { GoogleProfile } from "./google-oauth.js";

function toPublicPlayer(player: { id: string; email: string; name: string; avatarUrl: string | null }) {
  return { id: player.id, email: player.email, name: player.name, avatarUrl: player.avatarUrl };
}

export async function canPlayer(playerId: string, rule: string): Promise<boolean> {
  return repo.hasGrant(playerId, rule);
}

export const grantAccess = repo.grantAccess;
export const revokeAccess = repo.revokeAccess;
export const listPlayersWithAccess = repo.listPlayerIdsWithGrant;

// 給其他 module 的 gateway route 用(見 ticket #20):cat-care 等 service 只知道 player_id,
// 沒有 email/name 這類基本資料,組合 admin 的回應時需要這支補上 Player 基本資料。
export async function getPlayerProfile(playerId: string) {
  const player = await repo.findPlayerById(playerId);
  if (!player) return undefined;
  return toPublicPlayer(player);
}

// 給 cat-care 的邀請功能用(ticket #24):用 email 查既有帳號,找不到就代表對方還沒登入過
// parker-api,由呼叫端決定怎麼處理(cat-care 是家庭共用工具,不做邀請碼機制)。
export async function getPlayerByEmail(email: string) {
  const player = await repo.findPlayerByEmail(email);
  if (!player) return undefined;
  return toPublicPlayer(player);
}

export async function findOrCreatePlayer(profile: GoogleProfile) {
  const linked = await repo.findAccount("google", profile.sub);
  if (linked) {
    const player = await repo.findPlayerById(linked.userId);
    if (player) return player;
  }
  const existing = await repo.findPlayerByEmail(profile.email);
  const player =
    existing ??
    (await repo.createPlayer({
      email: profile.email,
      name: profile.name,
      avatarUrl: profile.picture,
      emailVerified: true,
    }));
  if (!linked) {
    await repo.createAccount({ userId: player.id, providerId: "google", accountId: profile.sub });
  }
  return player;
}

export async function createCredentialPlayer(input: { id?: string; email: string; name: string; password: string }) {
  const player = await repo.createPlayer({
    id: input.id,
    email: input.email,
    name: input.name,
    emailVerified: true,
  });
  await repo.setCredentialPassword(player.id, await hashPassword(input.password));
  return player;
}

export async function setCredentialPlayerPassword(playerId: string, password: string): Promise<void> {
  await repo.setCredentialPassword(playerId, await hashPassword(password));
}

export async function verifyCredentialLogin(email: string, password: string) {
  const player = await repo.findPlayerByEmail(email);
  const account = player ? await repo.findCredentialAccount(player.id) : undefined;
  const ok = await verifyPassword(password, account?.password);
  return ok ? player : undefined;
}
