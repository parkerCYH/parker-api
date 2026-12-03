import { vi } from "vitest";

export interface GoogleProfile {
  sub: string;
  email: string;
  name: string;
  picture: string;
}

export function stubGoogleFetch(getProfile: () => GoogleProfile) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input.toString();

      if (url.startsWith("https://oauth2.googleapis.com/token")) {
        return new Response(JSON.stringify({ access_token: "fake-google-access-token" }), { status: 200 });
      }

      if (url.startsWith("https://www.googleapis.com/oauth2/v3/userinfo")) {
        return new Response(JSON.stringify(getProfile()), { status: 200 });
      }

      throw new Error(`unexpected fetch to ${url}`);
    }),
  );
}

export function extractState(location: string): string {
  return new URL(location).searchParams.get("state") ?? "";
}
