import { execFile } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const DATABASE = "parker_api_migrate_deploy";
const admin = new Client({ connectionString: process.env.DATABASE_URL });
const target = new URL(process.env.DATABASE_URL!);
target.pathname = `/${DATABASE}`;
const total = JSON.parse(readFileSync("drizzle/meta/_journal.json", "utf8")).entries.length;

async function query(sql: string) {
  const client = new Client({ connectionString: target.href });
  await client.connect();
  try {
    return (await client.query(sql)).rows;
  } finally {
    await client.end();
  }
}

async function run(command: string, args: string[], env: Record<string, string | undefined>) {
  try {
    const { stdout, stderr } = await promisify(execFile)(command, args, { env: { ...process.env, ...env } });
    return { code: 0, output: `${stdout}${stderr}` };
  } catch (error) {
    const { code, stdout, stderr } = error as { code: number; stdout: string; stderr: string };
    return { code, output: `${stdout}${stderr}` };
  }
}

const migrateDeploy = (env: Record<string, string | undefined>) =>
  run("node_modules/.bin/tsx", ["scripts/migrate-deploy.ts"], { DATABASE_URL: target.href, ...env });

const applied = async () => Number((await query("select count(*) from drizzle.__drizzle_migrations"))[0].count);

const userSchemas = () =>
  query("select nspname from pg_namespace where nspname !~ '^pg_' and nspname <> 'information_schema' order by 1");

const userTables = () =>
  query("select schemaname, tablename from pg_tables where schemaname !~ '^pg_' and schemaname <> 'information_schema'");

beforeAll(async () => {
  await admin.connect();
});

beforeEach(async () => {
  await admin.query(`drop database if exists ${DATABASE}`);
  await admin.query(`create database ${DATABASE}`);
});

afterAll(async () => {
  await admin.query(`drop database if exists ${DATABASE}`);
  await admin.end();
});

describe("migrate-deploy", () => {
  it("production 的空資料庫套用全部 migration,再跑一次不重複套用", async () => {
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await migrateDeploy({ VERCEL_ENV: "production" });
      expect(result.code).toBe(0);
      expect(result.output).toContain("migration 完成");
      expect(await applied()).toBe(total);
    }
  });

  it.each(["", undefined, "preview"])("VERCEL_ENV 是 %j 時跳過,資料庫沒有改動", async (environment) => {
    const before = await userSchemas();
    const result = await migrateDeploy({ VERCEL_ENV: environment });
    expect(result.code).toBe(0);
    expect(result.output).toContain("跳過 migration");
    expect(await userSchemas()).toEqual(before);
    expect(await userTables()).toEqual([]);
  });

  it("production 沒有 DATABASE_URL 時失敗", async () => {
    const result = await migrateDeploy({ VERCEL_ENV: "production", DATABASE_URL: undefined });
    expect(result.code).not.toBe(0);
    expect(result.output).toContain("沒有設定 DATABASE_URL");
  });

  it("中途失敗時印錯誤代碼,不印連線字串和密碼", async () => {
    await query("create schema \"app_auth\"");
    const result = await migrateDeploy({ VERCEL_ENV: "production" });
    expect(result.code).not.toBe(0);
    expect(result.output).toContain("錯誤代碼 42P06");
    expect(result.output).not.toContain("postgres://");
    expect(result.output).not.toContain(target.password);
  });

  it("build 失敗時不會跑 migration", async () => {
    const directory = mkdtempSync(join(tmpdir(), "build-"));
    const log = join(directory, "calls");
    const stub = join(directory, "pnpm");
    writeFileSync(stub, `#!/bin/sh\necho "$*" >> "${log}"\ncase "$*" in *build) exit 1;; esac\n`);
    chmodSync(stub, 0o755);
    try {
      const { buildCommand } = JSON.parse(readFileSync("vercel.json", "utf8"));
      const result = await run("/bin/sh", ["-c", buildCommand], { PATH: `${directory}:${process.env.PATH}` });
      expect(result.code).not.toBe(0);
      expect(readFileSync(log, "utf8").trim().split("\n")).toEqual(["build"]);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
