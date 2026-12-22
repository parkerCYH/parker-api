import { afterAll, beforeAll, describe, expect, it } from "vitest";
import app from "../../app.js";
import { revokeAccess, verifySessionToken } from "../auth/index.js";
import { CatResponse, newCatCarePlayer, cleanupCatCareRoutesAfterAll } from "./routes.e2e.helpers.js";
import { countDatabaseQueries, createDraftBloodworkRecord, listCatCareIndexes } from "./testing.js";

interface TimelineDocument {
  paths: Record<
    string,
    {
      get: {
        responses: Record<
          string,
          {
            content: Record<
              string,
              { schema: { properties: { items: { items: { oneOf: { $ref: string }[]; discriminator: { propertyName: string } } } } } }
            >;
          }
        >;
      };
    }
  >;
  components: { schemas: Record<string, { properties: Record<string, { enum?: string[] }>; required: string[] }> };
}

interface TimelineResponse {
  items: { id: string; type: string; occurredAt: string }[];
  previousDate: string | null;
}

const TYPES = {
  bowel: { resource: "bowel-movements", timeField: "recordedAt", extra: {} },
  vomit: { resource: "vomit-records", timeField: "recordedAt", extra: { vomitType: "food" } },
  fluid: {
    resource: "fluid-injections",
    timeField: "injectedAt",
    extra: { site: "other", siteOther: "back", volumeMl: 100, fluidType: "normalSaline" },
  },
  weight: { resource: "weight-records", timeField: "measuredAt", extra: { weightGrams: 4200, method: "catScale" } },
  bloodwork: { resource: "bloodwork-records", timeField: "recordedAt", extra: { glu: 90 } },
} as const;

type RecordType = keyof typeof TYPES;
const TYPE_NAMES = Object.keys(TYPES) as RecordType[];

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

