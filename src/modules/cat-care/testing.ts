import { vi } from "vitest";
import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "../../shared/db.js";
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
  vomitRecords,
  weightRecords, bloodworkJobs } from "./schema.js";

export { createBloodworkJob, findBloodworkJob, findCatById } from "./repository.js";
export { createDraftBloodworkRecord, handleBloodworkRecognitionCallback } from "./service.js";

const EMPTY_ADVICE = { summary: "ok", findings: [], recommendedActions: [] } as never;

export async function fillCatWithRecords(catId: string, playerId: string) {
  const now = new Date();
  await db.insert(bowelMovements).values({ catId, recordedBy: playerId, recordedAt: now });
  await db.insert(weightRecords).values({ catId, measuredBy: playerId, measuredAt: now, weightGrams: 4000 });
  await db
    .insert(fluidInjections)
    .values({ catId, injectedBy: playerId, injectedAt: now, site: "left_shoulder", volumeMl: 100, fluidType: "lrs" } as never);
  await db.insert(vomitRecords).values({ catId, recordedBy: playerId, recordedAt: now, vomitType: "hairball" });
  const [record] = await db
    .insert(bloodworkRecords)
    .values({ catId, recordedBy: playerId, recordedAt: now, status: "confirmed", glu: 90 })
    .returning();
  const [advice] = await db.insert(healthAdvice).values({ requestedBy: playerId, advice: EMPTY_ADVICE }).returning();
  await db.insert(healthAdviceBloodworkRecords).values({ healthAdviceId: advice!.id, bloodworkRecordId: record!.id });
  const [conversation] = await db.insert(conversations).values({ catId, createdBy: playerId }).returning();
  await db.insert(messages).values({ conversationId: conversation!.id, role: "user", content: "hello" });
  return { catId, recordId: record!.id, adviceId: advice!.id, conversationId: conversation!.id };
}

export type CatRecordKind = "bowel" | "weight" | "fluid" | "vomit" | "conversation" | "blood" | "chip";

export async function addOneCatRecord(kind: CatRecordKind, catId: string, playerId: string) {
  const now = new Date();
  if (kind === "bowel") await db.insert(bowelMovements).values({ catId, recordedBy: playerId, recordedAt: now });
  if (kind === "weight") await db.insert(weightRecords).values({ catId, measuredBy: playerId, measuredAt: now, weightGrams: 4000 });
  if (kind === "fluid") {
    await db
      .insert(fluidInjections)
      .values({ catId, injectedBy: playerId, injectedAt: now, site: "left_shoulder", volumeMl: 100, fluidType: "lrs" } as never);
  }
  if (kind === "vomit") await db.insert(vomitRecords).values({ catId, recordedBy: playerId, recordedAt: now, vomitType: "hairball" });
  if (kind === "conversation") await db.insert(conversations).values({ catId, createdBy: playerId });
  if (kind === "blood") {
    await db.insert(bloodworkRecords).values({ catId, recordedBy: playerId, recordedAt: now, status: "confirmed", glu: 90 });
  }
  if (kind === "chip") await db.update(cats).set({ chipPlayerId: playerId }).where(eq(cats.id, catId));
}

export async function addHealthAdviceRow(requestedBy: string, bloodworkRecordId?: string) {
  const [advice] = await db.insert(healthAdvice).values({ requestedBy, advice: EMPTY_ADVICE }).returning();
  if (bloodworkRecordId) await db.insert(healthAdviceBloodworkRecords).values({ healthAdviceId: advice!.id, bloodworkRecordId });
  return advice!.id;
}

export async function addConfirmedBloodworkRow(catId: string, recordedBy: string) {
  const [record] = await db
    .insert(bloodworkRecords)
    .values({ catId, recordedBy, recordedAt: new Date(), status: "confirmed", glu: 90 })
    .returning();
  return record!.id;
}

export async function setCatChipPlayer(catId: string, playerId: string) {
  await db.update(cats).set({ chipPlayerId: playerId }).where(eq(cats.id, catId));
}

export async function findCatChipPlayer(catId: string) {
  const [cat] = await db.select().from(cats).where(eq(cats.id, catId));
  return cat?.chipPlayerId;
}

export async function addCatMember(catId: string, playerId: string) {
  await db.insert(catPlayers).values({ catId, playerId });
}

export async function listCatMembershipsOfPlayer(playerId: string) {
  return db.select().from(catPlayers).where(eq(catPlayers.playerId, playerId));
}

export async function listHealthAdviceRowsById(id: string) {
  return db.select().from(healthAdvice).where(eq(healthAdvice.id, id));
}

