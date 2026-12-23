import { resolve } from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client } from "pg";

const environment = process.env.VERCEL_ENV;
const url = process.env.DATABASE_URL;

if (environment !== "production") {
  console.log(`跳過 migration:VERCEL_ENV 是 ${environment || "未設定"},不是 production`);
} else if (!url) {
  console.error("migration 失敗:沒有設定 DATABASE_URL");
  process.exitCode = 1;
} else {
  try {
    const client = new Client({ connectionString: url });
    await client.connect();
    try {
      await migrate(drizzle(client), { migrationsFolder: resolve(import.meta.dirname, "../drizzle") });
    } finally {
      await client.end();
    }
    console.log("migration 完成");
  } catch (error) {
    const { code, cause } = error as { code?: unknown; cause?: { code?: unknown } };
    console.error(`migration 失敗。錯誤代碼 ${String(cause?.code ?? code ?? "不明")}`);
    process.exitCode = 1;
  }
}
