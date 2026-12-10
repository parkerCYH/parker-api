import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import app from "../../app.js";
import { createCredentialPlayer, grantAccess, signInWithPassword } from "../auth/index.js";
import { deletePlayerRowsById } from "../auth/testing.js";
import { deletePlaceById, deletePlacesNamedLike, findPlaceRowsById, resetWeatherRuntimeForTest, useUpAllButLastRateLimitSlot } from "./testing.js";

const ip = () => ({
  "x-forwarded-for": `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`,
});

interface PlaceBody {
  id: string;
  name: string;
  lat: number;
  lon: number;
  source: string;
}

describe("weather favorites routes", () => {
  const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
  const tag = `weather-fav-${randomUUID()}`;
  const placeIds: string[] = [];
  const playerIds: string[] = [];
  const knownOsmIds = new Set<number>();

  function stubNominatim() {
    fetchMock.mockImplementation(async (url) => {
      const parsed = new URL(url);
      if (parsed.pathname === "/lookup") {
        const requested = parsed.searchParams.get("osm_ids") ?? "";
        const osmId = Number(requested.slice(1));
        if (!knownOsmIds.has(osmId)) return Response.json([]);
        return Response.json([
          {
            osm_type: "node",
            osm_id: osmId,
            display_name: `${tag}-${osmId}`,
            class: "place",
            type: "city",
            lat: "25.0330",
            lon: "121.5654",
          },
        ]);
      }
      return Response.json([]);
    });
  }

  function newOsmId() {
    const osmId = 800000000 + Math.floor(Math.random() * 99999999);
    knownOsmIds.add(osmId);
    placeIds.push(`node:${osmId}`);
    return osmId;
  }

  function newCoordinates() {
    const lat = Math.floor(Math.random() * 8000) / 100;
    const lon = Math.floor(Math.random() * 14000) / 100;
    placeIds.push(`coord:${lat.toFixed(4)},${lon.toFixed(4)}`);
    return { lat, lon, id: `coord:${lat.toFixed(4)},${lon.toFixed(4)}` };
  }

  async function newPlayer(withAccess = true) {
    const email = `weather-fav-${randomUUID()}@example.com`;
    const password = randomUUID();
    const player = await createCredentialPlayer({ email, name: "Weather Fav", password });
    playerIds.push(player.id);
    if (withAccess) await grantAccess(player.id, "weather.access");
    const session = await signInWithPassword(email, password);
    return { playerId: player.id, token: session?.sessionToken ?? "" };
  }

  function call(path: string, method: string, token: string | undefined, body?: unknown) {
    return app.request(`/api/v1/weather${path}`, {
      method,
      headers: {
        ...ip(),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(body ? { "content-type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  }

  const addFavorite = (token: string, body: unknown) => call("/favorites", "POST", token, body);
  const listFavorites = async (token: string) =>
    ((await (await call("/favorites", "GET", token)).json()) as { favorites: PlaceBody[] }).favorites;

  beforeEach(() => {
    resetWeatherRuntimeForTest();
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    stubNominatim();
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await deletePlayerRowsById(playerIds.splice(0));
    await deletePlacesNamedLike(`${tag}%`);
    for (const id of placeIds.splice(0)) await deletePlaceById(id);
    knownOsmIds.clear();
  });

  it("lets a player add, list and delete a favorite OSM place", async () => {
    const { token } = await newPlayer();
    const osmId = newOsmId();
    const add = await addFavorite(token, { osmType: "node", osmId: String(osmId), name: `${tag}-${osmId}`, lat: 0, lon: 0 });
    expect(add.status).toBe(201);
    const place = (await add.json()) as PlaceBody;
    expect(place).toMatchObject({ id: `node:${osmId}`, source: "Nominatim", lat: 25.033, lon: 121.5654 });

    expect((await listFavorites(token)).map((item) => item.id)).toEqual([`node:${osmId}`]);

    const remove = await call(`/favorites/${encodeURIComponent(`node:${osmId}`)}`, "DELETE", token);
    expect(remove.status).toBe(204);
    expect(await listFavorites(token)).toEqual([]);
    expect(await findPlaceRowsById(`node:${osmId}`)).toHaveLength(1);
    expect((await call(`/favorites/${encodeURIComponent(`node:${osmId}`)}`, "DELETE", token)).status).toBe(404);
  });

  it("lets a player favorite a coordinate-only place", async () => {
    const { token } = await newPlayer();
    const coordinates = newCoordinates();
    const add = await addFavorite(token, { lat: coordinates.lat, lon: coordinates.lon });
    expect(add.status).toBe(201);
    expect(((await add.json()) as PlaceBody).source).toBe("coordinates");
    expect((await listFavorites(token)).map((item) => item.id)).toEqual([coordinates.id]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects the 11th favorite and leaves no new place behind", async () => {
    const { token } = await newPlayer();
    for (let i = 0; i < 10; i++) {
      const coordinates = newCoordinates();
      expect((await addFavorite(token, { lat: coordinates.lat, lon: coordinates.lon })).status).toBe(201);
    }
    const extra = newCoordinates();
    const overLimit = await addFavorite(token, { lat: extra.lat, lon: extra.lon });
    expect(overLimit.status).toBe(409);
    expect(await findPlaceRowsById(extra.id)).toHaveLength(0);

    const osmId = newOsmId();
    const overLimitOsm = await addFavorite(token, { osmType: "node", osmId: String(osmId), lat: 1, lon: 2 });
    expect(overLimitOsm.status).toBe(409);
    expect(await findPlaceRowsById(`node:${osmId}`)).toHaveLength(0);
    expect(await listFavorites(token)).toHaveLength(10);
  });

  it("does not add a duplicate when the same place is favorited twice", async () => {
    const { token } = await newPlayer();
    const coordinates = newCoordinates();
    const first = await addFavorite(token, { lat: coordinates.lat, lon: coordinates.lon });
    const second = await addFavorite(token, { lat: coordinates.lat, lon: coordinates.lon });
    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    expect(await listFavorites(token)).toHaveLength(1);
  });

  it("answers 401 to a guest and 403 to a player without weather.access", async () => {
    const coordinates = newCoordinates();
    const body = { lat: coordinates.lat, lon: coordinates.lon };
    expect((await call("/favorites", "GET", undefined)).status).toBe(401);
    expect((await call("/favorites", "POST", undefined, body)).status).toBe(401);
    expect((await call("/favorites/x", "DELETE", undefined)).status).toBe(401);
    expect((await call("/favorites", "GET", "not-a-real-token")).status).toBe(401);

    const { token } = await newPlayer(false);
    expect((await call("/favorites", "GET", token)).status).toBe(403);
    expect((await call("/favorites", "POST", token, body)).status).toBe(403);
    expect((await call("/favorites/x", "DELETE", token)).status).toBe(403);
    expect(await findPlaceRowsById(coordinates.id)).toHaveLength(0);
  });

  it("lets a player see and delete only their own favorites", async () => {
    const alice = await newPlayer();
    const bob = await newPlayer();
    const coordinates = newCoordinates();
    await addFavorite(alice.token, { lat: coordinates.lat, lon: coordinates.lon });

    expect(await listFavorites(bob.token)).toEqual([]);
    expect((await call(`/favorites/${encodeURIComponent(coordinates.id)}`, "DELETE", bob.token)).status).toBe(404);
    expect(await listFavorites(alice.token)).toHaveLength(1);
  });

  it("does not store a fake OSM place from POST /places or from a favorite", async () => {
    const { token } = await newPlayer();
    const fakeId = 700000000 + Math.floor(Math.random() * 99999999);
    placeIds.push(`node:${fakeId}`);
    const fake = { osmType: "node", osmId: String(fakeId), name: `${tag}-fake`, lat: 1, lon: 2 };

    expect((await call("/places", "POST", undefined, fake)).status).toBe(400);
    expect((await addFavorite(token, fake)).status).toBe(400);
    expect(await findPlaceRowsById(`node:${fakeId}`)).toHaveLength(0);

    const search = await call(`/places/search?q=${tag}-fake`, "GET", undefined);
    expect(((await search.json()) as { results: unknown[] }).results).toEqual([]);
  });

  it("rejects a real OSM id sent with a name that does not match Nominatim", async () => {
    const { token } = await newPlayer();
    const osmId = newOsmId();
    const mismatched = { osmType: "node", osmId: String(osmId), name: `${tag}-evil-name`, lat: 1, lon: 2 };

    expect((await call("/places", "POST", undefined, mismatched)).status).toBe(400);
    expect((await addFavorite(token, mismatched)).status).toBe(400);
    expect(await findPlaceRowsById(`node:${osmId}`)).toHaveLength(0);

    const accepted = await call("/places", "POST", undefined, { osmType: "node", osmId: String(osmId), lat: 1, lon: 2 });
    expect(accepted.status).toBe(200);
    expect(await accepted.json()).toMatchObject({ name: `${tag}-${osmId}`, lat: 25.033, lon: 121.5654 });
  });

  it("applies the weather rate limit to favorites", async () => {
    const { token } = await newPlayer();
    const headers = { "x-forwarded-for": "203.0.113.200", authorization: `Bearer ${token}` };
    await useUpAllButLastRateLimitSlot("203.0.113.200");
    expect((await app.request("/api/v1/weather/favorites", { headers })).status).toBe(200);
    expect((await app.request("/api/v1/weather/favorites", { headers })).status).toBe(429);
  });
});