export async function listBloodworkRowsOfCat(catId: string) {
  return db.select().from(bloodworkRecords).where(eq(bloodworkRecords.catId, catId));
}

export async function cleanupCatCareRows(input: { catIds: string[]; playerIds: string[] }) {
  if (input.catIds.length > 0) await db.delete(cats).where(inArray(cats.id, input.catIds));
  if (input.playerIds.length > 0) {
    await db.update(cats).set({ chipPlayerId: null }).where(inArray(cats.chipPlayerId, input.playerIds));
  }
  if (input.playerIds.length > 0) await db.delete(healthAdvice).where(inArray(healthAdvice.requestedBy, input.playerIds));
}

export async function findCatIdsOfPlayers(playerIds: string[]) {
  if (playerIds.length === 0) return [];
  const memberRows = await db
    .select({ catId: catPlayers.catId })
    .from(catPlayers)
    .where(inArray(catPlayers.playerId, playerIds));
  const chipRows = await db.select({ id: cats.id }).from(cats).where(inArray(cats.chipPlayerId, playerIds));
  return [...new Set([...memberRows.map((row) => row.catId), ...chipRows.map((row) => row.id)])];
}

export async function snapshotCatCareRows(playerIds: string[], catIds: string[]) {
  const pick = async (rows: Promise<Array<{ id: string }>>) => (await rows).map((row) => row.id).sort();
  const linkedAdvice = await db
    .selectDistinct({ id: healthAdviceBloodworkRecords.healthAdviceId })
    .from(healthAdviceBloodworkRecords)
    .innerJoin(bloodworkRecords, eq(bloodworkRecords.id, healthAdviceBloodworkRecords.bloodworkRecordId))
    .where(inArray(bloodworkRecords.catId, catIds));
  const ownAdvice = await db.select({ id: healthAdvice.id }).from(healthAdvice).where(inArray(healthAdvice.requestedBy, playerIds));
  const conversationRows = await db.select({ id: conversations.id }).from(conversations).where(inArray(conversations.catId, catIds));
  return {
    cats: (await db.select({ id: cats.id, chip: cats.chipPlayerId }).from(cats).where(inArray(cats.id, catIds)))
      .map((row) => `${row.id}:${row.chip}`)
      .sort(),
    members: (await db.select().from(catPlayers).where(inArray(catPlayers.catId, catIds))).map((row) => `${row.catId}:${row.playerId}`).sort(),
    bowel: await pick(db.select({ id: bowelMovements.id }).from(bowelMovements).where(inArray(bowelMovements.catId, catIds))),
    weight: await pick(db.select({ id: weightRecords.id }).from(weightRecords).where(inArray(weightRecords.catId, catIds))),
    fluid: await pick(db.select({ id: fluidInjections.id }).from(fluidInjections).where(inArray(fluidInjections.catId, catIds))),
    vomit: await pick(db.select({ id: vomitRecords.id }).from(vomitRecords).where(inArray(vomitRecords.catId, catIds))),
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

export async function countProcessingBloodworkJobs(catId: string): Promise<number> {
  const rows = await db
    .select({ id: bloodworkJobs.id })
    .from(bloodworkJobs)
    .where(and(eq(bloodworkJobs.catId, catId), eq(bloodworkJobs.status, "processing")));
  return rows.length;
}

export async function ageBloodworkJob(jobId: string, ageMs: number) {
  const past = new Date(Date.now() - ageMs);
  await db.update(bloodworkJobs).set({ createdAt: past, updatedAt: past }).where(eq(bloodworkJobs.id, jobId));
}

export async function listBloodworkJobColumns(): Promise<string[]> {
  const columns = await db.execute(
    sql`select column_name from information_schema.columns where table_schema = 'cat_care' and table_name = 'bloodwork_jobs' order by column_name`,
  );
  return columns.rows.map((row) => String(row.column_name));
}

export async function runInRolledBackTransaction(statements: string[]) {
  await db.transaction(async (tx) => {
    for (const statement of statements) await tx.execute(sql.raw(statement));
    throw new Error("statement did not fail");
  });
}

export async function countDatabaseQueries(run: () => Promise<unknown>): Promise<number> {
  const spy = vi.spyOn(db.$client, "query");
  try {
    await run();
    return spy.mock.calls.length;
  } finally {
    spy.mockRestore();
  }
}

export async function listCatCareIndexes(): Promise<{ indexname: string; indexdef: string }[]> {
  const result = await db.execute(
    sql`select indexname, indexdef from pg_indexes where schemaname = 'cat_care' order by indexname`,
  );
  return result.rows as { indexname: string; indexdef: string }[];
}
