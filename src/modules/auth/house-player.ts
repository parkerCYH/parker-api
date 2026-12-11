import { randomUUID } from "node:crypto";
import type { DbTransaction } from "../../shared/db.js";
import { HouseDeleteRejected } from "../../shared/house-delete-rejected.js";
import { createSessionToken } from "./login-exchange.js";
import * as repo from "./repository.js";
import { canPlayer, grantAccess } from "./service.js";

export const HOUSE_PLAYER_EMAIL_DOMAIN = "test.parker.local";

export const HOUSE_PLAYER_APPS = ["catCare", "weather"] as const;
export type HousePlayerApp = (typeof HOUSE_PLAYER_APPS)[number];

export async function createHousePlayer(input: { name?: string; app: HousePlayerApp }) {
  const id = randomUUID();
  const player = await repo.createPlayer({
    id,
    email: `house-player-${id}@${HOUSE_PLAYER_EMAIL_DOMAIN}`,
    name: input.name ?? `House Player ${id.slice(0, 8)}`,
    emailVerified: true,
  });
  await grantAccess(player.id, `${input.app}.access`);
  const sessionToken = await createSessionToken(player.id);
  return { playerId: player.id, email: player.email, name: player.name, sessionToken };
}

export type HousePlayerLoginPolicy = (playerId: string, app: string) => Promise<"ok" | "forbidden_app">;

export const grantAndCheckAppAccess: HousePlayerLoginPolicy = async (playerId, app) => {
  if (app === "catCare" || app === "weather") {
    await grantAccess(playerId, `${app}.access`);
  }
  return (await canPlayer(playerId, `${app}.access`)) ? "ok" : "forbidden_app";
};

const GENERATED_PLAYER_EMAIL = new RegExp(
  `^house-player-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}@${HOUSE_PLAYER_EMAIL_DOMAIN.replaceAll(".", "\\.")}$`,
);

export async function assertDeletableHousePlayers(tx: DbTransaction, ids: string[]): Promise<void> {
  const found = await repo.listPlayersByIdsInTx(tx, ids);
  if (found.length !== ids.length) throw new HouseDeleteRejected("not_found");
  for (const player of found) {
    if (!GENERATED_PLAYER_EMAIL.test(player.email)) throw new HouseDeleteRejected("not_house_player");
  }
}

export async function deleteHousePlayerRows(tx: DbTransaction, ids: string[]): Promise<void> {
  await repo.deletePlayersInTx(tx, ids);
}
