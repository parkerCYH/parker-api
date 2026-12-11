import { randomUUID } from "node:crypto";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import app from "../../app.js";
import { evaluateHousePlayerGate } from "../../shared/house-player-gate.js";
import { cleanupCatCareRows, findCatIdsOfPlayers } from "../cat-care/testing.js";
import { deletePlayerRowsById, findCredentialPassword, findPlayerRowsByName, listSessionIdsOfPlayers } from "./testing.js";

const CAT_CARE_REFERER = "http://test.cat-care.local/login";

const createdPlayerIds = new Set<string>();

afterAll(async () => {
  const playerIds = [...createdPlayerIds];
  const catIds = await findCatIdsOfPlayers(playerIds);
  await cleanupCatCareRows({ catIds, playerIds });
  await deletePlayerRowsById(playerIds);
});

interface Created {
  playerId: string;
  email: string;
  name: string;
  sessionToken: string;
}

function postCreate(body: unknown) {
  return app.request("/api/v1/auth/house-player", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function createHousePlayer(appName: "catCare" | "weather" = "catCare"): Promise<Created> {
  const res = await postCreate({ app: appName });
  expect(res.status).toBe(201);
  const created = (await res.json()) as Created;
  createdPlayerIds.add(created.playerId);
  return created;
}

function api(path: string, token: string, init: { method?: string; body?: unknown } = {}) {
  return app.request(`/api/v1/cat-care${path}`, {
    method: init.method ?? "GET",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
}

function weatherFavorites(token: string) {
  return app.request("/api/v1/weather/favorites", {
    headers: { authorization: `Bearer ${token}`, "x-forwarded-for": "203.0.113.77" },
  });
}

describe("House Player creation returns a session", () => {
  it("returns id, email, name and a token that works on the catCare API", async () => {
    const player = await createHousePlayer("catCare");
    expect(player.email).toMatch(/@test\.parker\.local$/);
    expect(player.name.length).toBeGreaterThan(0);
    expect((await api("/cats", player.sessionToken)).status).toBe(200);
    expect((await weatherFavorites(player.sessionToken)).status).toBe(403);
  });

  it("returns a token that works on the weather API when weather is specified", async () => {
    const player = await createHousePlayer("weather");
    expect((await weatherFavorites(player.sessionToken)).status).toBe(200);
    expect((await api("/cats", player.sessionToken)).status).toBe(403);
  });

  it("rejects any other app and creates nothing", async () => {
    const name = `rejected-${randomUUID()}`;
    for (const body of [{ app: "admin", name }, { app: "other-app", name }, { name }, { app: "", name }]) {
      const res = await postCreate(body);
      expect(res.status).toBe(400);
    }
    expect(await findPlayerRowsByName(name)).toEqual([]);
  });

  it("has no password login route and no Better Auth password sign-in", async () => {
    const player = await createHousePlayer();
    const login = await app.request("/api/v1/auth/house-player/login", {
      method: "POST",
      headers: { "content-type": "application/json", referer: CAT_CARE_REFERER },
      body: JSON.stringify({ email: player.email, password: "x" }),
    });
    expect(login.status).toBe(404);
    const better = await app.request("/api/v1/auth/better/sign-in/email", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://test.cat-care.local" },
      body: JSON.stringify({ email: player.email, password: "anything-at-all-123" }),
    });
    expect(better.status).toBeGreaterThanOrEqual(400);
    expect(await findCredentialPassword(player.playerId)).toBeNull();
    expect(await listSessionIdsOfPlayers([player.playerId])).toHaveLength(1);
  });

  it("logs no session token and marks the source as House Player", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const res = await postCreate({ app: "catCare" });
    const created = (await res.json()) as Created;
    createdPlayerIds.add(created.playerId);
    const logged = info.mock.calls.map((call) => call.join(" ")).join("\n");
    info.mockRestore();
    expect(logged).toContain("house-player");
    expect(logged).not.toContain(created.sessionToken);
  });

  it("returns no session token in an error response", async () => {
    const res = await postCreate({ app: "other-app" });
    const text = await res.text();
    expect(res.status).toBe(400);
    expect(text).not.toContain("sessionToken");
  });

  it("invalidates the session token once the Player is deleted", async () => {
    const player = await createHousePlayer();
    expect((await api("/cats", player.sessionToken)).status).toBe(200);
    await deletePlayerRowsById([player.playerId]);
    expect((await api("/cats", player.sessionToken)).status).toBe(401);
  });
});

describe("House Player identities for permission tests", () => {
  it("builds member-but-not-chip and not-own-record situations and blocks restricted actions", async () => {
    const owner = await createHousePlayer();
    const member = await createHousePlayer();
    const stranger = await createHousePlayer();
    const ownerToken = owner.sessionToken;
    const memberToken = member.sessionToken;
    const strangerToken = stranger.sessionToken;

    const cat = (await (await api("/cats", ownerToken, { method: "POST", body: { name: "House Cat" } })).json()) as {
      id: string;
    };
    expect(
      (await api(`/cats/${cat.id}/players`, ownerToken, { method: "POST", body: { email: member.email } }))
        .status,
    ).toBe(201);
    expect(
      (await api(`/cats/${cat.id}/chip-player`, ownerToken, { method: "PUT", body: { email: owner.email } }))
        .status,
    ).toBe(200);

    const record = (await (
      await api(`/cats/${cat.id}/bowel-movements`, ownerToken, {
        method: "POST",
        body: { stoolType: "normal", isAbnormal: false },
      })
    ).json()) as { id: string };

    expect((await api(`/cats/${cat.id}`, memberToken)).status).toBe(200);
    expect((await api(`/cats/${cat.id}/bowel-movements/${record.id}`, memberToken, { method: "DELETE" })).status).toBe(
      403,
    );
    expect((await api(`/cats/${cat.id}`, strangerToken)).status).toBe(404);
    expect((await api(`/cats/${cat.id}/players/me`, ownerToken, { method: "DELETE" })).status).toBe(409);
    expect((await api(`/cats/${cat.id}/players/me`, memberToken, { method: "DELETE" })).status).toBe(204);
  });
});

describe("environment gate", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  async function freshApp(env: Record<string, string>) {
    vi.resetModules();
    for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
    return (await import("../../app.js")).default;
  }

  async function statusesOf(target: typeof app) {
    const loginRes = await target.request("/api/v1/auth/house-player/login", {
      method: "POST",
      headers: { "content-type": "application/json", referer: CAT_CARE_REFERER },
      body: JSON.stringify({ email: "a@test.parker.local", password: "x" }),
    });
    const createRes = await target.request("/api/v1/auth/house-player", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ app: "catCare" }),
    });
    if (createRes.status === 201) {
      createdPlayerIds.add(((await createRes.json()) as Created).playerId);
    }
    return [loginRes.status, createRes.status];
  }

  it("has no routes when the switch is off", async () => {
    expect(await statusesOf(await freshApp({ HOUSE_PLAYER_ENABLED: "" }))).toEqual([404, 404]);
  });

  it("has no routes when VERCEL_ENV is production", async () => {
    const target = await freshApp({ HOUSE_PLAYER_ENABLED: "true", VERCEL_ENV: "production" });
    expect(await statusesOf(target)).toEqual([404, 404]);
  });

  it("has no routes when only NODE_ENV is production", async () => {
    const target = await freshApp({ HOUSE_PLAYER_ENABLED: "true", NODE_ENV: "production" });
    expect(await statusesOf(target)).toEqual([404, 404]);
  });

  it("has routes when the switch is on in a non-production environment", async () => {
    const [loginStatus, createStatus] = await statusesOf(await freshApp({ HOUSE_PLAYER_ENABLED: "true" }));
    expect(loginStatus).toBe(404);
    expect(createStatus).toBe(201);
  });

  it("only allows production NODE_ENV on a Vercel preview", () => {
    expect(evaluateHousePlayerGate({ flag: "true", vercelEnv: "preview", nodeEnv: "production" })).toBe(true);
    expect(evaluateHousePlayerGate({ flag: "true", vercelEnv: "production", nodeEnv: "production" })).toBe(false);
    expect(evaluateHousePlayerGate({ flag: "", vercelEnv: "preview", nodeEnv: "production" })).toBe(false);
  });
});
