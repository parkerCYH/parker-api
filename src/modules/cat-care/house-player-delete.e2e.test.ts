import { randomUUID } from "node:crypto";
import { type SQL, eq, inArray, sql } from "drizzle-orm";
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


const FIXED_PLAYER_EMAIL = "fixed-player@test.parker.local";
const FIXED_USER_EMAIL = "fixed-user@test.parker.local";
const FIXED_ROLE_NAME = "House Player Fixed User";

async function rawRows(statement: SQL): Promise<Array<Record<string, unknown>>> {
  return (await db.execute(statement)).rows as Array<Record<string, unknown>>;
}

function uuidList(ids: string[]): SQL {
  return sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
}

async function rawIds(table: SQL, column: SQL, ids: string[]): Promise<string[]> {
  if (ids.length === 0) return [];
  const rows = await rawRows(sql`select id from ${table} where ${column} in (${uuidList(ids)})`);
  return rows.map((row) => String(row.id)).sort();
}

async function jsonRows(table: SQL, where: SQL): Promise<string[]> {
  const rows = await rawRows(sql`select to_jsonb(t)::text as r from ${table} t where ${where} order by 1`);
  return rows.map((row) => String(row.r));
}

async function fixedState(): Promise<string> {
  const player = await jsonRows(sql`app_auth.players`, sql`t.email = ${FIXED_PLAYER_EMAIL}`);
  const user = await jsonRows(sql`admin.users`, sql`t.email = ${FIXED_USER_EMAIL}`);
  const role = await jsonRows(sql`rbac.roles`, sql`t.name = ${FIXED_ROLE_NAME}`);
  expect([player.length, user.length, role.length]).toEqual([1, 1, 1]);
  const playerId = String(JSON.parse(player[0]!).id);
  const roleId = String(JSON.parse(role[0]!).id);
  const grants = await jsonRows(sql`app_auth.player_grants`, sql`t.player_id = ${playerId}::uuid`);
  const rules = await jsonRows(sql`rbac.role_rules`, sql`t.role_id = ${roleId}::uuid`);
  const memberships = await jsonRows(sql`cat_care.cat_players`, sql`t.player_id = ${playerId}::uuid`);
  expect(rules.length).toBeGreaterThan(0);
  return JSON.stringify([player, user, role, grants, rules, memberships]);
}

