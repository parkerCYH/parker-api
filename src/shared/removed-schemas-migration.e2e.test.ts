import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const DATABASE = "parker_api_removed_schemas";
const admin = new pg.Client({ connectionString: process.env.DATABASE_URL });
const url = new URL(process.env.DATABASE_URL!);
url.pathname = `/${DATABASE}`;
const client = new pg.Client({ connectionString: url.href });

const tags: string[] = JSON.parse(readFileSync("drizzle/meta/_journal.json", "utf8")).entries.map(
  (entry: { tag: string }) => entry.tag,
);
const removal = tags.indexOf("0025_drop_app_schemas_from_code");

async function migrate(selected: string[]) {
  for (const tag of selected) {
    const statements = readFileSync(`drizzle/${tag}.sql`, "utf8").split("--> statement-breakpoint");
    for (const statement of statements) await client.query(statement);
  }
}

async function appTables() {
  const { rows } = await client.query(
    `SELECT table_schema || '.' || table_name AS name FROM information_schema.tables
     WHERE table_schema IN ('cat_care', 'weather') ORDER BY 1`,
  );
  return rows.map((row: { name: string }) => row.name);
}

describe("removing the app schemas from the code", () => {
  beforeAll(async () => {
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS "${DATABASE}" WITH (FORCE)`);
    await admin.query(`CREATE DATABASE "${DATABASE}"`);
    await client.connect();
  });

  afterAll(async () => {
    await client.end();
    await admin.query(`DROP DATABASE IF EXISTS "${DATABASE}" WITH (FORCE)`);
    await admin.end();
  });

  it("keeps the old cat-care and weather tables and their rows", async () => {
    expect(removal).toBeGreaterThan(-1);
    await migrate(tags.slice(0, removal));
    const catId = randomUUID();
    await client.query(`INSERT INTO cat_care.cats (id, name) VALUES ($1, 'Kept Cat')`, [catId]);
    await client.query("SET session_replication_role = replica");
    await client.query(`INSERT INTO weather.favorites (player_id, place_id) VALUES ($1, 'kept-place')`, [randomUUID()]);
    await client.query("SET session_replication_role = origin");

    const before = await appTables();
    expect(before).toContain("cat_care.cats");
    expect(before).toContain("weather.favorites");

    await migrate(tags.slice(removal));

    expect(await appTables()).toEqual(before);

    expect((await client.query(`SELECT name FROM cat_care.cats WHERE id = $1`, [catId])).rows).toEqual([
      { name: "Kept Cat" },
    ]);
    expect((await client.query(`SELECT place_id FROM weather.favorites`)).rows).toEqual([{ place_id: "kept-place" }]);
  });
});
