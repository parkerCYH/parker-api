import { createCat, listCatsForPlayer } from "../modules/cat-care/index.js";
import { upsertFixedHouseUser } from "../modules/admin/index.js";
import { grantAccess, upsertFixedHousePlayer } from "../modules/auth/index.js";
import { assertLocalParkerApiDatabase } from "./local-database-guard.js";

export const FIXED_PLAYER_EMAIL = "fixed-player@test.parker.local";
export const FIXED_PLAYER_NAME = "Fixed House Player";
export const FIXED_USER_EMAIL = "fixed-user@test.parker.local";
export const FIXED_USER_NAME = "Fixed House User";
export const FIXED_USER_ROLE_NAME = "House Player Fixed User";
export const FIXED_CAT_NAME = "Fixed House Cat";

export interface SeedTargets {
  playerEmail: string;
  userEmail: string;
  userRoleName: string;
}

export const FIXED_SEED_TARGETS: SeedTargets = {
  playerEmail: FIXED_PLAYER_EMAIL,
  userEmail: FIXED_USER_EMAIL,
  userRoleName: FIXED_USER_ROLE_NAME,
};

export async function seedFixedHousePlayer(
  connectionString: string | undefined,
  password: string | undefined,
  targets: SeedTargets = FIXED_SEED_TARGETS,
) {
  assertLocalParkerApiDatabase(connectionString);
  if (!password) {
    throw new Error("HOUSE_PLAYER_SEED_PASSWORD is not set: set it in .env to seed the fixed House Player");
  }

  const playerId = await upsertFixedHousePlayer({
    email: targets.playerEmail,
    name: FIXED_PLAYER_NAME,
    password,
  });
  await grantAccess(playerId, "catCare.access");

  const cats = await listCatsForPlayer(playerId);
  if (!cats.some((cat) => cat.name === FIXED_CAT_NAME)) {
    await createCat(playerId, { name: FIXED_CAT_NAME });
  }
  await upsertFixedHouseUser({
    email: targets.userEmail,
    name: FIXED_USER_NAME,
    password,
    roleName: targets.userRoleName,
  });
  return playerId;
}