describe("cat-care timeline acceptance", () => {
  let owner: Awaited<ReturnType<typeof newCatCarePlayer>>;

  beforeAll(async () => {
    owner = await newCatCarePlayer("timeline-acceptance-owner");
  });

  afterAll(async () => {
    await cleanupCatCareRoutesAfterAll();
  });

  async function newCat() {
    const res = await call(owner.accessToken, "POST", "/cats", { name: "Acceptance Cat" });
    return `/cats/${((await res.json()) as CatResponse).id}`;
  }

  async function add(cat: string, type: RecordType, at: string) {
    const { resource, timeField, extra } = TYPES[type];
    const res = await call(owner.accessToken, "POST", `${cat}/${resource}`, { ...extra, [timeField]: at });
    expect(res.status).toBe(201);
    return ((await res.json()) as { id: string }).id;
  }

  async function timeline(cat: string, from: string, to: string) {
    const res = await call(owner.accessToken, "GET", `${cat}/timeline?from=${from}&to=${to}`);
    expect(res.status).toBe(200);
    return (await res.json()) as TimelineResponse;
  }

  it("has a cat id and occurrence time index on all five record tables", async () => {
    const definitions = new Map((await listCatCareIndexes()).map((row) => [row.indexname, row.indexdef]));
    const expected = [
      ["bowel_movements", "recorded_at"],
      ["vomit_records", "recorded_at"],
      ["fluid_injections", "injected_at"],
      ["weight_records", "measured_at"],
      ["bloodwork_records", "recorded_at"],
    ];
    for (const [table, column] of expected) {
      expect(definitions.get(`${table}_cat_id_${column}_idx`)).toContain(
        `ON cat_care.${table} USING btree (cat_id, ${column})`,
      );
    }
  });

  it.each(TYPE_NAMES)("applies inclusive Taipei day boundaries to %s records", async (type) => {
    const cat = await newCat();
    await add(cat, type, "2026-03-09T15:59:59.999Z");
    const first = await add(cat, type, "2026-03-09T16:00:00.000Z");
    const last = await add(cat, type, "2026-03-11T15:59:59.999Z");
    await add(cat, type, "2026-03-11T16:00:00.000Z");

    const body = await timeline(cat, "2026-03-10", "2026-03-11");

    expect(body.items.map((item) => item.id)).toEqual([last, first]);
    expect(body.previousDate).toBe("2026-03-09");
  });

  it.each(TYPE_NAMES)("finds previousDate from a %s record alone", async (type) => {
    const cat = await newCat();
    await add(cat, type, "2025-11-20T03:00:00.000Z");

    expect(await timeline(cat, "2026-03-01", "2026-03-31")).toEqual({ items: [], previousDate: "2025-11-20" });
  });

  it("picks the latest older record across all five types", async () => {
    const cat = await newCat();
    for (const [index, type] of [...TYPE_NAMES, ...[...TYPE_NAMES].reverse()].entries()) {
      const day = String(index + 1).padStart(2, "0");
      await add(cat, type, `2026-01-${day}T03:00:00.000Z`);
      expect((await timeline(cat, "2026-03-01", "2026-03-31")).previousDate).toBe(`2026-01-${day}`);
    }
  });

  it("publishes a distinct OpenAPI schema for each type", async () => {
    const res = await app.request("/openapi.json");
    const document = (await res.json()) as TimelineDocument;
    const items = document.paths["/api/v1/cat-care/cats/{catId}/timeline"]!.get.responses["200"]!.content[
      "application/json"
    ]!.schema.properties.items.items;

    expect(items.discriminator.propertyName).toBe("type");
    const variants = items.oneOf.map(({ $ref }) => {
      const schema = document.components.schemas[$ref.split("/").pop()!]!;
      expect([...schema.required].sort()).toEqual(Object.keys(schema.properties).sort());
      return [schema.properties.type!.enum![0], Object.keys(schema.properties).sort()];
    });
    const base = ["id", "occurredAt", "type"];
    expect(Object.fromEntries(variants)).toEqual({
      bowel: [...base, "stoolType", "isAbnormal"].sort(),
      vomit: [...base, "vomitType", "vomitTypeOther"].sort(),
      fluid: [...base, "site", "siteOther", "volumeMl"].sort(),
      weight: [...base, "weightGrams", "method"].sort(),
      bloodwork: [...base, "status"].sort(),
    });
  });

  it("answers access errors exactly like the vomit record list", async () => {
    const cat = await newCat();
    const stranger = await newCatCarePlayer("timeline-acceptance-stranger");
    const compare = async (token: string | null, target: string, status: number) => {
      const merged = await call(token, "GET", `${target}/timeline?from=2026-03-01&to=2026-03-31`);
      const list = await call(token, "GET", `${target}/vomit-records`);
      expect([merged.status, list.status]).toEqual([status, status]);
      expect(await merged.json()).toEqual(await list.json());
    };

    await compare(null, cat, 401);
    await compare("not-a-token", cat, 401);
    await compare(stranger.accessToken, cat, 404);
    await compare(owner.accessToken, "/cats/00000000-0000-4000-8000-000000000000", 404);
    const session = await verifySessionToken(stranger.accessToken);
    await revokeAccess(session!.playerId, "catCare.access");
    await compare(stranger.accessToken, cat, 403);
  });

  it("keeps the query count fixed when every type has many records", async () => {
    const cat = await newCat();
    const catId = cat.split("/")[2]!;
    const session = await verifySessionToken(owner.accessToken);
    const countQueries = () => countDatabaseQueries(() => timeline(cat, "2026-03-01", "2026-03-31"));
    const empty = await countQueries();

    for (let day = 10; day < 20; day += 1) {
      for (const type of TYPE_NAMES) await add(cat, type, `2026-03-${day}T01:00:00.000Z`);
      for (const type of TYPE_NAMES) await add(cat, type, `2026-01-${day}T01:00:00.000Z`);
      await createDraftBloodworkRecord(catId, session!.playerId, { recordedAt: `2026-03-${day}T02:00:00.000Z` });
    }

    expect((await timeline(cat, "2026-03-01", "2026-03-31")).items).toHaveLength(60);
    expect(await countQueries()).toBe(empty);
  });

  it.runIf(process.env.TIMELINE_BENCH === "1")(
    "measures one year of 1,100 records against the five list APIs",
    async () => {
      const cat = await newCat();
      const start = Date.parse("2025-01-01T00:00:00.000Z");
      for (let index = 0; index < 220; index += 1) {
        const at = new Date(start + index * 39 * 60 * 60 * 1000).toISOString();
        await Promise.all(TYPE_NAMES.map((type) => add(cat, type, at)));
      }
      const range = "from=2025-01-01&to=2025-12-31";
      const list = async (type: RecordType) => {
        const res = await call(owner.accessToken, "GET", `${cat}/${TYPES[type].resource}?${range}`);
        expect(res.status).toBe(200);
        return ((await res.json()) as unknown[]).length;
      };
      const median = async (run: () => Promise<unknown>) => {
        const times: number[] = [];
        for (let round = 0; round < 20; round += 1) {
          const began = performance.now();
          await run();
          times.push(performance.now() - began);
        }
        times.sort((a, b) => a - b);
        return ((times[9]! + times[10]!) / 2).toFixed(1);
      };

      expect((await timeline(cat, "2025-01-01", "2025-12-31")).items).toHaveLength(1100);
      expect(await Promise.all(TYPE_NAMES.map(list))).toEqual([220, 220, 220, 220, 220]);

      const merged = await median(() => timeline(cat, "2025-01-01", "2025-12-31"));
      const sequential = await median(async () => {
        for (const type of TYPE_NAMES) await list(type);
      });
      const parallel = await median(() => Promise.all(TYPE_NAMES.map(list)));
      process.stdout.write(
        `BENCH records=1100 timeline=${merged}ms lists_sequential=${sequential}ms lists_parallel=${parallel}ms\n`,
      );
    },
    180_000,
  );
});
