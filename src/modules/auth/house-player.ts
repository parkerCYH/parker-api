import { randomUUID } from "node:crypto";
import type { DbTransaction } from "../../shared/db.js";
import { HouseDeleteRejected } from "../../shared/house-delete-rejected.js";
import { generatePassword, hashPassword, verifyPassword } from "./password.js";
import * as repo from "./repository.js";
import { canPlayer, grantAccess, issueSession } from "./service.js";

export const HOUSE_PLAYER_EMAIL_DOMAIN = "test.parker.local";

export async function createHousePlayer(input: { name?: string; password?: string }) {
  const id = randomUUID();
  const password = input.password ?? generatePassword();
  const player = await repo.createPlayer({
    googleSub: `house-player-${id}`,
    email: `house-player-${id}@${HOUSE_PLAYER_EMAIL_DOMAIN}`,
    name: input.name ?? `House Player ${id.slice(0, 8)}`,
    passwordHash: await hashPassword(password),
  });
  return { playerId: player.id, email: player.email, name: player.name, password };
}

export type HousePlayerLoginResult =
  | { kind: "ok"; playerId: string; accessToken: string; refreshToken: string }
  | { kind: "invalid_credentials" }
  | { kind: "forbidden_app"; playerId: string };

export async function loginHousePlayer(input: {
  email: string;
  password: string;
  app: string;
}): Promise<HousePlayerLoginResult> {
  const player = await repo.findPlayerByEmail(input.email);
  const passwordOk = await verifyPassword(input.password, player?.passwordHash);
  if (!player || !passwordOk) return { kind: "invalid_credentials" };

  if (input.app === "catCare") {
    await grantAccess(player.id, "catCare.access");
  }
  if (!(await canPlayer(player.id, `${input.app}.access`))) {
    return { kind: "forbidden_app", playerId: player.id };
  }

  const session = await issueSession(player.id);
  console.info(`[auth] house-player login playerId=${player.id} app=${input.app}`);
  return { kind: "ok", playerId: player.id, ...session };
}

export async function upsertFixedHousePlayer(input: { email: string; name: string; password: string }) {
  const passwordHash = await hashPassword(input.password);
  const existing = await repo.findPlayerByEmail(input.email);
  if (existing) {
    await repo.setPlayerPasswordHash(existing.id, passwordHash);
    return existing.id;
  }
  const player = await repo.createPlayer({
    googleSub: `house-player-fixed-${input.email}`,
    email: input.email,
    name: input.name,
    passwordHash,
  });
  return player.id;
}

const GENERATED_PLAYER_GOOGLE_SUB = /^house-player-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

export async function assertDeletableHousePlayers(tx: DbTransaction, ids: string[]): Promise<void> {
  const found = await repo.listPlayersByIdsInTx(tx, ids);
  if (found.length !== ids.length) throw new HouseDeleteRejected("not_found");
  for (const player of found) {
    if (player.googleSub.startsWith("house-player-fixed-")) throw new HouseDeleteRejected("fixed_account");
    const match = GENERATED_PLAYER_GOOGLE_SUB.exec(player.googleSub);
    const expectedEmail = match ? `house-player-${match[1]}@${HOUSE_PLAYER_EMAIL_DOMAIN}` : undefined;
    if (!expectedEmail || player.email !== expectedEmail) throw new HouseDeleteRejected("not_house_player");
  }
}

export async function deleteHousePlayerRows(tx: DbTransaction, ids: string[]): Promise<void> {
  await repo.deletePlayersInTx(tx, ids);
}
