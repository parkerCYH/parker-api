import { afterEach, describe, expect, it, vi } from "vitest";
import { openMeteoBody } from "./testing.js";

async function requestedUrl(configured: string | undefined) {
  vi.resetModules();
  if (configured !== undefined) vi.stubEnv("OPEN_METEO_URL", configured);
  const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () => Response.json(openMeteoBody));
  vi.stubGlobal("fetch", fetchMock);
  const { fetchWeather } = await import("./open-meteo-client.js");
  await fetchWeather(25.03, 121.56);
  return new URL(fetchMock.mock.calls[0][0]);
}

describe("Open-Meteo URL", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("uses the configured URL when OPEN_METEO_URL is set", async () => {
    const url = await requestedUrl("http://127.0.0.1:3212/v1/forecast");
    expect(`${url.origin}${url.pathname}`).toBe("http://127.0.0.1:3212/v1/forecast");
    expect(url.searchParams.get("latitude")).toBe("25.03");
  });

  it("uses the real Open-Meteo URL when OPEN_METEO_URL is not set", async () => {
    vi.stubEnv("OPEN_METEO_URL", "");
    const url = await requestedUrl(undefined);
    expect(`${url.origin}${url.pathname}`).toBe("https://api.open-meteo.com/v1/forecast");
  });
});
