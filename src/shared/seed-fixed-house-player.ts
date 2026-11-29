import { createCat, listCatsForPlayer } from "../modules/cat-care/index.js";
import { grantAccess, upsertFixedHousePlayer } from "../modules/auth/index.js";
import { assertLocalParkerApiDatabase } from "./local-database-guard.js";

export const FIXED_PLAYER_EMAIL = "fixed-player@test.parker.local";
export const FIXED_PLAYER_NAME = "Fixed House Player";
export const FIXED_CAT_NAME = "Fixed House Cat";

export async function seedFixedHousePlayer(
  connectionString: string | undefined,
  password: string | undefined,
  email: string = FIXED_PLAYER_EMAIL,
) {
  assertLocalParkerApiDatabase(connectionString);
  if (!password) {
    throw new Error("HOUSE_PLAYER_SEED_PASSWORD is not set: set it in .env to seed the fixed House Player");
  }

  const playerId = await upsertFixedHousePlayer({
    email,
    name: FIXED_PLAYER_NAME,
    password,
  });
  await grantAccess(playerId, "catCare.access");

  const cats = await listCatsForPlayer(playerId);
  if (!cats.some((cat) => cat.name === FIXED_CAT_NAME)) {
    await createCat(playerId, { name: FIXED_CAT_NAME });
  }
  return playerId;
}
