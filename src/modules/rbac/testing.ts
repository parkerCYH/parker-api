import { readFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import { db } from "../../shared/db.js";

export async function runMigrationFile(fileName: string) {
  await db.execute(sql.raw(readFileSync(`drizzle/${fileName}`, "utf8")));
}
