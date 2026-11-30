import { assertDeletableHousePlayers, deleteHousePlayerRows } from "../modules/auth/index.js";
import { deleteCatCareDataForPlayers, discardBloodworkJobs } from "../modules/cat-care/index.js";
import { db } from "./db.js";

export async function deleteHousePlayers(playerIds: string[]): Promise<void> {
  const ids = [...new Set(playerIds)];
  const catIds = await db.transaction(async (tx) => {
    await assertDeletableHousePlayers(tx, ids);
    const deletedCatIds = await deleteCatCareDataForPlayers(tx, ids);
    await deleteHousePlayerRows(tx, ids);
    return deletedCatIds;
  });
  discardBloodworkJobs({ catIds, playerIds: ids });
}
