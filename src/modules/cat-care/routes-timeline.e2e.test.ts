import { afterAll, beforeAll, describe, expect, it } from "vitest";
import app from "../../app.js";
import { revokeAccess, verifySessionToken } from "../auth/index.js";
import { CatResponse, newCatCarePlayer, cleanupCatCareRoutesAfterAll } from "./routes.e2e.helpers.js";
import { countDatabaseQueries, createDraftBloodworkRecord } from "./testing.js";

interface TimelineResponse {
  items: Array<Record<string, unknown> & { id: string; type: string; occurredAt: string }>;
  previousDate: string | null;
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

describe("cat-care timeline", () => {
  let owner: Awaited<ReturnType<typeof newCatCarePlayer>>;

  beforeAll(async () => {
    owner = await newCatCarePlayer("timeline-owner");
  });

  afterAll(async () => {
    await cleanupCatCareRoutesAfterAll();
  });

  async function newCat(token = owner.accessToken) {
    const res = await call(token, "POST", "/cats", { name: "Timeline Cat" });
    return `/cats/${((await res.json()) as CatResponse).id}`;
  }

  async function create(cat: string, resource: string, body: Record<string, unknown>) {
    const res = await call(owner.accessToken, "POST", `${cat}/${resource}`, body);
    expect(res.status).toBe(201);
    return ((await res.json()) as { id: string }).id;
  }

  const weigh = (cat: string, measuredAt: string) =>
    create(cat, "weight-records", { measuredAt, weightGrams: 4200, method: "catScale" });

  async function timeline(cat: string, from: string, to: string) {
    const res = await call(owner.accessToken, "GET", `${cat}/timeline?from=${from}&to=${to}`);
    expect(res.status).toBe(200);
    return (await res.json()) as TimelineResponse;
  }

  it("merges five record types newest first with only summary fields", async () => {
    const cat = await newCat();
    const bowel = await create(cat, "bowel-movements", {
      recordedAt: "2026-03-01T01:00:00.000Z",
      stoolType: "soft",
      isAbnormal: true,
      notes: "secret",
    });
    const vomit = await create(cat, "vomit-records", {
      recordedAt: "2026-03-05T01:00:00.000Z",
      vomitType: "other",
      vomitTypeOther: "grass",
      notes: "secret",
    });
    const fluid = await create(cat, "fluid-injections", {
      injectedAt: "2026-03-02T01:00:00.000Z",
      site: "other",
      siteOther: "back",
      volumeMl: 100,
      fluidType: "normalSaline",
      notes: "secret",
    });
    const weight = await weigh(cat, "2026-03-04T01:00:00.000Z");
    const bloodwork = await create(cat, "bloodwork-records", { recordedAt: "2026-03-03T01:00:00.000Z", glu: 90 });

    const body = await timeline(cat, "2026-03-01", "2026-03-31");

    expect(body.items).toEqual([
      { id: vomit, type: "vomit", occurredAt: "2026-03-05T01:00:00.000Z", vomitType: "other", vomitTypeOther: "grass" },
      { id: weight, type: "weight", occurredAt: "2026-03-04T01:00:00.000Z", weightGrams: 4200, method: "catScale" },
      { id: bloodwork, type: "bloodwork", occurredAt: "2026-03-03T01:00:00.000Z", status: "confirmed" },
      { id: fluid, type: "fluid", occurredAt: "2026-03-02T01:00:00.000Z", site: "other", siteOther: "back", volumeMl: 100 },
      { id: bowel, type: "bowel", occurredAt: "2026-03-01T01:00:00.000Z", stoolType: "soft", isAbnormal: true },
    ]);
  });

  it("includes draft bloodwork with its status", async () => {
    const cat = await newCat();
    const catId = cat.split("/")[2]!;
    const confirmed = await create(cat, "bloodwork-records", { recordedAt: "2026-03-01T01:00:00.000Z", glu: 90 });
    const session = await verifySessionToken(owner.accessToken);
    await createDraftBloodworkRecord(catId, session!.playerId, { recordedAt: "2026-03-02T01:00:00.000Z" });

    const body = await timeline(cat, "2026-03-01", "2026-03-31");

    expect(body.items.map((item) => item.status)).toEqual(["draft", "confirmed"]);
    expect(body.items[1]!.id).toBe(confirmed);
  });

  it("uses inclusive Taipei day boundaries", async () => {
    const cat = await newCat();
    await weigh(cat, "2026-03-09T15:59:59.000Z");
    const first = await weigh(cat, "2026-03-09T16:00:00.000Z");
    const last = await weigh(cat, "2026-03-11T15:59:00.000Z");
    await weigh(cat, "2026-03-11T16:00:00.000Z");

    const body = await timeline(cat, "2026-03-10", "2026-03-11");

    expect(body.items.map((item) => item.id)).toEqual([last, first]);
    expect(body.previousDate).toBe("2026-03-09");
  });

  it("points previousDate at the latest older record, across gaps, or null", async () => {
    const cat = await newCat();
    expect(await timeline(cat, "2026-03-01", "2026-03-31")).toEqual({ items: [], previousDate: null });

    await create(cat, "vomit-records", { recordedAt: "2025-09-14T16:30:00.000Z", vomitType: "food" });
    expect((await timeline(cat, "2026-03-01", "2026-03-31")).previousDate).toBe("2025-09-15");
    expect((await timeline(cat, "2025-09-01", "2025-09-30")).previousDate).toBeNull();

    await create(cat, "bowel-movements", { recordedAt: "2026-02-28T04:00:00.000Z" });
    expect((await timeline(cat, "2026-03-01", "2026-03-31")).previousDate).toBe("2026-02-28");
  });

  it("rejects invalid ranges and accepts exactly 366 days", async () => {
    const cat = await newCat();
    const queries = [
      "to=2026-03-01",
      "from=2026-03-01",
      "from=2026-3-1&to=2026-03-02",
      "from=2026-02-30&to=2026-03-02",
      "from=2026-03-02&to=2026-03-01",
      "from=2025-01-01&to=2026-01-02",
    ];
    for (const query of queries) {
      const res = await call(owner.accessToken, "GET", `${cat}/timeline?${query}`);
      expect(res.status, query).toBe(400);
    }
    await timeline(cat, "2025-01-01", "2026-01-01");
  });

  it("guards access and isolates cats", async () => {
    const cat = await newCat();
    const otherCat = await newCat();
    await weigh(otherCat, "2026-03-01T01:00:00.000Z");
    await weigh(otherCat, "2026-01-01T01:00:00.000Z");
    expect(await timeline(cat, "2026-03-01", "2026-03-31")).toEqual({ items: [], previousDate: null });

    const path = `${cat}/timeline?from=2026-03-01&to=2026-03-31`;
    expect((await call(null, "GET", path)).status).toBe(401);
    const stranger = await newCatCarePlayer("timeline-stranger");
    expect((await call(stranger.accessToken, "GET", path)).status).toBe(404);
    const session = await verifySessionToken(stranger.accessToken);
    await revokeAccess(session!.playerId, "catCare.access");
    expect((await call(stranger.accessToken, "GET", path)).status).toBe(403);
  });

  it("queries the database a fixed number of times regardless of record count", async () => {
    const cat = await newCat();
    const countQueries = () => countDatabaseQueries(() => timeline(cat, "2026-03-01", "2026-03-31"));

    const empty = await countQueries();
    for (let day = 10; day < 20; day += 1) await weigh(cat, `2026-03-${day}T01:00:00.000Z`);

    expect(empty).toBeGreaterThan(0);
    expect(await countQueries()).toBe(empty);
  });
});
