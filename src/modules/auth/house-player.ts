import { randomUUID } from "node:crypto";
import type { DbTransaction } from "../../shared/db.js";
import { HouseDeleteRejected } from "../../shared/house-delete-rejected.js";
import { generatePassword, hashPassword, verifyPassword } from "./password.js";
import * as repo from "./repository.js";
import { createSessionToken } from "./login-exchange.js";
import { canPlayer, grantAccess } from "./service.js";

export const HOUSE_PLAYER_EMAIL_DOMAIN = "test.parker.local";

export async function createHousePlayer(input: { name?: string; password?: string }) {
  const id = randomUUID();
  const password = input.password ?? generatePassword();
  const player = await repo.createPlayer({
    id,
    email: `house-player-${id}@${HOUSE_PLAYER_EMAIL_DOMAIN}`,
    name: input.name ?? `House Player ${id.slice(0, 8)}`,
    emailVerified: true,
  });
  await repo.setCredentialPassword(player.id, await hashPassword(password));
  return { playerId: player.id, email: player.email, name: player.name, password };
}

export type HousePlayerLoginResult =
  | { kind: "ok"; playerId: string; sessionToken: string }
  | { kind: "invalid_credentials" }
  | { kind: "forbidden_app"; playerId: string };

export type HousePlayerLoginPolicy = (playerId: string, app: string) => Promise<"ok" | "forbidden_app">;

export const grantAndCheckAppAccess: HousePlayerLoginPolicy = async (playerId, app) => {
  if (app === "catCare" || app === "weather") {
    await grantAccess(playerId, `${app}.access`);
  }
  return (await canPlayer(playerId, `${app}.access`)) ? "ok" : "forbidden_app";
};

export async function loginHousePlayer(
  input: { email: string; password: string; app: string },
  policy: HousePlayerLoginPolicy = grantAndCheckAppAccess,
): Promise<HousePlayerLoginResult> {
  const player = await repo.findPlayerByEmail(input.email);
  const account = player ? await repo.findCredentialAccount(player.id) : undefined;
  const passwordOk = await verifyPassword(input.password, account?.password);
  if (!player || !passwordOk) return { kind: "invalid_credentials" };

  if ((await policy(player.id, input.app)) === "forbidden_app") {
    return { kind: "forbidden_app", playerId: player.id };
  }

  const sessionToken = await createSessionToken(player.id);
  console.info(`[auth] house-player login playerId=${player.id} app=${input.app}`);
  return { kind: "ok", playerId: player.id, sessionToken };
}

export async function upsertFixedHousePlayer(input: { email: string; name: string; password: string }) {
  const passwordHash = await hashPassword(input.password);
  const existing = await repo.findPlayerByEmail(input.email);
  if (existing) {
    await repo.setCredentialPassword(existing.id, passwordHash);
    return existing.id;
  }
  const player = await repo.createPlayer({ email: input.email, name: input.name, emailVerified: true });
  await repo.setCredentialPassword(player.id, passwordHash);
  return player.id;
}

const GENERATED_PLAYER_EMAIL = new RegExp(
  `^house-player-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}@${HOUSE_PLAYER_EMAIL_DOMAIN.replaceAll(".", "\\.")}$`,
);
const FIXED_PLAYER_EMAIL = new RegExp(`^fixed-[a-z-]+@${HOUSE_PLAYER_EMAIL_DOMAIN.replaceAll(".", "\\.")}$`);

export async function assertDeletableHousePlayers(tx: DbTransaction, ids: string[]): Promise<void> {
  const found = await repo.listPlayersByIdsInTx(tx, ids);
  if (found.length !== ids.length) throw new HouseDeleteRejected("not_found");
  for (const player of found) {
    if (FIXED_PLAYER_EMAIL.test(player.email)) throw new HouseDeleteRejected("fixed_account");
    if (!GENERATED_PLAYER_EMAIL.test(player.email)) throw new HouseDeleteRejected("not_house_player");
  }
}

export async function deleteHousePlayerRows(tx: DbTransaction, ids: string[]): Promise<void> {
  await repo.deletePlayersInTx(tx, ids);
}
