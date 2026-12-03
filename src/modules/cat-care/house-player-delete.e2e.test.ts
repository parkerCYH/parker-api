import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";

const failure = vi.hoisted(() => ({ failDeleteRows: false }));

vi.mock("../auth/index.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../auth/index.js")>();
  return {
    ...original,
    deleteHousePlayerRows: async (...args: Parameters<typeof original.deleteHousePlayerRows>) => {
      if (failure.failDeleteRows) throw new Error("boom");
      return original.deleteHousePlayerRows(...args);
    },
  };
});

import app from "../../app.js";
import {
  deletePlayerRowsById,
  findPlayerRowsByEmail,
  insertProbePlayer,
  listGrantRowsOfPlayers,
  listPlayerIds,
  listRefreshTokenIdsOfPlayers,
} from "../auth/testing.js";
import { findUserRowsByEmail } from "../admin/testing.js";
import { findRoleByName, listRulesForRole } from "../rbac/index.js";
import { createBloodworkJob, consumeBloodworkJob, pendingBloodworkJobCount } from "./bloodwork-jobs.js";
import {
  addCatMember,
  addConfirmedBloodworkRow,
  addHealthAdviceRow,
  addOneCatRecord,
  cleanupCatCareRows,
  fillCatWithRecords,
  findCatChipPlayer,
  listBloodworkRowsOfCat,
  listCatMembershipsOfPlayer,
  listHealthAdviceRowsById,
  setCatChipPlayer,
  snapshotCatCareRows,
  type CatRecordKind,
} from "./testing.js";

const CAT_CARE_REFERER = "http://test.cat-care.local/login";
const DELETE_PATH = "/api/v1/auth/house-player/delete";

interface HousePlayer {
  playerId: string;
  email: string;
  password: string;
  token: string;
}

const createdPlayerIds: string[] = [];
const createdCatIds: string[] = [];


const FIXED_PLAYER_EMAIL = "fixed-player@test.parker.local";
const FIXED_USER_EMAIL = "fixed-user@test.parker.local";
const FIXED_ROLE_NAME = "House Player Fixed User";

async function fixedState(): Promise<string> {
  const player = await findPlayerRowsByEmail(FIXED_PLAYER_EMAIL);
  const user = await findUserRowsByEmail(FIXED_USER_EMAIL);
  const role = await findRoleByName(FIXED_ROLE_NAME);
  expect([player.length, user.length, role ? 1 : 0]).toEqual([1, 1, 1]);
  const playerId = player[0]!.id;
  const grants = await listGrantRowsOfPlayers([playerId]);
  const rules = (await listRulesForRole(role!.id)).sort();
  const memberships = await listCatMembershipsOfPlayer(playerId);
  expect(rules.length).toBeGreaterThan(0);
  return JSON.stringify([player, user, role, grants, rules, memberships]);
}

async function insertRawPlayer(googleSub: string, email: string): Promise<string> {
  const id = await insertProbePlayer(googleSub, email);
  createdPlayerIds.push(id);
  return id;
}

