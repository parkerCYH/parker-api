import { env } from "../../shared/env.js";
import { auth } from "./better-auth.js";
import { ADMIN_COMPLETE_PATH, GOOGLE_COMPLETE_PATH, isUrlBody, mapGoogleError, redirectWithCookies } from "./google-login.js";
import { findOAuthClient } from "./oauth-clients.js";

export const OAUTH_FAILED_PATH = "/api/v1/auth/oauth/failed";

export async function startOAuthGoogleLogin(request: Request): Promise<Response> {
  const query = new URL(request.url).searchParams;
  const failedUrl = new URL(OAUTH_FAILED_PATH, env.BETTER_AUTH_URL);
  for (const key of ["client_id", "redirect_uri", "state"]) {
    const value = query.get(key);
    if (value) failedUrl.searchParams.set(key, value);
  }
  const body = {
    provider: "google" as const,
    errorCallbackURL: failedUrl.toString(),
    oauth_query: query.toString(),
  };
  const response = await auth.api.signInSocial({ body, headers: request.headers, asResponse: true });
  const payload = await response.clone().json().catch(() => ({}));
  const location = response.headers.get("location") ?? (isUrlBody(payload) ? payload.url : undefined);
  if (!location) return response;
  const google = new URL(location);
  google.searchParams.set("prompt", "select_account");
  return redirectWithCookies(google.toString(), response.headers.getSetCookie());
}

export async function failedOAuthRedirect(query: Record<string, string>): Promise<string | undefined> {
  const client = await findOAuthClient(query.client_id ?? "");
  if (!client || !query.redirect_uri || !client.redirectUris.includes(query.redirect_uri)) return undefined;
  const url = new URL(query.redirect_uri);
  url.searchParams.set("error", mapGoogleError(query.error));
  if (query.state) url.searchParams.set("state", query.state);
  return url.toString();
}

function isGoogleCompleteUrl(location: string): boolean {
  const target = new URL(location, env.BETTER_AUTH_URL);
  return [GOOGLE_COMPLETE_PATH, ADMIN_COMPLETE_PATH].some((path) => {
    const complete = new URL(path, env.BETTER_AUTH_URL);
    return target.origin === complete.origin && target.pathname === complete.pathname;
  });
}

export async function withoutBrowserSession(response: Response): Promise<Response> {
  const location = response.headers.get("location");
  if (!location || isGoogleCompleteUrl(location)) return response;
  const { sessionToken, sessionData } = (await auth.$context).authCookies;
  const sessionCookieNames = [sessionToken.name, sessionData.name];
  const cookies = response.headers
    .getSetCookie()
    .filter((cookie) => !sessionCookieNames.some((name) => cookie.startsWith(`${name}=`)));
  return redirectWithCookies(location, cookies);
}
