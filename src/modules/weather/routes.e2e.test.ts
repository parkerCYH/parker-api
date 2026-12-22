import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import app from "../../app.js";
import { env } from "../../shared/env.js";
import { HOURLY_REQUEST_LIMIT } from "./rate-limit.js";
import { deletePlaceById, deletePlacesNamedLike, findPlaceRowsById, openMeteoBody, resetWeatherRuntimeForTest, useUpAllButLastRateLimitSlot } from "./testing.js";

vi.mock("../../shared/env.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../shared/env.js")>();
  return { env: { ...actual.env } };
});

const mutableEnv = env as { -readonly [K in keyof typeof env]: (typeof env)[K] };
const originalOpenMeteoUrl = env.OPEN_METEO_URL;

const ip = () => ({ "x-forwarded-for": `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` });

function nominatimBody(osmId: number, name: string) {
  return [
    {
      osm_type: "node",
      osm_id: osmId,
      display_name: name,
      class: "place",
      type: "city",
      lat: "25.0330",
      lon: "121.5654",
    },
  ];
}

describe("weather routes", () => {
  const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
  const tag = `weather-test-${randomUUID()}`;
  const createdPlaceIds: string[] = [];

  beforeEach(() => {
    resetWeatherRuntimeForTest();
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    mutableEnv.OPEN_METEO_URL = originalOpenMeteoUrl;
    await deletePlacesNamedLike(`${tag}%`);
    for (const id of createdPlaceIds.splice(0)) await deletePlaceById(id);
  });

  it("returns forecast fields to a guest and serves the second call from cache", async () => {
    fetchMock.mockImplementation(async () => Response.json(openMeteoBody));
    const first = await app.request("/api/v1/weather/forecast?latitude=25.03&longitude=121.56", { headers: ip() });
    expect(first.status).toBe(200);
    const body = (await first.json()) as Record<string, unknown> & { current_weather: Record<string, number> };
    expect(body).toMatchObject({ cached: false, timezone: "Asia/Taipei" });
    expect(body.current_weather).toMatchObject({ temperature: 24.5, windspeed: 7, weathercode: 3 });
    expect(Object.keys(body)).toEqual(
      expect.arrayContaining(["daily", "daily_units", "hourly", "hourly_units", "current_weather"]),
    );

    const second = await app.request("/api/v1/weather/forecast?latitude=25.03&longitude=121.56", { headers: ip() });
    expect(((await second.json()) as { cached: boolean }).cached).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  async function requestedForecastUrl(configured: string | undefined) {
    mutableEnv.OPEN_METEO_URL = configured;
    fetchMock.mockImplementation(async () => Response.json(openMeteoBody));
    const res = await app.request("/api/v1/weather/forecast?latitude=25.03&longitude=121.56", { headers: ip() });
    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    return new URL(fetchMock.mock.calls[0]![0]);
  }

  it("requests the real Open-Meteo URL when OPEN_METEO_URL is not set", async () => {
    const url = await requestedForecastUrl(undefined);
    expect(`${url.origin}${url.pathname}`).toBe("https://api.open-meteo.com/v1/forecast");
  });

  it("requests the configured OPEN_METEO_URL with the queried coordinates", async () => {
    const url = await requestedForecastUrl("http://127.0.0.1:3212/v1/forecast");
    expect(`${url.origin}${url.pathname}`).toBe("http://127.0.0.1:3212/v1/forecast");
    expect(url.searchParams.get("latitude")).toBe("25.03");
    expect(url.searchParams.get("longitude")).toBe("121.56");
  });

  it("retries Open-Meteo after a failure", async () => {
    fetchMock
      .mockResolvedValueOnce(new Response("boom", { status: 500 }))
      .mockImplementation(async () => Response.json(openMeteoBody));
    const res = await app.request("/api/v1/weather/forecast?latitude=1.5&longitude=2.5", { headers: ip() });
    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("rejects out-of-range coordinates", async () => {
    const res = await app.request("/api/v1/weather/forecast?latitude=200&longitude=0", { headers: ip() });
    expect(res.status).toBe(400);
  });

  it("stores searched places once and sends a User-Agent to Nominatim", async () => {
    const osmId = 900000000 + Math.floor(Math.random() * 99999999);
    createdPlaceIds.push(`node:${osmId}`);
    const name = `${tag}-Taipei`;
    fetchMock.mockImplementation(async () => Response.json(nominatimBody(osmId, name)));

    const first = await app.request(`/api/v1/weather/places/search?q=${tag}`, { headers: ip() });
    expect(first.status).toBe(200);
    const firstBody = (await first.json()) as { source: string; results: { id: string; name: string }[] };
    expect(firstBody.source).toBe("nominatim");
    expect(firstBody.results.map((place) => place.id)).toEqual([`node:${osmId}`]);
    const init = fetchMock.mock.calls[0]?.[1];
    expect(new Headers(init?.headers).get("user-agent")).toMatch(/\S+/);
    expect(new Headers(init?.headers).get("user-agent")).not.toContain("@");
    expect(await findPlaceRowsById(`node:${osmId}`)).toHaveLength(1);

    const second = await app.request(`/api/v1/weather/places/search?q=${tag}`, { headers: ip() });
    expect(second.status).toBe(200);
    const secondBody = (await second.json()) as { results: { id: string }[] };
    expect(secondBody.results.map((place) => place.id)).toEqual([`node:${osmId}`]);
    expect(await findPlaceRowsById(`node:${osmId}`)).toHaveLength(1);
  });

  it("stores a coordinate-only place once per coordinate pair", async () => {
    const lat = 10 + Math.floor(Math.random() * 1000) / 100;
    const lon = 20 + Math.floor(Math.random() * 1000) / 100;
    const id = `coord:${lat.toFixed(4)},${lon.toFixed(4)}`;
    createdPlaceIds.push(id);
    const post = () =>
      app.request("/api/v1/weather/places", {
        method: "POST",
        headers: { ...ip(), "content-type": "application/json" },
        body: JSON.stringify({ lat, lon }),
      });
    const first = await post();
    const second = await post();
    expect(first.status).toBe(200);
    expect(((await first.json()) as { id: string }).id).toBe(id);
    expect(((await second.json()) as { id: string }).id).toBe(id);
    expect(await findPlaceRowsById(id)).toHaveLength(1);
  });

  it("returns 429 after 500 requests per hour from one IP", async () => {
    const headers = { "x-forwarded-for": "203.0.113.77" };
    await useUpAllButLastRateLimitSlot("203.0.113.77");
    const last = await app.request("/api/v1/weather/places/search?q=x", { headers });
    expect(last.status).toBe(400);
    const limited = await app.request("/api/v1/weather/places/search?q=x", { headers });
    expect(limited.status).toBe(429);
    const other = await app.request("/api/v1/weather/places/search?q=x", { headers: ip() });
    expect(other.status).toBe(400);
  });

  it("keeps the production limit at 500 requests per hour", () => {
    expect(HOURLY_REQUEST_LIMIT).toBe(500);
  });

  it("does not change the rate limit bucket when the first x-forwarded-for segment changes", async () => {
    const proxy = "198.51.100.9";
    await useUpAllButLastRateLimitSlot(proxy);
    const last = await app.request("/api/v1/weather/places/search?q=x", {
      headers: { "x-forwarded-for": `spoof-first, ${proxy}` },
    });
    expect(last.status).toBe(400);
    const limited = await app.request("/api/v1/weather/places/search?q=x", {
      headers: { "x-forwarded-for": `another-spoof, ${proxy}` },
    });
    expect(limited.status).toBe(429);
  });

  it("rejects oversized place fields and search queries", async () => {
    const post = (body: unknown) =>
      app.request("/api/v1/weather/places", {
        method: "POST",
        headers: { ...ip(), "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    expect((await post({ lat: 1, lon: 2, name: "a".repeat(201) })).status).toBe(400);
    expect((await post({ lat: 1, lon: 2, class: "a".repeat(51) })).status).toBe(400);
    expect((await post({ lat: 1, lon: 2, type: "a".repeat(51) })).status).toBe(400);
    expect((await post({ lat: 1, lon: 2, osmType: "a".repeat(51), osmId: "1" })).status).toBe(400);
    expect((await post({ lat: 1, lon: 2, osmType: "node", osmId: "1".repeat(51) })).status).toBe(400);
    const search = await app.request(`/api/v1/weather/places/search?q=${"a".repeat(201)}`, { headers: ip() });
    expect(search.status).toBe(400);
  });

  it("ignores a client-supplied source", async () => {
    const lat = 30 + Math.floor(Math.random() * 1000) / 100;
    const lon = 40 + Math.floor(Math.random() * 1000) / 100;
    createdPlaceIds.push(`coord:${lat.toFixed(4)},${lon.toFixed(4)}`);
    const res = await app.request("/api/v1/weather/places", {
      method: "POST",
      headers: { ...ip(), "content-type": "application/json" },
      body: JSON.stringify({ lat, lon, source: "Nominatim" }),
    });
    expect(((await res.json()) as { source: string }).source).toBe("coordinates");
  });

  it("rounds forecast coordinates so nearby coordinates share one cache entry", async () => {
    fetchMock.mockImplementation(async () => Response.json(openMeteoBody));
    await app.request("/api/v1/weather/forecast?latitude=25.0301&longitude=121.5601", { headers: ip() });
    const second = await app.request("/api/v1/weather/forecast?latitude=25.0349&longitude=121.5649", { headers: ip() });
    expect(((await second.json()) as { cached: boolean }).cached).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const url = new URL(fetchMock.mock.calls[0]?.[0] ?? "");
    expect(url.searchParams.get("latitude")).toBe("25.03");
    expect(url.searchParams.get("longitude")).toBe("121.56");
  });
});