function json(path: string, body: unknown, token?: string, target: typeof app = app) {
  return target.request(path, {
    method: "POST",
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
}

async function createHousePlayer(): Promise<HousePlayer> {
  const created = (await (await json("/api/v1/auth/house-player", {})).json()) as {
    playerId: string;
    email: string;
    password: string;
  };
  createdPlayerIds.push(created.playerId);
  const login = await app.request("/api/v1/auth/house-player/login", {
    method: "POST",
    headers: { "content-type": "application/json", referer: CAT_CARE_REFERER },
    body: JSON.stringify({ email: created.email, password: created.password }),
  });
  const session = (await login.json()) as { accessToken: string };
  return { ...created, token: session.accessToken };
}

async function createCat(player: HousePlayer): Promise<string> {
  const res = await json("/api/v1/cat-care/cats", { name: "Delete Cat" }, player.token);
  const id = ((await res.json()) as { id: string }).id;
  createdCatIds.push(id);
  return id;
}

interface CatData {
  catId: string;
  recordId: string;
  adviceId: string;
  conversationId: string;
}

async function fillCat(catId: string, playerId: string): Promise<CatData> {
  return fillCatWithRecords(catId, playerId);
}

async function snapshot(playerIds: string[], catIds: string[]) {
  return {
    players: await listPlayerIds(playerIds),
    refresh: await listRefreshTokenIdsOfPlayers(playerIds),
    grants: (await listGrantRowsOfPlayers(playerIds)).map((row) => row.id).sort(),
    ...(await snapshotCatCareRows(playerIds, catIds)),
  };
}

type DataKind = CatRecordKind;

async function addOne(kind: DataKind, catId: string, playerId: string) {
  await addOneCatRecord(kind, catId, playerId);
}

async function addAdvice(requestedBy: string, bloodworkRecordId?: string) {
  return addHealthAdviceRow(requestedBy, bloodworkRecordId);
}

async function addBlood(catId: string, recordedBy: string) {
  return addConfirmedBloodworkRow(catId, recordedBy);
}

afterEach(async () => {
  failure.failDeleteRows = false;
  vi.restoreAllMocks();
  await cleanupCatCareRows({ catIds: createdCatIds, playerIds: createdPlayerIds });
  await deletePlayerRowsById(createdPlayerIds);
  createdCatIds.length = 0;
  createdPlayerIds.length = 0;
});

describe("House Player delete: gate", () => {
  async function freshApp(env: Record<string, string>) {
    vi.resetModules();
    for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
    return (await import("../../app.js")).default;
  }

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it.each([
    ["switch off", { HOUSE_PLAYER_ENABLED: "" }],
    ["VERCEL_ENV production", { HOUSE_PLAYER_ENABLED: "true", VERCEL_ENV: "production" }],
    ["NODE_ENV production only", { HOUSE_PLAYER_ENABLED: "true", NODE_ENV: "production" }],
  ])("returns 404 when %s", async (_label, env) => {
    const target = await freshApp(env);
    const victim = await createHousePlayer();
    const res = await json(DELETE_PATH, { playerIds: [victim.playerId] }, undefined, target);
    expect(res.status).toBe(404);
    expect(await listPlayerIds([victim.playerId])).toEqual([victim.playerId]);
  });

  it("deletes when the switch is on in a non-production environment", async () => {
    const target = await freshApp({ HOUSE_PLAYER_ENABLED: "true" });
    const victim = await createHousePlayer();
    const res = await json(DELETE_PATH, { playerIds: [victim.playerId] }, undefined, target);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ deleted: 1 });
    expect(await listPlayerIds([victim.playerId])).toEqual([]);
  });
});

describe("House Player delete: data removal", () => {
  it("removes cats, records, advice, chats, chip registration and login data", async () => {
    const player = await createHousePlayer();
    const catId = await createCat(player);
    await fillCat(catId, player.playerId);
    await setCatChipPlayer(catId, player.playerId);
    const before = await snapshot([player.playerId], [catId]);
    expect(before.refresh.length).toBeGreaterThan(0);
    expect(before.grants.length).toBeGreaterThan(0);
    expect(before.bowel).toHaveLength(1);
    expect(before.weight).toHaveLength(1);
    expect(before.fluid).toHaveLength(1);
    expect(before.blood).toHaveLength(1);
    expect(before.advice).toHaveLength(1);
    expect(before.messages).toHaveLength(1);
    expect(await findCatChipPlayer(catId)).toBe(player.playerId);

    const res = await json(DELETE_PATH, { playerIds: [player.playerId] });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ deleted: 1 });

    const after = await snapshot([player.playerId], [catId]);
    for (const value of Object.values(after)) expect(value).toEqual([]);
  });

  it("deletes two Players sharing a cat together, and rejects deleting only one", async () => {
    const first = await createHousePlayer();
    const second = await createHousePlayer();
    const catId = await createCat(first);
    await addCatMember(catId, second.playerId);
    await fillCat(catId, second.playerId);
    const ids = [first.playerId, second.playerId];
    const before = await snapshot(ids, [catId]);

    const rejected = await json(DELETE_PATH, { playerIds: [first.playerId] });
    expect(rejected.status).toBe(409);
    expect(await rejected.json()).toEqual({ error: "delete_rejected", reason: "shared_cat" });
    expect(await snapshot(ids, [catId])).toEqual(before);

    const ok = await json(DELETE_PATH, { playerIds: ids });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ deleted: 2 });
    for (const value of Object.values(await snapshot(ids, [catId]))) expect(value).toEqual([]);
  });

  it("rejects when the cat holds data recorded by a Player outside the request", async () => {
    const owner = await createHousePlayer();
    const outsider = await createHousePlayer();
    const catId = await createCat(owner);
    await fillCat(catId, outsider.playerId);
    const before = await snapshot([owner.playerId, outsider.playerId], [catId]);
    const res = await json(DELETE_PATH, { playerIds: [owner.playerId] });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { reason: string }).reason).toBe("shared_data");
    expect(await snapshot([owner.playerId, outsider.playerId], [catId])).toEqual(before);
  });
});

