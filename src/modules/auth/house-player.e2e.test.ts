import { randomUUID } from "node:crypto";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import app from "../../app.js";
import { evaluateHousePlayerGate } from "../../shared/house-player-gate.js";
import { seedFixedHousePlayer } from "../../shared/seed-fixed-house-player.js";
import { cleanupHouseUserRows, findUserRowsByEmail } from "../admin/testing.js";
import { cleanupCatCareRows, findCatIdsOfPlayers } from "../cat-care/testing.js";
import { deleteRole, findRoleByName } from "../rbac/index.js";
import { createPlayer } from "./repository.js";
import { deletePlayerRowsById, findCredentialPassword, listSessionIdsOfPlayers, findPlayerRowById, findPlayerRowsByEmail } from "./testing.js";

const CAT_CARE_REFERER = "http://test.cat-care.local/login";
const OTHER_APP_REFERER = "http://test.other-app.local/login";

const createdPlayerIds = new Set<string>();
const createdPlayerEmails = new Set<string>();
const createdUserEmails = new Set<string>();
const createdRoleNames = new Set<string>();

afterAll(async () => {
  for (const email of createdPlayerEmails) {
    for (const row of await findPlayerRowsByEmail(email)) createdPlayerIds.add(row.id);
  }
  const playerIds = [...createdPlayerIds];
  const catIds = await findCatIdsOfPlayers(playerIds);
  await cleanupCatCareRows({ catIds, playerIds });
  await deletePlayerRowsById(playerIds);
  const emails = [...createdUserEmails];
  const userIds: string[] = [];
  for (const email of emails) {
    for (const row of await findUserRowsByEmail(email)) userIds.push(row.id);
  }
  await cleanupHouseUserRows({ emails, userIds });
  for (const name of createdRoleNames) {
    const role = await findRoleByName(name);
    if (role) await deleteRole(role.id);
  }
});

interface Created {
  playerId: string;
  email: string;
  name: string;
  password: string;
}

async function createHousePlayer(): Promise<Created> {
  const res = await app.request("/api/v1/auth/house-player", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({}),
  });
  expect(res.status).toBe(201);
  const created = (await res.json()) as Created;
  createdPlayerIds.add(created.playerId);
  return created;
}

function login(email: string, password: string, referer = CAT_CARE_REFERER) {
  return app.request("/api/v1/auth/house-player/login", {
    method: "POST",
    headers: { "content-type": "application/json", referer },
    body: JSON.stringify({ email, password }),
  });
}

async function loginToken(player: Created) {
  const res = await login(player.email, player.password);
  expect(res.status).toBe(200);
  return (await res.json()) as { playerId: string; sessionToken: string };
}

function api(path: string, token: string, init: { method?: string; body?: unknown } = {}) {
  return app.request(`/api/v1/cat-care${path}`, {
    method: init.method ?? "GET",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
}

describe("House Player login", () => {
  it("logs in and the token works on cat-care API", async () => {
    const player = await createHousePlayer();
    const session = await loginToken(player);
    expect(session.playerId).toBe(player.playerId);

    const catsRes = await api("/cats", session.sessionToken);
    expect(catsRes.status).toBe(200);
  });

  it("returns the same error for wrong password and unknown email", async () => {
    const player = await createHousePlayer();
    const wrongPassword = await login(player.email, "wrong-password");
    const unknownEmail = await login(`nobody-${randomUUID()}@test.parker.local`, player.password);
    expect(wrongPassword.status).toBe(401);
    expect(unknownEmail.status).toBe(401);
    expect(await wrongPassword.json()).toEqual(await unknownEmail.json());
  });

  it("rejects a Player without a password", async () => {
    const googleOnlyEmail = `google-only-${randomUUID()}@example.com`;
    createdPlayerEmails.add(googleOnlyEmail);
    const googleOnly = await createPlayer({
      email: googleOnlyEmail,
      name: "Google Only",
    });
    const res = await login(googleOnly.email, "");
    expect(res.status).toBe(400);
    const res2 = await login(googleOnly.email, "any-password");
    expect(res2.status).toBe(401);
    expect(await res2.json()).toEqual({ error: "invalid_credentials" });
  });

  it("returns 403 when the Player lacks access to the app, like Google login", async () => {
    const player = await createHousePlayer();
    const res = await login(player.email, player.password, OTHER_APP_REFERER);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "forbidden_app", playerId: player.playerId });
  });

  it("leaves no session behind when the login rule blocks the Player", async () => {
    const player = await createHousePlayer();
    const res = await login(player.email, player.password, OTHER_APP_REFERER);
    expect(res.status).toBe(403);
    expect(await listSessionIdsOfPlayers([player.playerId])).toEqual([]);
  });

  it("invalidates the session token once the Player is deleted", async () => {
    const player = await createHousePlayer();
    const session = await loginToken(player);
    expect((await api("/cats", session.sessionToken)).status).toBe(200);
    await deletePlayerRowsById([player.playerId]);
    expect((await api("/cats", session.sessionToken)).status).toBe(401);
  });

  it("rejects an unknown Referer", async () => {
    const player = await createHousePlayer();
    const res = await login(player.email, player.password, "http://unknown.example.com/login");
    expect(res.status).toBe(400);
  });
});

