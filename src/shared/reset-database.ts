import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client } from "pg";
import { assertLocalParkerApiDatabase } from "./local-database-guard.js";
import { isTestRunActive } from "./test-run-lock.js";

export async function resetDatabase(connectionString: string | undefined, migrationsFolder: string) {
  assertLocalParkerApiDatabase(connectionString);
  if (isTestRunActive()) {
    throw new Error("Refusing to reset: a vitest or e2e run is in progress");
  }

  const client = new Client({ connectionString });
  await client.connect();
  try {
    const { rows } = await client.query<{ nspname: string }>(
      `SELECT nspname FROM pg_namespace
       WHERE nspname NOT IN ('pg_catalog', 'information_schema', 'public')
         AND nspname NOT LIKE 'pg\\_%'`,
    );
    for (const { nspname } of rows) {
      await client.query(`DROP SCHEMA "${nspname}" CASCADE`);
    }
    await client.query("DROP SCHEMA IF EXISTS public CASCADE");
    await client.query("CREATE SCHEMA public");

    await migrate(drizzle(client), { migrationsFolder });

    const result = await client.query<{ count: string }>(
      "SELECT count(*) FROM drizzle.__drizzle_migrations",
    );
    return Number(result.rows[0].count);
  } finally {
    await client.end();
  }
}