describe("House Player delete: shared data", () => {
  const kinds: DataKind[] = ["bowel", "weight", "fluid", "conversation", "blood", "chip"];

  it.each(kinds)("rejects when the Player left %s data on a cat outside the request", async (kind) => {
    const victim = await createHousePlayer();
    const owner = await createHousePlayer();
    const victimCat = await createCat(victim);
    const ownerCat = await createCat(owner);
    await addOne(kind, ownerCat, victim.playerId);
    const ids = [victim.playerId, owner.playerId];
    const catIds = [victimCat, ownerCat];
    const before = await snapshot(ids, catIds);
    const fixedBefore = await fixedState();

    const res = await json(DELETE_PATH, { playerIds: [victim.playerId] });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "delete_rejected", reason: "shared_data" });
    expect(await snapshot(ids, catIds)).toEqual(before);
    expect((await fixedState()) === fixedBefore).toBe(true);
  });

  it.each(kinds.filter((kind) => kind !== "chip"))(
    "rejects when another Player left %s data on a cat in the request",
    async (kind) => {
      const victim = await createHousePlayer();
      const outsider = await createHousePlayer();
      const catId = await createCat(victim);
      await addOne(kind, catId, outsider.playerId);
      const ids = [victim.playerId, outsider.playerId];
      const before = await snapshot(ids, [catId]);

      const res = await json(DELETE_PATH, { playerIds: [victim.playerId] });
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({ error: "delete_rejected", reason: "shared_data" });
      expect(await snapshot(ids, [catId])).toEqual(before);
    },
  );

  it("rejects when another Player requested advice linked to bloodwork on a cat in the request", async () => {
    const victim = await createHousePlayer();
    const outsider = await createHousePlayer();
    const catId = await createCat(victim);
    const recordId = await addBlood(catId, victim.playerId);
    await addAdvice(outsider.playerId, recordId);
    const ids = [victim.playerId, outsider.playerId];
    const before = await snapshot(ids, [catId]);

    const res = await json(DELETE_PATH, { playerIds: [victim.playerId] });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "delete_rejected", reason: "shared_data" });
    expect(await snapshot(ids, [catId])).toEqual(before);
  });
});

