import { auth } from "./better-auth.js";

export async function signInWithPassword(
  email: string,
  password: string,
): Promise<{ playerId: string; sessionToken: string } | undefined> {
  try {
    const result = await auth.api.signInEmail({ body: { email, password } });
    if (!result.token) return undefined;
    return { playerId: result.user.id, sessionToken: result.token };
  } catch {
    return undefined;
  }
}

export async function revokeSessionToken(token: string): Promise<void> {
  const context = await auth.$context;
  await context.internalAdapter.deleteSession(token);
}
