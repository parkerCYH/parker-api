import { createHash, randomBytes } from "node:crypto";
import { auth } from "./better-auth.js";
import * as repo from "./repository.js";

export const LOGIN_EXCHANGE_CODE_TTL_MS = 60 * 1000;

function hashCode(code: string): string {
  return createHash("sha256").update(code).digest("hex");
}

export async function createLoginExchangeCode(playerId: string, now: Date = new Date()): Promise<string> {
  const code = randomBytes(32).toString("hex");
  await repo.insertLoginExchangeCode({
    codeHash: hashCode(code),
    playerId,
    expiresAt: new Date(now.getTime() + LOGIN_EXCHANGE_CODE_TTL_MS),
  });
  return code;
}

export async function createSessionToken(playerId: string): Promise<string> {
  const context = await auth.$context;
  const session = await context.internalAdapter.createSession(playerId);
  return session.token;
}

export async function exchangeLoginCode(
  rawCode: string,
  now: Date = new Date(),
): Promise<{ playerId: string; sessionToken: string } | undefined> {
  const consumed = await repo.consumeLoginExchangeCode(hashCode(rawCode), now);
  if (!consumed) return undefined;
  const sessionToken = await createSessionToken(consumed.userId);
  return { playerId: consumed.userId, sessionToken };
}
