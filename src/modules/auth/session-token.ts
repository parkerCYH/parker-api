import { auth } from "./better-auth.js";

export async function createSessionToken(playerId: string): Promise<string> {
  const context = await auth.$context;
  const session = await context.internalAdapter.createSession(playerId);
  return session.token;
}
