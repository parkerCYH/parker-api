import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const migrationsDir = resolve(process.cwd(), "drizzle");
const baseUrl = process.env.VITEST_DB_URL ?? "postgres://parker:parker@localhost:5433/parker_api";
const databaseName = `parker_api_migration_${randomUUID().replaceAll("-", "").slice(0, 12)}`;

function connectionStringFor(name: string) {
  const url = new URL(baseUrl);
  url.pathname = `/${name}`;
  return url.toString();
}

function readStatements(tag: string) {
  return readFileSync(resolve(migrationsDir, `${tag}.sql`), "utf8")
    .split("--> statement-breakpoint")
    .map((statement) => statement.trim())
    .filter(Boolean);
}

function migrationTags() {
  const journal = JSON.parse(readFileSync(resolve(migrationsDir, "meta/_journal.json"), "utf8")) as {
    entries: Array<{ tag: string }>;
  };
  return journal.entries.map((entry) => entry.tag);
}

const ids = {
  roleId: randomUUID(),
  both: { player: randomUUID(), user: randomUUID() },
  userOnly: randomUUID(),
  playerOnly: randomUUID(),
  approverUser: randomUUID(),
  whitelistId: randomUUID(),
};

let client: pg.Client;
let adminClient: pg.Client;

async function runAll(statements: string[]) {
  for (const statement of statements) await client.query(statement);
}