describe("House Player identities for permission tests", () => {
  it("builds member-but-not-chip and not-own-record situations and blocks restricted actions", async () => {
    const owner = await createHousePlayer();
    const member = await createHousePlayer();
    const stranger = await createHousePlayer();
    const ownerToken = (await loginToken(owner)).sessionToken;
    const memberToken = (await loginToken(member)).sessionToken;
    const strangerToken = (await loginToken(stranger)).sessionToken;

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

describe("password storage and responses", () => {
  it("stores no plaintext and exposes no hash", async () => {
    const player = await createHousePlayer();
    const loginRes = await login(player.email, player.password);
    const loginText = await loginRes.text();
    expect(loginText).not.toContain("scrypt$");
    expect(loginText).not.toContain(player.password);

    const stored = (await findCredentialPassword(player.playerId))!;
    expect(stored).toMatch(/^scrypt\$/);
    expect(stored).not.toContain(player.password);

    const token = JSON.parse(loginText).sessionToken as string;
    const catRes = await api("/cats", token, { method: "POST", body: { name: "Hash Cat" } });
    const cat = (await catRes.json()) as { id: string };
    const membersText = await (await api(`/cats/${cat.id}/players`, token)).text();
    expect(membersText).not.toContain("scrypt$");
    expect(membersText).not.toContain("passwordHash");
  });

  it("gives the plaintext password only in the create response", async () => {
    const player = await createHousePlayer();
    expect(player.password.length).toBeGreaterThanOrEqual(16);
    const row = await findPlayerRowById(player.playerId);
    expect(JSON.stringify(row)).not.toContain(player.password);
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
    expect(loginStatus).toBe(401);
    expect(createStatus).toBe(201);
  });

  it("only allows production NODE_ENV on a Vercel preview", () => {
    expect(evaluateHousePlayerGate({ flag: "true", vercelEnv: "preview", nodeEnv: "production" })).toBe(true);
    expect(evaluateHousePlayerGate({ flag: "true", vercelEnv: "production", nodeEnv: "production" })).toBe(false);
    expect(evaluateHousePlayerGate({ flag: "", vercelEnv: "preview", nodeEnv: "production" })).toBe(false);
  });
});

describe("fixed House Player seed", () => {
  it("is repeatable, keeps one Player and one cat, and refuses without a password", async () => {
    const email = `seed-${randomUUID()}@test.parker.local`;
    const url = process.env.DATABASE_URL;
    const targets = {
      playerEmail: email,
      userEmail: `seed-user-${randomUUID()}@test.parker.local`,
      userRoleName: `seed-role-${randomUUID()}`,
    };
    createdPlayerEmails.add(email);
    createdUserEmails.add(targets.userEmail);
    createdRoleNames.add(targets.userRoleName);
    const first = await seedFixedHousePlayer(url, "fake-seed-password-one", targets);
    const second = await seedFixedHousePlayer(url, "fake-seed-password-two", targets);
    expect(second).toBe(first);

    const rows = await findPlayerRowsByEmail(email);
    expect(rows).toHaveLength(1);

    const session = await login(email, "fake-seed-password-two");
    expect(session.status).toBe(200);
    const token = ((await session.json()) as { sessionToken: string }).sessionToken;
    const cats = (await (await api("/cats", token)).json()) as unknown[];
    expect(cats).toHaveLength(1);

    expect((await login(email, "fake-seed-password-one")).status).toBe(401);
    await expect(seedFixedHousePlayer(url, undefined, targets)).rejects.toThrow("HOUSE_PLAYER_SEED_PASSWORD");
  });
});
