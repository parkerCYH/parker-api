import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import app from "../app.js";
import { createSessionToken, createVerifiedPlayer, grantAccess } from "../modules/auth/index.js";
import { deletePlayerRowsById } from "../modules/auth/testing.js";
import { cleanupCatCareRows, findCatIdsOfPlayers } from "../modules/cat-care/testing.js";
import { deletePlaceById, findPlaceRowsById } from "../modules/weather/testing.js";

const DISABLED_BODY = { error: "app_disabled", message: "This app is temporarily unavailable" };
const ORIGIN = "http://test.admin-dashboard.local";
const METHODS = ["get", "post", "put", "patch", "delete"] as const;

async function loadApp(disabled: string): Promise<typeof app> {
  vi.stubEnv("DISABLED_APPS", disabled);
  vi.resetModules();
  const loaded = (await import("../app.js")).default;
  vi.unstubAllEnvs();
  return loaded;
}

async function listOperations(prefix: string) {
  const doc = (await (await app.request("/openapi.json")).json()) as { paths: Record<string, object> };
  return Object.entries(doc.paths)
    .filter(([path]) => path.startsWith(prefix))
    .flatMap(([path, item]) =>
      METHODS.filter((method) => method in item).map((method) => ({
        method: method.toUpperCase(),
        path: path.replace(/\{[^}]+\}/g, randomUUID()),
      })),
    );
}

const isEveCallback = (path: string) => path.startsWith("/api/v1/cat-care/eve-callback/");

describe("disabled apps", () => {
  const lat = Math.floor(Math.random() * 8000) / 100;
  const lon = Math.floor(Math.random() * 14000) / 100;
  const placeId = `coord:${lat.toFixed(4)},${lon.toFixed(4)}`;
  let weatherOff: typeof app;
  let catCareOff: typeof app;
  let bothOff: typeof app;
  let playerId: string;
  let token: string;
  let adminUserId: string;
  let adminToken: string;

  const authed = (bearer = token) => ({
    authorization: `Bearer ${bearer}`,
    "content-type": "application/json",
    "x-forwarded-for": `10.9.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`,
  });

  beforeAll(async () => {
    const player = await createVerifiedPlayer({ email: `disabled-${randomUUID()}@example.com`, name: "Disabled" });
    playerId = player.id;
    await grantAccess(playerId, "catCare.access");
    await grantAccess(playerId, "weather.access");
    token = await createSessionToken(playerId);
    const created = (await (
      await app.request("/api/v1/admin/house-player", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ status: "approved" }),
      })
    ).json()) as { userId: string; sessionToken: string };
    adminUserId = created.userId;
    adminToken = created.sessionToken;
    weatherOff = await loadApp("weather");
    catCareOff = await loadApp("cat-care");
    bothOff = await loadApp("cat-care,weather");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  afterAll(async () => {
    await app.request("/api/v1/admin/house-player/delete", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ userIds: [adminUserId] }),
    });
    await cleanupCatCareRows({ catIds: await findCatIdsOfPlayers([playerId]), playerIds: [playerId] });
    await deletePlayerRowsById([playerId]);
    await deletePlaceById(placeId);
  });

  async function expectDisabled(target: typeof app, method: string, path: string, body?: unknown) {
    const res = await target.request(path, {
      method,
      headers: { ...authed(), origin: ORIGIN },
      ...(method === "GET" ? {} : { body: JSON.stringify(body ?? {}) }),
    });
    expect({ method, path, status: res.status }).toEqual({ method, path, status: 503 });
    expect(await res.json()).toEqual(DISABLED_BODY);
    expect(res.headers.get("access-control-allow-origin")).toBe(ORIGIN);
  }

  async function expectLoginAndAdminUp(target: typeof app) {
    expect((await target.request("/api/v1/auth/me", { headers: authed() })).status).toBe(200);
    const start = await target.request("/api/v1/auth/google", {
      headers: { referer: "http://test.cat-care.local/login" },
    });
    expect(start.status).toBe(302);
    expect((await target.request("/api/v1/admin/me", { headers: authed(adminToken) })).status).toBe(200);
  }

  it("answers 503 on every weather route and writes nothing while weather is off", async () => {
    const operations = await listOperations("/api/v1/weather/");
    expect(operations.length).toBeGreaterThanOrEqual(7);
    for (const { method, path } of operations) await expectDisabled(weatherOff, method, path);
    await expectDisabled(weatherOff, "POST", "/api/v1/weather/places", { lat, lon });
    await expectDisabled(weatherOff, "POST", "/api/v1/weather/favorites", { lat, lon });

    expect(await findPlaceRowsById(placeId)).toEqual([]);
    const favorites = await app.request("/api/v1/weather/favorites", { headers: authed() });
    expect(await favorites.json()).toEqual({ favorites: [] });
  });

  it("keeps cat-care, login and admin working while weather is off", async () => {
    expect((await weatherOff.request("/api/v1/cat-care/cats", { headers: authed() })).status).toBe(200);
    await expectLoginAndAdminUp(weatherOff);
  });

  it("answers 503 on every cat-care route except the eve callback while cat-care is off", async () => {
    const operations = (await listOperations("/api/v1/cat-care/")).filter(({ path }) => !isEveCallback(path));
    expect(operations.length).toBeGreaterThanOrEqual(30);
    for (const { method, path } of operations) await expectDisabled(catCareOff, method, path);
    await expectDisabled(catCareOff, "GET", `/api/v1/cat-care/eve-callback/bloodwork-recognition/${randomUUID()}`);
  });

  it("keeps weather, login and admin working while cat-care is off", async () => {
    expect((await catCareOff.request("/api/v1/weather/favorites", { headers: authed() })).status).toBe(200);
    await expectLoginAndAdminUp(catCareOff);
  });

  it("answers 503 for both apps when both are listed", async () => {
    await expectDisabled(bothOff, "GET", "/api/v1/cat-care/cats");
    await expectDisabled(bothOff, "GET", "/api/v1/weather/favorites");
    await expectLoginAndAdminUp(bothOff);
  });

  it("lets a processing bloodwork job finish through the eve callback while cat-care is off", async () => {
    const cat = (await (
      await app.request("/api/v1/cat-care/cats", {
        method: "POST",
        headers: authed(),
        body: JSON.stringify({ name: "Moving Cat" }),
      })
    ).json()) as { id: string };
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

    const callback = await catCareOff.request(`/api/v1/cat-care/eve-callback/bloodwork-recognition/${jobId}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-eve-to-parker-key": process.env.EVE_TO_PARKER_KEY as string },
      body: JSON.stringify({ status: "success", data: { glu: 90 } }),
    });
    expect(callback.status).toBe(200);

    const job = await app.request(`${base}/bloodwork-jobs/${jobId}`, { headers: authed() });
    expect(await job.json()).toMatchObject({ status: "success", bloodworkRecordId: expect.any(String) });
    const records = await app.request(`${base}/bloodwork-records`, { headers: authed() });
    expect(await records.json()).toEqual([expect.objectContaining({ status: "draft", catId: cat.id })]);
  });
});
