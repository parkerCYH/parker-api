import { resolve } from "node:path";
import { resetDatabase } from "../src/shared/reset-database.js";

try {
  const count = await resetDatabase(process.env.DATABASE_URL, resolve(import.meta.dirname, "../drizzle"));
  console.log(`parker_api reset: ${count} migrations applied`);
  process.exit(0);
} catch (error) {
  console.error((error as Error).message);
  process.exit(1);
}
