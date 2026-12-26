import { vi } from "vitest";

export interface GoogleProfile {
  sub: string;
  email: string;
  name: string;
  picture: string;
}

function encodeJwtPart(value: object): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

export function stubGoogleFetch(getProfile: () => GoogleProfile) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;

      if (url.startsWith("https://oauth2.googleapis.com/token")) {
        const profile = getProfile();
        const idToken = [
          encodeJwtPart({ alg: "none", typ: "JWT" }),
          encodeJwtPart({
            iss: "https://accounts.google.com",
            aud: "test-google-client-id",
            sub: profile.sub,
            email: profile.email,
            email_verified: true,
            name: profile.name,
            picture: profile.picture,
          }),
          "sig",
        ].join(".");
        return new Response(JSON.stringify({ access_token: "fake-google-access-token", id_token: idToken }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }

      throw new Error(`unexpected fetch to ${url}`);
    }),
  );
}

export function extractState(location: string): string {
  return new URL(location).searchParams.get("state") ?? "";
}

export function cookieHeaderFrom(...responses: Response[]): string {
  const jar = new Map<string, string>();
  for (const response of responses) {
    for (const cookie of response.headers.getSetCookie()) {
      const [pair] = cookie.split(";");
      const index = pair.indexOf("=");
      const name = pair.slice(0, index);
      const value = pair.slice(index + 1);
      if (value === "" || /max-age=0/i.test(cookie)) jar.delete(name);
      else jar.set(name, value);
    }
  }
  return [...jar.entries()].map(([name, value]) => `${name}=${value}`).join("; ");
}

export function relativeLocation(response: Response): string {
  const url = new URL(response.headers.get("location") ?? "");
  return `${url.pathname}${url.search}`;
}
