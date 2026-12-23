import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import app from "../../app.js";
import { revokeAccess, verifySessionToken } from "../auth/index.js";
import {
  CatResponse,
  newCatCarePlayer,
  cleanupCatCareRoutesAfterAll,
} from "./routes.e2e.helpers.js";
import { addCatMember, addOneCatRecord } from "./testing.js";

interface VomitResponse {
  id: string;
  recordedBy: string;
  recordedAt: string;
  vomitType: string;
  vomitTypeOther: string | null;
  notes: string | null;
}

function call(token: string | null, method: string, path: string, body?: unknown) {
  return app.request(`/api/v1/cat-care${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

describe("cat-care vomit records", () => {
  let owner: Awaited<ReturnType<typeof newCatCarePlayer>>;

  beforeAll(async () => {
    owner = await newCatCarePlayer("vomit-owner");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  afterAll(async () => {
    await cleanupCatCareRoutesAfterAll();
  });

  async function newCat() {
    const res = await call(owner.accessToken, "POST", "/cats", { name: "Vomit Cat" });
    const cat = (await res.json()) as CatResponse;
    return `/cats/${cat.id}/vomit-records`;
  }

  async function create(base: string, body: Record<string, unknown>) {
    const res = await call(owner.accessToken, "POST", base, body);
    expect(res.status).toBe(201);
    return (await res.json()) as VomitResponse;
  }

  async function list(base: string, query = "") {
    const res = await call(owner.accessToken, "GET", `${base}${query}`);
    expect(res.status).toBe(200);
    return (await res.json()) as VomitResponse[];
  }

  it("creates all six types and defaults recordedAt to now", async () => {
    const base = await newCat();
    const before = Date.now();
    for (const vomitType of ["hairball", "food", "liquid", "bile", "bloody", "other"]) {
      await create(base, { vomitType, ...(vomitType === "other" ? { vomitTypeOther: "grass" } : {}) });
    }

    const records = await list(base);
    expect(records.map((record) => record.vomitType).sort()).toEqual(["bile", "bloody", "food", "hairball", "liquid", "other"]);
    for (const record of records) {
      expect(Date.parse(record.recordedAt)).toBeGreaterThanOrEqual(before - 1000);
      expect(Date.parse(record.recordedAt)).toBeLessThanOrEqual(Date.now() + 1000);
    }
  });

  it("rejects a missing or unknown vomitType and inconsistent vomitTypeOther", async () => {
    const base = await newCat();
    const bodies = [
      {},
      { vomitType: "water" },
      { vomitType: "other" },
      { vomitType: "food", vomitTypeOther: "grass" },
    ];
    for (const body of bodies) {
      expect((await call(owner.accessToken, "POST", base, body)).status).toBe(400);
    }

    const food = await create(base, { vomitType: "food" });
    for (const body of [{ vomitType: "water" }, { vomitType: "other" }, { vomitTypeOther: "grass" }, { vomitType: "bile", vomitTypeOther: "grass" }]) {
      expect((await call(owner.accessToken, "PATCH", `${base}/${food.id}`, body)).status).toBe(400);
    }
  });

  it("clears vomitTypeOther when PATCH moves away from other", async () => {
    const base = await newCat();
    const record = await create(base, { vomitType: "other", vomitTypeOther: "grass" });

    const res = await call(owner.accessToken, "PATCH", `${base}/${record.id}`, { vomitType: "hairball", notes: "a lot" });

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ vomitType: "hairball", vomitTypeOther: null, notes: "a lot" });
  });

  it("lists newest first and filters by whole Taipei days", async () => {
    const base = await newCat();
    const times = [
      "2026-06-09T15:59:00.000Z",
      "2026-06-09T16:00:00.000Z",
      "2026-06-10T15:59:00.000Z",
      "2026-06-10T16:00:00.000Z",
    ];
    for (const recordedAt of [times[1], times[3], times[0], times[2]]) await create(base, { vomitType: "food", recordedAt });

    const all = await list(base);
    expect(all.map((record) => new Date(record.recordedAt).toISOString())).toEqual([...times].reverse());
    const day = await list(base, "?from=2026-06-10&to=2026-06-10");
    expect(day.map((record) => new Date(record.recordedAt).toISOString())).toEqual([times[2], times[1]]);
  });

  it("lets another caregiver read but not edit or delete, hides from non-caregivers, requires login and access", async () => {
    const base = await newCat();
    const catId = base.split("/")[2]!;
    const record = await create(base, { vomitType: "food" });
    const member = await newCatCarePlayer("vomit-member");
    await addCatMember(catId, (await verifySessionToken(member.accessToken))!.playerId);

    const seen = await call(member.accessToken, "GET", base);
    expect(((await seen.json()) as VomitResponse[]).map((row) => row.id)).toEqual([record.id]);
    expect((await call(member.accessToken, "PATCH", `${base}/${record.id}`, { notes: "x" })).status).toBe(403);
    expect((await call(member.accessToken, "DELETE", `${base}/${record.id}`)).status).toBe(403);

    const outsider = await newCatCarePlayer("vomit-outsider");
    const requests = (token: string | null) => [
      call(token, "POST", base, { vomitType: "food" }),
      call(token, "GET", base),
      call(token, "PATCH", `${base}/${record.id}`, { notes: "x" }),
      call(token, "DELETE", `${base}/${record.id}`),
    ];
    for (const res of await Promise.all(requests(outsider.accessToken))) expect(res.status).toBe(404);
    for (const res of await Promise.all(requests(null))) expect(res.status).toBe(401);

    const noAccess = await newCatCarePlayer("vomit-no-access");
    await revokeAccess((await verifySessionToken(noAccess.accessToken))!.playerId, "catCare.access");
    for (const res of await Promise.all(requests(noAccess.accessToken))) expect(res.status).toBe(403);
  });

  it("returns 404 for a record of another cat and removes a deleted record", async () => {
    const base = await newCat();
    const other = await newCat();
    const record = await create(base, { vomitType: "food" });

    expect((await call(owner.accessToken, "PATCH", `${other}/${record.id}`, { notes: "x" })).status).toBe(404);
    expect((await call(owner.accessToken, "DELETE", `${other}/${record.id}`)).status).toBe(404);
    expect((await call(owner.accessToken, "DELETE", `${base}/${randomUUID()}`)).status).toBe(404);
    expect((await call(owner.accessToken, "DELETE", `${base}/${record.id}`)).status).toBe(204);
    expect(await list(base)).toEqual([]);
  });

  it("updates only the fields sent by PATCH", async () => {
    const base = await newCat();
    const record = await create(base, { vomitType: "food", notes: "first", recordedAt: "2026-06-10T01:00:00.000Z" });
    const patch = async (body: Record<string, unknown>) => {
      const res = await call(owner.accessToken, "PATCH", `${base}/${record.id}`, body);
      expect(res.status).toBe(200);
      return (await res.json()) as VomitResponse;
    };

    expect(await patch({ notes: "second" })).toMatchObject({ vomitType: "food", notes: "second", recordedAt: record.recordedAt });
    expect(await patch({ vomitType: "other", vomitTypeOther: "grass" })).toMatchObject({ vomitType: "other", vomitTypeOther: "grass", notes: "second" });
    expect(await patch({ vomitTypeOther: "string" })).toMatchObject({ vomitType: "other", vomitTypeOther: "string" });
    const moved = await patch({ recordedAt: "2026-06-11T02:00:00.000Z" });
    expect(new Date(moved.recordedAt).toISOString()).toBe("2026-06-11T02:00:00.000Z");
    expect(await list(base)).toEqual([moved]);
  });

  it("returns 404 on all four routes for a cat that does not exist", async () => {
    const base = `/cats/${randomUUID()}/vomit-records`;
    const statuses = await Promise.all([
      call(owner.accessToken, "POST", base, { vomitType: "food" }),
      call(owner.accessToken, "GET", base),
      call(owner.accessToken, "PATCH", `${base}/${randomUUID()}`, { notes: "x" }),
      call(owner.accessToken, "DELETE", `${base}/${randomUUID()}`),
    ]);
    expect(statuses.map((res) => res.status)).toEqual([404, 404, 404, 404]);
  });

  it("enforces foreign keys on cat_id and recorded_by in the database", async () => {
    const catId = (await newCat()).split("/")[2]!;
    const playerId = (await verifySessionToken(owner.accessToken))!.playerId;

    await expect(addOneCatRecord("vomit", randomUUID(), playerId)).rejects.toMatchObject({ cause: { constraint: "vomit_records_cat_id_cats_id_fk" } });
    await expect(addOneCatRecord("vomit", catId, randomUUID())).rejects.toMatchObject({ cause: { constraint: "vomit_records_recorded_by_players_id_fk" } });
  });
});