describe("0017 Better Auth migration", () => {
  beforeAll(async () => {
    adminClient = new pg.Client({ connectionString: baseUrl });
    await adminClient.connect();
    await adminClient.query(`CREATE DATABASE "${databaseName}"`);
    client = new pg.Client({ connectionString: connectionStringFor(databaseName) });
    await client.connect();

    const tags = migrationTags();
    const last = "0017_better_auth_accounts";
    const lastIndex = tags.indexOf(last);
    expect(lastIndex).toBeGreaterThan(-1);
    for (const tag of tags.slice(0, lastIndex)) await runAll(readStatements(tag));

    await client.query(`INSERT INTO rbac.roles (id, name) VALUES ($1, 'Migration Role')`, [ids.roleId]);
    await client.query(
      `INSERT INTO app_auth.players (id, google_sub, email, name, password_hash) VALUES
        ($1, 'sub-both-player', 'both@example.com', 'Both Player', 'hash-both'),
        ($2, 'sub-player-only', 'player-only@example.com', 'Player Only', NULL)`,
      [ids.both.player, ids.playerOnly],
    );
    await client.query(
      `INSERT INTO admin.users (id, google_sub, email, name, password_hash, role_id, approved_by, approved_at) VALUES
        ($1, 'sub-approver', 'approver@example.com', 'Approver', NULL, $4, NULL, now()),
        ($2, 'sub-both-user', 'both@example.com', 'Both User', 'hash-both-user', $4, $1, now()),
        ($3, 'sub-user-only', 'user-only@example.com', 'User Only', NULL, $4, $2, now())`,
      [ids.approverUser, ids.both.user, ids.userOnly, ids.roleId],
    );
    await client.query(
      `INSERT INTO admin.invite_whitelist (id, email, role_id, created_by) VALUES ($1, 'invited@example.com', $2, $3)`,
      [ids.whitelistId, ids.roleId, ids.both.user],
    );
    await client.query(
      `INSERT INTO app_auth.player_grants (id, player_id, rule) VALUES (gen_random_uuid(), $1, 'catCare.access')`,
      [ids.both.player],
    );

    await client.query(
      `INSERT INTO admin.login_exchange_codes (id, code_hash, user_id, expires_at) VALUES (gen_random_uuid(), 'code-both-user', $1, now() + interval '1 hour')`,
      [ids.both.user],
    );
    await client.query(
      `INSERT INTO admin.refresh_tokens (id, user_id, token_hash, expires_at) VALUES (gen_random_uuid(), $1, 'admin-refresh-both-user', now() + interval '1 day')`,
      [ids.both.user],
    );
    await client.query(
      `INSERT INTO app_auth.refresh_tokens (id, player_id, token_hash, expires_at) VALUES (gen_random_uuid(), $1, 'player-refresh-both', now() + interval '1 day')`,
      [ids.both.player],
    );

    await runAll(readStatements(last));
  });

  afterAll(async () => {
    await client?.end();
    await adminClient?.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await adminClient?.end();
  });

  it("merges a User with the same email into the Player id and moves approved_by and whitelist creator", async () => {
    const users = await client.query<{ id: string; approved_by: string | null }>(
      `SELECT id, approved_by FROM admin.users ORDER BY id`,
    );
    const byId = new Map(users.rows.map((row) => [row.id, row]));
    expect(byId.has(ids.both.user)).toBe(false);
    expect(byId.has(ids.both.player)).toBe(true);
    expect(byId.get(ids.both.player)!.approved_by).toBe(ids.approverUser);
    expect(byId.get(ids.userOnly)!.approved_by).toBe(ids.both.player);

    const whitelist = await client.query<{ created_by: string }>(
      `SELECT created_by FROM admin.invite_whitelist WHERE id = $1`,
      [ids.whitelistId],
    );
    expect(whitelist.rows[0]!.created_by).toBe(ids.both.player);

    const players = await client.query<{ id: string }>(
      `SELECT id FROM app_auth.players WHERE email = 'both@example.com'`,
    );
    expect(players.rows.map((row) => row.id)).toEqual([ids.both.player]);
  });

  it("keeps the User's own id when there is no Player with that email", async () => {
    const player = await client.query<{ email: string; name: string }>(
      `SELECT email, name FROM app_auth.players WHERE id = $1`,
      [ids.userOnly],
    );
    expect(player.rows[0]).toEqual({ email: "user-only@example.com", name: "User Only" });
  });

  it("keeps a Player with no User and its cat-care grants", async () => {
    const player = await client.query(`SELECT id FROM app_auth.players WHERE id = $1`, [ids.playerOnly]);
    expect(player.rowCount).toBe(1);
    const users = await client.query(`SELECT id FROM admin.users WHERE id = $1`, [ids.playerOnly]);
    expect(users.rowCount).toBe(0);
    const grants = await client.query(`SELECT rule FROM app_auth.player_grants WHERE player_id = $1`, [
      ids.both.player,
    ]);
    expect(grants.rows).toEqual([{ rule: "catCare.access" }]);
  });

  it("creates google and credential accounts without duplicates", async () => {
    const accounts = await client.query<{ user_id: string; provider_id: string; account_id: string; password: string | null }>(
      `SELECT user_id, provider_id, account_id, password FROM app_auth.accounts ORDER BY provider_id, account_id`,
    );
    const google = accounts.rows.filter((row) => row.provider_id === "google");
    expect(google.map((row) => row.account_id).sort()).toEqual(
      ["sub-approver", "sub-both-player", "sub-both-user", "sub-player-only", "sub-user-only"].sort(),
    );
    const bothGoogle = google.filter((row) => row.user_id === ids.both.player).map((row) => row.account_id);
    expect(bothGoogle.sort()).toEqual(["sub-both-player", "sub-both-user"]);

    const credentials = accounts.rows.filter((row) => row.provider_id === "credential");
    expect(credentials.map((row) => row.user_id)).toEqual([ids.both.player]);
    expect(credentials[0]!.password).toBe("hash-both");
  });

  it("drops refresh token tables and old login codes", async () => {
    const tables = await client.query<{ table_schema: string; table_name: string }>(
      `SELECT table_schema, table_name FROM information_schema.tables
       WHERE table_name IN ('refresh_tokens', 'login_exchange_codes')`,
    );
    expect(tables.rows).toEqual([{ table_schema: "app_auth", table_name: "login_exchange_codes" }]);
    const codes = await client.query(`SELECT 1 FROM app_auth.login_exchange_codes`);
    expect(codes.rowCount).toBe(0);
  });
});
