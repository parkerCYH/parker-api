import { resolve } from "node:path";
import { resetDatabase } from "../src/shared/reset-database.js";
import { FIXED_SEED_TARGETS, seedFixedHousePlayer } from "../src/shared/seed-fixed-house-player.js";

if (!process.env.HOUSE_PLAYER_SEED_PASSWORD) {
  console.error("HOUSE_PLAYER_SEED_PASSWORD is not set: set it in .env before reset; nothing was changed");
  process.exit(1);
}

try {
  const count = await resetDatabase(process.env.DATABASE_URL, resolve(import.meta.dirname, "../drizzle"));
  console.log(`parker_api reset: ${count} migrations applied`);
  const playerId = await seedFixedHousePlayer(
    process.env.DATABASE_URL,
    process.env.HOUSE_PLAYER_SEED_PASSWORD,
    FIXED_SEED_TARGETS,
  );
  console.log(`fixed House Player ready: ${playerId}`);
  process.exit(0);
} catch (error) {
  console.error((error as Error).message);
  process.exit(1);
}