async function insertRawPlayer(googleSub: string, email: string): Promise<string> {
  const id = randomUUID();
  await db.execute(sql`insert into app_auth.players (id, google_sub, email, name) values (${id}::uuid, ${googleSub}, ${email}, 'Probe')`);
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

async function snapshot(playerIds: string[], catIds: string[]) {
  const pick = async (rows: Promise<Array<{ id: string }>>) => (await rows).map((row) => row.id).sort();
  const linkedAdvice = await db
    .selectDistinct({ id: healthAdviceBloodworkRecords.healthAdviceId })
    .from(healthAdviceBloodworkRecords)
    .innerJoin(bloodworkRecords, eq(bloodworkRecords.id, healthAdviceBloodworkRecords.bloodworkRecordId))
    .where(inArray(bloodworkRecords.catId, catIds));
  const ownAdvice = await db.select({ id: healthAdvice.id }).from(healthAdvice).where(inArray(healthAdvice.requestedBy, playerIds));
  const conversationRows = await db.select({ id: conversations.id }).from(conversations).where(inArray(conversations.catId, catIds));
  return {
    players: await rawIds(sql`app_auth.players`, sql`id`, playerIds),
    refresh: await rawIds(sql`app_auth.refresh_tokens`, sql`player_id`, playerIds),
    grants: await rawIds(sql`app_auth.player_grants`, sql`player_id`, playerIds),
    cats: (await db.select({ id: cats.id, chip: cats.chipPlayerId }).from(cats).where(inArray(cats.id, catIds)))
      .map((row) => `${row.id}:${row.chip}`)
      .sort(),
    members: (await db.select().from(catPlayers).where(inArray(catPlayers.catId, catIds))).map((row) => `${row.catId}:${row.playerId}`).sort(),
    bowel: await pick(db.select({ id: bowelMovements.id }).from(bowelMovements).where(inArray(bowelMovements.catId, catIds))),
    weight: await pick(db.select({ id: weightRecords.id }).from(weightRecords).where(inArray(weightRecords.catId, catIds))),
    fluid: await pick(db.select({ id: fluidInjections.id }).from(fluidInjections).where(inArray(fluidInjections.catId, catIds))),
    blood: await pick(db.select({ id: bloodworkRecords.id }).from(bloodworkRecords).where(inArray(bloodworkRecords.catId, catIds))),
    advice: [...new Set([...linkedAdvice, ...ownAdvice].map((row) => row.id))].sort(),
    conversations: conversationRows.map((row) => row.id).sort(),
    messages: await pick(
      db
        .select({ id: messages.id })
        .from(messages)
        .where(inArray(messages.conversationId, conversationRows.length > 0 ? conversationRows.map((row) => row.id) : [randomUUID()])),
    ),
  };
}

type DataKind = "bowel" | "weight" | "fluid" | "conversation" | "blood" | "chip";

async function addOne(kind: DataKind, catId: string, playerId: string) {
  const now = new Date();
  if (kind === "bowel") await db.insert(bowelMovements).values({ catId, recordedBy: playerId, recordedAt: now });
  if (kind === "weight") await db.insert(weightRecords).values({ catId, measuredBy: playerId, measuredAt: now, weightGrams: 4000 });
  if (kind === "fluid") {
    await db
      .insert(fluidInjections)
      .values({ catId, injectedBy: playerId, injectedAt: now, site: "left_shoulder", volumeMl: 100, fluidType: "lrs" } as never);
  }
  if (kind === "conversation") await db.insert(conversations).values({ catId, createdBy: playerId });
  if (kind === "blood") {
    await db.insert(bloodworkRecords).values({ catId, recordedBy: playerId, recordedAt: now, status: "confirmed", glu: 90 });
  }
  if (kind === "chip") await db.update(cats).set({ chipPlayerId: playerId }).where(eq(cats.id, catId));
}

async function addAdvice(requestedBy: string, bloodworkRecordId?: string) {
  const [advice] = await db
    .insert(healthAdvice)
    .values({ requestedBy, advice: { summary: "ok", findings: [], recommendedActions: [] } as never })
    .returning();
  if (bloodworkRecordId) await db.insert(healthAdviceBloodworkRecords).values({ healthAdviceId: advice!.id, bloodworkRecordId });
  return advice!.id;
}

async function addBlood(catId: string, recordedBy: string) {
  const [record] = await db
    .insert(bloodworkRecords)
    .values({ catId, recordedBy, recordedAt: new Date(), status: "confirmed", glu: 90 })
    .returning();
  return record!.id;
}

afterEach(async () => {
  failure.failDeleteRows = false;
  vi.restoreAllMocks();
  if (createdCatIds.length > 0) await db.delete(cats).where(inArray(cats.id, createdCatIds));
  if (createdPlayerIds.length > 0) {
    await db.delete(healthAdvice).where(inArray(healthAdvice.requestedBy, createdPlayerIds));
    await db.execute(sql`delete from app_auth.players where id in (${uuidList(createdPlayerIds)})`);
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
    expect(await rawIds(sql`app_auth.players`, sql`id`, [victim.playerId])).toEqual([victim.playerId]);
  });

  it("deletes when the switch is on in a non-production environment", async () => {
    const target = await freshApp({ HOUSE_PLAYER_ENABLED: "true" });
    const victim = await createHousePlayer();
    const res = await json(DELETE_PATH, { playerIds: [victim.playerId] }, undefined, target);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ deleted: 1 });
    expect(await rawIds(sql`app_auth.players`, sql`id`, [victim.playerId])).toEqual([]);
  });
});

describe("House Player delete: data removal", () => {
  it("removes cats, records, advice, chats, chip registration and login data", async () => {
    const player = await createHousePlayer();
    const catId = await createCat(player);
    await fillCat(catId, player.playerId);
    await db.update(cats).set({ chipPlayerId: player.playerId }).where(eq(cats.id, catId));
    const before = await snapshot([player.playerId], [catId]);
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

    const after = await snapshot([player.playerId], [catId]);
    for (const value of Object.values(after)) expect(value).toEqual([]);
  });

  it("deletes two Players sharing a cat together, and rejects deleting only one", async () => {
    const first = await createHousePlayer();
    const second = await createHousePlayer();
    const catId = await createCat(first);
    await db.insert(catPlayers).values({ catId, playerId: second.playerId });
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
    await db.insert(catPlayers).values({ catId, playerId: leaver.playerId });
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
    expect(await db.select().from(healthAdvice).where(eq(healthAdvice.id, adviceId))).toEqual([]);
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
    expect(await db.select().from(bloodworkRecords).where(eq(bloodworkRecords.catId, catId))).toEqual([]);
    for (const value of Object.values(await snapshot([player.playerId], [catId]))) expect(value).toEqual([]);

    const healthy = await app.request("/api/v1/cat-care/cats", { headers: { authorization: `Bearer ${other.token}` } });
    expect(healthy.status).toBe(200);
  });
});