describe("House Player delete: advice on a cat the Player left", () => {
  async function leftCatSetup() {
    const leaver = await createHousePlayer();
    const stayer = await createHousePlayer();
    const catId = await createCat(stayer);
    await addCatMember(catId, leaver.playerId);
    const recordId = await addBlood(catId, stayer.playerId);
    const adviceId = await addAdvice(leaver.playerId, recordId);
    const left = await app.request(`/api/v1/cat-care/cats/${catId}/players/me`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${leaver.token}` },
    });
    expect(left.status).toBe(204);
    return { leaver, stayer, catId, adviceId };
  }

  it("rejects deleting only the Player who left, and changes nothing", async () => {
    const { leaver, stayer, catId, adviceId } = await leftCatSetup();
    const ids = [leaver.playerId, stayer.playerId];
    const before = await snapshot(ids, [catId]);
    expect(before.advice).toEqual([adviceId]);
    const fixedBefore = await fixedState();

    const res = await json(DELETE_PATH, { playerIds: [leaver.playerId] });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "delete_rejected", reason: "shared_data" });
    expect(await snapshot(ids, [catId])).toEqual(before);
    expect((await fixedState()) === fixedBefore).toBe(true);
  });

  it("deletes together with every current member and leaves no advice", async () => {
    const { leaver, stayer, catId } = await leftCatSetup();
    const ids = [leaver.playerId, stayer.playerId];

    const res = await json(DELETE_PATH, { playerIds: ids });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ deleted: 2 });
    for (const value of Object.values(await snapshot(ids, [catId]))) expect(value).toEqual([]);
  });

  it("deletes advice that is linked to no bloodwork", async () => {
    const player = await createHousePlayer();
    const adviceId = await addAdvice(player.playerId);

    const res = await json(DELETE_PATH, { playerIds: [player.playerId] });
    expect(res.status).toBe(200);
    expect(await listHealthAdviceRowsById(adviceId)).toEqual([]);
  });
});

describe("House Player delete: rejected identities", () => {
  const validPlayerSub = () => `house-player-${randomUUID()}`;
  const validPlayerEmail = () => `house-player-${randomUUID()}@test.parker.local`;

  it.each([
    [
      "ordinary Player",
      () => insertRawPlayer(`google-${randomUUID()}`, `ordinary-${randomUUID()}@example.com`),
      "not_house_player",
    ],
    [
      "Player whose google_sub alone matches the House Player format",
      () => insertRawPlayer(validPlayerSub(), `ordinary-${randomUUID()}@example.com`),
      "not_house_player",
    ],
    [
      "Player whose email alone matches the House Player format",
      () => insertRawPlayer(`google-${randomUUID()}`, validPlayerEmail()),
      "not_house_player",
    ],
    [
      "fixed-format Player",
      () => insertRawPlayer(`house-player-fixed-${randomUUID()}`, `fixed-${randomUUID()}@test.parker.local`),
      "fixed_account",
    ],
    ["unknown id", async () => randomUUID(), "not_found"],
  ])("rejects the whole request when it contains a %s", async (_label, makeBad, reason) => {
    const good = await createHousePlayer();
    const catId = await createCat(good);
    await fillCat(catId, good.playerId);
    const badId = await makeBad();
    const fixedBefore = await fixedState();
    const before = await snapshot([good.playerId, badId], [catId]);

    const res = await json(DELETE_PATH, { playerIds: [good.playerId, badId] });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "delete_rejected", reason });
    expect(await snapshot([good.playerId, badId], [catId])).toEqual(before);
    expect((await fixedState()) === fixedBefore).toBe(true);
  });

  it("deletes nothing when the transaction fails midway", async () => {
    const good = await createHousePlayer();
    const catId = await createCat(good);
    await fillCat(catId, good.playerId);
    const before = await snapshot([good.playerId], [catId]);
    failure.failDeleteRows = true;
    const res = await json(DELETE_PATH, { playerIds: [good.playerId] });
    failure.failDeleteRows = false;
    expect(res.status).toBe(500);
    expect(await snapshot([good.playerId], [catId])).toEqual(before);
  });
});

describe("House Player delete: pending recognition job", () => {
  it("drops the job so a late callback with the right key gets 404, leaves no data and the API keeps working", async () => {
    const player = await createHousePlayer();
    const other = await createHousePlayer();
    const catId = await createCat(player);
    await fillCat(catId, player.playerId);
    const doomedJob = createBloodworkJob(catId, player.playerId);
    const survivingJob = createBloodworkJob(randomUUID(), other.playerId);
    const pendingBefore = pendingBloodworkJobCount();

    const res = await json(DELETE_PATH, { playerIds: [player.playerId] });
    expect(res.status).toBe(200);
    expect(pendingBloodworkJobCount()).toBe(pendingBefore - 1);
    expect(consumeBloodworkJob(doomedJob)).toBeUndefined();
    expect(consumeBloodworkJob(survivingJob)).toBeDefined();

    const late = await app.request(`/api/v1/cat-care/eve-callback/bloodwork-recognition/${doomedJob}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-eve-to-parker-key": process.env.EVE_TO_PARKER_KEY as string },
      body: JSON.stringify({ status: "success", data: { glu: 90 } }),
    });
    expect(late.status).toBe(404);
    expect(await listBloodworkRowsOfCat(catId)).toEqual([]);
    for (const value of Object.values(await snapshot([player.playerId], [catId]))) expect(value).toEqual([]);

    const healthy = await app.request("/api/v1/cat-care/cats", { headers: { authorization: `Bearer ${other.token}` } });
    expect(healthy.status).toBe(200);
  });
});
