import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import app from "../../app.js";
import { evaluateHousePlayerGate } from "../../shared/house-player-gate.js";
import { verifySessionToken } from "./index.js";
import { deletePlayerRowsById, findCredentialPassword, findPlayerRowsByName, listSessionIdsOfPlayers } from "./testing.js";

const createdPlayerIds = new Set<string>();

afterAll(async () => {
  const playerIds = [...createdPlayerIds];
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

async function createHousePlayer(): Promise<Created> {
  const res = await postCreate({});
  expect(res.status).toBe(201);
  const created = (await res.json()) as Created;
  createdPlayerIds.add(created.playerId);
  return created;
}

async function sessionPlayerId(token: string) {
  return (await verifySessionToken(token))?.playerId;
}

describe("House Player creation returns a session", () => {
  it("returns id, email, name and a working session token", async () => {
    const player = await createHousePlayer();
    expect(player.email).toMatch(/@test\.parker\.local$/);
    expect(player.name.length).toBeGreaterThan(0);
    expect(await sessionPlayerId(player.sessionToken)).toBe(player.playerId);
  });

  it("does not accept the session token on logout, which only takes OAuth access tokens", async () => {
    const player = await createHousePlayer();
    const res = await app.request("/api/v1/auth/logout", {
      method: "POST",
      headers: { authorization: `Bearer ${player.sessionToken}` },
    });
    expect(res.status).toBe(401);
    expect(await sessionPlayerId(player.sessionToken)).toBe(player.playerId);
  });

  it("has no password login route and no Better Auth password sign-in", async () => {
    const player = await createHousePlayer();
    const login = await app.request("/api/v1/auth/house-player/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: player.email, password: "x" }),
    });
    expect(login.status).toBe(404);
    const better = await app.request("/api/v1/auth/better/sign-in/email", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://localhost:3000" },
      body: JSON.stringify({ email: player.email, password: "anything-at-all-123" }),
    });
    expect(better.status).toBeGreaterThanOrEqual(400);
    expect(await findCredentialPassword(player.playerId)).toBeNull();
    expect(await listSessionIdsOfPlayers([player.playerId])).toHaveLength(1);
  });

  it("logs no session token and marks the source as House Player", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const created = await createHousePlayer();
    const logged = info.mock.calls.map((call) => call.join(" ")).join("\n");
    info.mockRestore();
    expect(logged).toContain("house-player");
    expect(logged).not.toContain(created.sessionToken);
  });

  it("rejects an empty name, creates nothing and returns no session token", async () => {
    const res = await postCreate({ name: "" });
    expect(res.status).toBe(400);
    expect(await res.text()).not.toContain("sessionToken");
    expect(await findPlayerRowsByName("")).toEqual([]);
  });

  it("invalidates the session token once the Player is deleted", async () => {
    const player = await createHousePlayer();
    expect(await sessionPlayerId(player.sessionToken)).toBe(player.playerId);
    await deletePlayerRowsById([player.playerId]);
    expect(await sessionPlayerId(player.sessionToken)).toBeUndefined();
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
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "a@test.parker.local", password: "x" }),
    });
    const createRes = await target.request("/api/v1/auth/house-player", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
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
