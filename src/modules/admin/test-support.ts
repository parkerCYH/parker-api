import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { db } from "../../shared/db.js";
import { loginExchangeCodes } from "./schema.js";

export async function expireLoginExchangeCode(code: string) {
  await db
    .update(loginExchangeCodes)
    .set({ expiresAt: new Date(Date.now() - 1000) })
    .where(eq(loginExchangeCodes.codeHash, createHash("sha256").update(code).digest("hex")));
}
