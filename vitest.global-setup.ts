import { assertLocalParkerApiDatabase } from "./src/shared/local-database-guard.js";
import { acquireTestRunLock } from "./src/shared/test-run-lock.js";

export default function setup() {
  assertLocalParkerApiDatabase(process.env.VITEST_DB_URL);
  return acquireTestRunLock();
}
