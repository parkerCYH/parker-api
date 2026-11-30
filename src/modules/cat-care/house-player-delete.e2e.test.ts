import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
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
import { db } from "../../shared/db.js";
import { players, playerGrants, refreshTokens } from "../auth/schema.js";
import { createBloodworkJob, consumeBloodworkJob, pendingBloodworkJobCount } from "./bloodwork-jobs.js";
import {
  bloodworkRecords,
  bowelMovements,
  catPlayers,
  cats,
  conversations,
  fluidInjections,
  healthAdvice,
  healthAdviceBloodworkRecords,
  messages,
  weightRecords,
} from "./schema.js";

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
  const now = new Date();
  await db.insert(bowelMovements).values({ catId, recordedBy: playerId, recordedAt: now });
  await db.insert(weightRecords).values({ catId, measuredBy: playerId, measuredAt: now, weightGrams: 4000 });
  await db
    .insert(fluidInjections)
    .values({ catId, injectedBy: playerId, injectedAt: now, site: "left_shoulder", volumeMl: 100, fluidType: "lrs" } as never);
  const [record] = await db
    .insert(bloodworkRecords)
    .values({ catId, recordedBy: playerId, recordedAt: now, status: "confirmed", glu: 90 })
    .returning();
  const [advice] = await db
    .insert(healthAdvice)
    .values({ requestedBy: playerId, advice: { summary: "ok", findings: [], recommendedActions: [] } as never })
    .returning();
  await db.insert(healthAdviceBloodworkRecords).values({ healthAdviceId: advice!.id, bloodworkRecordId: record!.id });
  const [conversation] = await db.insert(conversations).values({ catId, createdBy: playerId }).returning();
  await db.insert(messages).values({ conversationId: conversation!.id, role: "user", content: "hello" });
  return { catId, recordId: record!.id, adviceId: advice!.id, conversationId: conversation!.id };
}

async function snapshot(playerIds: string[], data: CatData[]) {
  const catIds = data.map((entry) => entry.catId);
  const pick = async (rows: Promise<Array<{ id: string }>>) => (await rows).map((row) => row.id).sort();
  return {
    players: await pick(db.select({ id: players.id }).from(players).where(inArray(players.id, playerIds))),
    refresh: await pick(
      db.select({ id: refreshTokens.id }).from(refreshTokens).where(inArray(refreshTokens.playerId, playerIds)),
    ),
    grants: await pick(db.select({ id: playerGrants.id }).from(playerGrants).where(inArray(playerGrants.playerId, playerIds))),
    cats: await pick(db.select({ id: cats.id }).from(cats).where(inArray(cats.id, catIds))),
    members: (await db.select().from(catPlayers).where(inArray(catPlayers.catId, catIds))).map((row) => `${row.catId}:${row.playerId}`).sort(),
    bowel: await pick(db.select({ id: bowelMovements.id }).from(bowelMovements).where(inArray(bowelMovements.catId, catIds))),
    weight: await pick(db.select({ id: weightRecords.id }).from(weightRecords).where(inArray(weightRecords.catId, catIds))),
    fluid: await pick(db.select({ id: fluidInjections.id }).from(fluidInjections).where(inArray(fluidInjections.catId, catIds))),
    blood: await pick(db.select({ id: bloodworkRecords.id }).from(bloodworkRecords).where(inArray(bloodworkRecords.catId, catIds))),
    advice: await pick(
      db.select({ id: healthAdvice.id }).from(healthAdvice).where(inArray(healthAdvice.id, data.map((entry) => entry.adviceId))),
    ),
    conversations: await pick(
      db.select({ id: conversations.id }).from(conversations).where(inArray(conversations.catId, catIds)),
    ),
    messages: await pick(
      db
        .select({ id: messages.id })
        .from(messages)
        .where(inArray(messages.conversationId, data.map((entry) => entry.conversationId))),
    ),
  };
}

afterEach(async () => {
  failure.failDeleteRows = false;
  vi.restoreAllMocks();
  if (createdCatIds.length > 0) await db.delete(cats).where(inArray(cats.id, createdCatIds));
  if (createdPlayerIds.length > 0) {
    await db.delete(healthAdvice).where(inArray(healthAdvice.requestedBy, createdPlayerIds));
    await db.delete(players).where(inArray(players.id, createdPlayerIds));
  }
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
    const [row] = await db.select().from(players).where(eq(players.id, victim.playerId));
    expect(row).toBeDefined();
  });

  it("deletes when the switch is on in a non-production environment", async () => {
    const target = await freshApp({ HOUSE_PLAYER_ENABLED: "true" });
    const victim = await createHousePlayer();
    const res = await json(DELETE_PATH, { playerIds: [victim.playerId] }, undefined, target);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ deleted: 1 });
    expect(await db.select().from(players).where(eq(players.id, victim.playerId))).toEqual([]);
  });
});

