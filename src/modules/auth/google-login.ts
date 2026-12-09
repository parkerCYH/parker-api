import { env } from "../../shared/env.js";
import { auth, AUTH_BASE_PATH } from "./better-auth.js";

export const GOOGLE_COMPLETE_PATH = "/api/v1/auth/google/complete";
export const GOOGLE_FAILED_PATH = "/api/v1/auth/google/failed";

const STATE_ERROR_CODES = new Set([
  "state_mismatch",
  "please_restart_the_process",
  "invalid_state",
  "state_not_found",
  "no_state",
]);

export function isStateError(error: string | undefined): boolean {
  return !error || STATE_ERROR_CODES.has(error);
}

export function mapGoogleError(error: string | undefined): "access_denied" | "google_auth_failed" {
  return error === "access_denied" ? "access_denied" : "google_auth_failed";
}

function absolute(path: string, params: Record<string, string>): string {
  const url = new URL(path, env.BETTER_AUTH_URL);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return url.toString();
}

export async function startGoogleLogin(input: { completePath: string; failedPath: string; app: string }): Promise<Response> {
  const response = await auth.api.signInSocial({
    body: {
      provider: "google",
      callbackURL: absolute(input.completePath, { app: input.app }),
      errorCallbackURL: absolute(input.failedPath, { app: input.app }),
    },
    asResponse: true,
  });
  const body = (await response.clone().json().catch(() => undefined)) as { url?: string } | undefined;
  const location = response.headers.get("location") ?? body?.url;
  if (!location) return response;
  const headers = new Headers({ location });
  for (const cookie of response.headers.getSetCookie()) headers.append("set-cookie", cookie);
  return new Response(null, { status: 302, headers });
}

export async function takeSocialSession(
  requestHeaders: Headers,
): Promise<{ playerId: string; email: string; clearCookies: string[] } | undefined> {
  const result = await auth.api.getSession({ headers: requestHeaders });
  if (!result) return undefined;
  const signedOut = await auth.api.signOut({ headers: requestHeaders, asResponse: true });
  return { playerId: result.user.id, email: result.user.email, clearCookies: signedOut.headers.getSetCookie() };
}

export function redirectWithCookies(location: string, cookies: string[] = []): Response {
  const headers = new Headers({ location });
  for (const cookie of cookies) headers.append("set-cookie", cookie);
  return new Response(null, { status: 302, headers });
}

export function betterAuthHandler(request: Request): Promise<Response> {
  return auth.handler(request);
}

export { AUTH_BASE_PATH };
