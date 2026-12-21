import { assertDeletableHousePlayers, deleteHousePlayerRows } from "../modules/auth/index.js";
import { deleteCatCareDataForPlayers } from "../modules/cat-care/index.js";
import { db } from "./db.js";

export async function deleteHousePlayers(playerIds: string[]): Promise<void> {
  const ids = [...new Set(playerIds)];
  await db.transaction(async (tx) => {
    await assertDeletableHousePlayers(tx, ids);
    await deleteCatCareDataForPlayers(tx, ids);
    await deleteHousePlayerRows(tx, ids);
  });
}