describe("House Player delete: data removal", () => {
  it("removes cats, records, advice, chats, chip registration and login data", async () => {
    const player = await createHousePlayer();
    const catId = await createCat(player);
    const data = await fillCat(catId, player.playerId);
    await db.update(cats).set({ chipPlayerId: player.playerId }).where(eq(cats.id, catId));
    const before = await snapshot([player.playerId], [data]);
    expect(before.refresh.length).toBeGreaterThan(0);
    expect(before.grants.length).toBeGreaterThan(0);
    expect(before.bowel).toHaveLength(1);
    expect(before.weight).toHaveLength(1);
    expect(before.fluid).toHaveLength(1);
    expect(before.blood).toHaveLength(1);
    expect(before.advice).toHaveLength(1);
    expect(before.messages).toHaveLength(1);
    const [cat] = await db.select().from(cats).where(eq(cats.id, catId));
    expect(cat?.chipPlayerId).toBe(player.playerId);

    const res = await json(DELETE_PATH, { playerIds: [player.playerId] });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ deleted: 1 });

    const after = await snapshot([player.playerId], [data]);
    for (const value of Object.values(after)) expect(value).toEqual([]);
  });

  it("deletes two Players sharing a cat together, and rejects deleting only one", async () => {
    const first = await createHousePlayer();
    const second = await createHousePlayer();
    const catId = await createCat(first);
    await db.insert(catPlayers).values({ catId, playerId: second.playerId });
    const data = await fillCat(catId, second.playerId);
    const ids = [first.playerId, second.playerId];
    const before = await snapshot(ids, [data]);

    const rejected = await json(DELETE_PATH, { playerIds: [first.playerId] });
    expect(rejected.status).toBe(409);
    expect(await rejected.json()).toEqual({ error: "delete_rejected", reason: "shared_cat" });
    expect(await snapshot(ids, [data])).toEqual(before);

    const ok = await json(DELETE_PATH, { playerIds: ids });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ deleted: 2 });
    for (const value of Object.values(await snapshot(ids, [data]))) expect(value).toEqual([]);
  });

  it("rejects when the cat holds data recorded by a Player outside the request", async () => {
    const owner = await createHousePlayer();
    const outsider = await createHousePlayer();
    const catId = await createCat(owner);
    const data = await fillCat(catId, outsider.playerId);
    const before = await snapshot([owner.playerId, outsider.playerId], [data]);
    const res = await json(DELETE_PATH, { playerIds: [owner.playerId] });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { reason: string }).reason).toBe("shared_data");
    expect(await snapshot([owner.playerId, outsider.playerId], [data])).toEqual(before);
  });
});

describe("House Player delete: rejected identities", () => {
  async function insertPlayer(googleSub: string, email: string) {
    const [row] = await db.insert(players).values({ googleSub, email, name: "Probe" }).returning();
    createdPlayerIds.push(row!.id);
    return row!.id;
  }

  async function fixedPlayerRows() {
    return (await db.select().from(players)).filter((row) => row.googleSub.startsWith("house-player-fixed-"));
  }

  it.each([
    ["ordinary Player", () => insertPlayer(`google-${randomUUID()}`, `ordinary-${randomUUID()}@example.com`), "not_house_player"],
    [
      "fixed-format Player",
      () => insertPlayer(`house-player-fixed-${randomUUID()}`, `fixed-${randomUUID()}@test.parker.local`),
      "fixed_account",
    ],
    ["unknown id", async () => randomUUID(), "not_found"],
  ])("rejects the whole request when it contains a %s", async (_label, makeBad, reason) => {
    const good = await createHousePlayer();
    const catId = await createCat(good);
    const data = await fillCat(catId, good.playerId);
    const badId = await makeBad();
    const fixedBefore = await fixedPlayerRows();
    const before = await snapshot([good.playerId, badId], [data]);

    const res = await json(DELETE_PATH, { playerIds: [good.playerId, badId] });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "delete_rejected", reason });
    expect(await snapshot([good.playerId, badId], [data])).toEqual(before);
    expect(await fixedPlayerRows()).toEqual(fixedBefore);
  });

  it("deletes nothing when the transaction fails midway", async () => {
    const good = await createHousePlayer();
    const catId = await createCat(good);
    const data = await fillCat(catId, good.playerId);
    const before = await snapshot([good.playerId], [data]);
    failure.failDeleteRows = true;
    const res = await json(DELETE_PATH, { playerIds: [good.playerId] });
    failure.failDeleteRows = false;
    expect(res.status).toBe(500);
    expect(await snapshot([good.playerId], [data])).toEqual(before);
  });
});

describe("House Player delete: pending recognition job", () => {
  it("drops the job so a late callback leaves no data and the API keeps working", async () => {
    const player = await createHousePlayer();
    const other = await createHousePlayer();
    const catId = await createCat(player);
    const data = await fillCat(catId, player.playerId);
    const doomedJob = createBloodworkJob(catId, player.playerId);
    const survivingJob = createBloodworkJob(randomUUID(), other.playerId);
    const pendingBefore = pendingBloodworkJobCount();

    const res = await json(DELETE_PATH, { playerIds: [player.playerId] });
    expect(res.status).toBe(200);
    expect(pendingBloodworkJobCount()).toBe(pendingBefore - 1);
    expect(consumeBloodworkJob(doomedJob)).toBeUndefined();
    expect(consumeBloodworkJob(survivingJob)).toBeDefined();

    const late = await json(`/api/v1/cat-care/eve-callback/bloodwork-recognition/${doomedJob}`, {
      status: "success",
      data: { glu: 90 },
    });
    expect([401, 404]).toContain(late.status);
    expect(await db.select().from(bloodworkRecords).where(eq(bloodworkRecords.catId, catId))).toEqual([]);
    expect(Object.values(await snapshot([player.playerId], [data])).every((value) => value.length === 0)).toBe(true);

    const healthy = await app.request("/api/v1/cat-care/cats", { headers: { authorization: `Bearer ${other.token}` } });
    expect(healthy.status).toBe(200);
  });
});
