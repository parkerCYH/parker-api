import { seedFixedHousePlayer } from "../src/shared/seed-fixed-house-player.js";

try {
  const playerId = await seedFixedHousePlayer(process.env.DATABASE_URL, process.env.HOUSE_PLAYER_SEED_PASSWORD);
  console.log(`fixed House Player ready: ${playerId}`);
  process.exit(0);
} catch (error) {
  console.error((error as Error).message);
  process.exit(1);
}
