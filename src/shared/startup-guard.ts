import { activeDatabaseUrl } from "./db.js";
import { isHousePlayerEnabled } from "./house-player-gate.js";
import { assertLocalParkerApiDatabase } from "./local-database-guard.js";

export function assertStartupDatabase(): void {
  if (!isHousePlayerEnabled()) return;
  assertLocalParkerApiDatabase(activeDatabaseUrl());
}

export function exitUnlessStartupDatabaseSafe(): void {
  try {
    assertStartupDatabase();
  } catch (error) {
    const reason = error instanceof Error ? error.message : "unknown reason";
    console.error(`parker-api refused to start: House Player is enabled but ${reason}`);
    process.exit(1);
  }
}
