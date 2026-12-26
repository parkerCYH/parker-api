export function mapGoogleError(error: string | undefined): "access_denied" | "google_auth_failed" {
  return error === "access_denied" ? "access_denied" : "google_auth_failed";
}

export function isUrlBody(body: unknown): body is { url: string } {
  return typeof body === "object" && body !== null && "url" in body && typeof body.url === "string";
}

export function redirectWithCookies(location: string, cookies: string[] = []): Response {
  const headers = new Headers({ location });
  for (const cookie of cookies) headers.append("set-cookie", cookie);
  return new Response(null, { status: 302, headers });
}
