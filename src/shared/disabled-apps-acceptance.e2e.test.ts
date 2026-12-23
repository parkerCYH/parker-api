import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import app from "../app.js";
import { createSessionToken, createVerifiedPlayer, grantAccess } from "../modules/auth/index.js";
import { deletePlayerRowsById } from "../modules/auth/testing.js";
import { cleanupCatCareRows, findCatIdsOfPlayers } from "../modules/cat-care/testing.js";
import { deletePlaceById, findPlaceRowsById } from "../modules/weather/testing.js";

const CAT_CARE_ORIGIN = "http://test.cat-care.local";
const WEATHER_ORIGIN = "http://test.weather.local";

async function loadApp(disabled: string): Promise<typeof app> {
  vi.stubEnv("DISABLED_APPS", disabled);
  vi.resetModules();
  const loaded = (await import("../app.js")).default;
  vi.unstubAllEnvs();
  return loaded;
}

const randomCoords = () => ({
  lat: Math.floor(Math.random() * 8000) / 100,
  lon: Math.floor(Math.random() * 14000) / 100,
});

const placeIdOf = ({ lat, lon }: { lat: number; lon: number }) => `coord:${lat.toFixed(4)},${lon.toFixed(4)}`;

describe("disabled apps acceptance", () => {
  const kept = randomCoords();
  const blocked = randomCoords();
  let off: typeof app;
  let playerId: string;
  let token: string;

  const authed = () => ({
    authorization: `Bearer ${token}`,
    "content-type": "application/json",
    "x-forwarded-for": `10.8.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`,
  });

  const send = (target: typeof app, method: string, path: string, body?: unknown) =>
    target.request(path, {
      method,
      headers: authed(),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  const readJson = async (path: string) => (await send(app, "GET", path)).json();

  beforeAll(async () => {
    const player = await createVerifiedPlayer({ email: `disabled-qa-${randomUUID()}@example.com`, name: "Disabled" });
    playerId = player.id;
    await grantAccess(playerId, "catCare.access");
    await grantAccess(playerId, "weather.access");
    token = await createSessionToken(playerId);
    off = await loadApp("cat-care,weather");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  afterAll(async () => {
    await cleanupCatCareRows({ catIds: await findCatIdsOfPlayers([playerId]), playerIds: [playerId] });
    await deletePlayerRowsById([playerId]);
    await deletePlaceById(placeIdOf(kept));
    await deletePlaceById(placeIdOf(blocked));
  });

  it.each([
    [CAT_CARE_ORIGIN, "/api/v1/cat-care/cats"],
    [WEATHER_ORIGIN, "/api/v1/weather/favorites"],
  ])("lets a browser on %s preflight and read the 503 of %s", async (origin, path) => {
    for (const method of ["GET", "POST", "PATCH", "DELETE"]) {
      const preflight = await off.request(path, {
        method: "OPTIONS",
        headers: {
          origin,
          "access-control-request-method": method,
          "access-control-request-headers": "authorization,content-type",
        },
      });
      expect({ method, status: preflight.status }).toEqual({ method, status: 204 });
      expect(preflight.headers.get("access-control-allow-origin")).toBe(origin);
      expect(preflight.headers.get("access-control-allow-methods")).toContain(method);
      expect(preflight.headers.get("access-control-allow-headers")).toContain("Authorization");
    }

    const res = await off.request(path, { headers: { ...authed(), origin } });
    expect(res.status).toBe(503);
    expect(res.headers.get("access-control-allow-origin")).toBe(origin);
    expect(await res.json()).toMatchObject({ error: "app_disabled" });
  });

  it("leaves weather data untouched by requests that write when the app is on", async () => {
    expect((await send(app, "POST", "/api/v1/weather/favorites", kept)).status).toBe(201);
    const before = await readJson("/api/v1/weather/favorites");

    expect((await send(off, "POST", "/api/v1/weather/favorites", blocked)).status).toBe(503);
    expect((await send(off, "POST", "/api/v1/weather/places", blocked)).status).toBe(503);
    const removePath = `/api/v1/weather/favorites/${encodeURIComponent(placeIdOf(kept))}`;
    expect((await send(off, "DELETE", removePath)).status).toBe(503);

    expect(await findPlaceRowsById(placeIdOf(blocked))).toEqual([]);
    expect(await readJson("/api/v1/weather/favorites")).toEqual(before);

    expect((await send(app, "POST", "/api/v1/weather/places", blocked)).status).toBe(200);
    expect(await findPlaceRowsById(placeIdOf(blocked))).toHaveLength(1);
    expect((await send(app, "DELETE", removePath)).status).toBe(204);
  });

  it("leaves cat-care data untouched and still guards the eve callback", async () => {
    const cat = (await (await send(app, "POST", "/api/v1/cat-care/cats", { name: "Kept Cat" })).json()) as {
      id: string;
    };
    const before = await readJson("/api/v1/cat-care/cats");

    expect((await send(off, "POST", "/api/v1/cat-care/cats", { name: "Blocked Cat" })).status).toBe(503);
    expect((await send(off, "PATCH", `/api/v1/cat-care/cats/${cat.id}`, { name: "Renamed" })).status).toBe(503);
    expect((await send(off, "DELETE", `/api/v1/cat-care/cats/${cat.id}`)).status).toBe(503);
    expect(await readJson("/api/v1/cat-care/cats")).toEqual(before);

    const callback = await off.request(`/api/v1/cat-care/eve-callback/bloodwork-recognition/${randomUUID()}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-eve-to-parker-key": "wrong" },
      body: JSON.stringify({ status: "failed" }),
    });
    expect(callback.status).toBe(401);
  });

  it("lets a processing bloodwork job end as failed through the eve callback while off", async () => {
    const cat = (await (await send(app, "POST", "/api/v1/cat-care/cats", { name: "Failing Cat" })).json()) as {
      id: string;
    };
    const base = `/api/v1/cat-care/cats/${cat.id}`;
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 202 })));
    const form = new FormData();
    form.set("photo", new Blob([new Uint8Array([1])], { type: "image/jpeg" }), "report.jpg");
    const { jobId } = (await (
      await app.request(`${base}/bloodwork-records/recognize`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
        body: form,
      })
    ).json()) as { jobId: string };
    expect(await readJson(`${base}/bloodwork-jobs/${jobId}`)).toMatchObject({ status: "processing" });

    const callback = await off.request(`/api/v1/cat-care/eve-callback/bloodwork-recognition/${jobId}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-eve-to-parker-key": process.env.EVE_TO_PARKER_KEY as string },
      body: JSON.stringify({ status: "failed" }),
    });
    expect(callback.status).toBe(200);
    expect(await readJson(`${base}/bloodwork-jobs/${jobId}`)).toMatchObject({ status: "failed" });
  });
});
