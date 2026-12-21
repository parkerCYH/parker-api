import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import app from "../../app.js";
import {
  CAT_CARE_REFERER,
  AUTHORIZED_PROFILE,
  loginPlayer,
  CatResponse,
  cleanupCatCareRoutesAfterEach,
  cleanupCatCareRoutesAfterAll,
} from "./routes.e2e.helpers.js";

const BEFORE_DAY = "2026-12-20T23:59:00+08:00";
const DAY_START = "2026-12-21T00:00:00+08:00";
const DAY_MORNING = "2026-12-21T07:00:00+08:00";
const DAY_END = "2026-12-21T23:59:00+08:00";
const AFTER_DAY = "2026-12-22T00:00:00+08:00";
const ALL_TIMES = [BEFORE_DAY, DAY_START, DAY_MORNING, DAY_END, AFTER_DAY];

const LISTS = [
  {
    path: "bowel-movements",
    timeField: "recordedAt",
    body: {},
  },
  {
    path: "weight-records",
    timeField: "measuredAt",
    body: { weightGrams: 4200, method: "catScale" },
  },
  {
    path: "fluid-injections",
    timeField: "injectedAt",
    body: { site: "nape", volumeMl: 100, fluidType: "lactatedRingers" },
  },
  {
    path: "bloodwork-records",
    timeField: "recordedAt",
    body: { glu: 100 },
  },
];

describe("cat-care history date range", () => {
  let token: string;
  beforeAll(async () => {
    const owner = await loginPlayer(AUTHORIZED_PROFILE, CAT_CARE_REFERER, "catCare.access");
    token = owner.accessToken;
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await cleanupCatCareRoutesAfterEach();
  });

  afterAll(async () => {
    await cleanupCatCareRoutesAfterAll();
  });

  function post(url: string, body: object) {
    return app.request(url, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
  }

  describe.each(LISTS)("$path", ({ path, timeField, body }) => {
    async function seed(): Promise<string> {
      const catRes = await post("/api/v1/cat-care/cats", { name: `Date Range ${path}` });
      const cat = (await catRes.json()) as CatResponse;
      const url = `/api/v1/cat-care/cats/${cat.id}/${path}`;
      for (const time of ALL_TIMES) {
        const res = await post(url, { ...body, [timeField]: new Date(time).toISOString() });
        expect(res.ok).toBe(true);
      }
      return url;
    }

    async function listTimes(url: string): Promise<number[]> {
      const res = await app.request(url, { headers: { authorization: `Bearer ${token}` } });
      expect(res.status).toBe(200);
      const records = (await res.json()) as Record<string, string>[];
      return records.map((record) => Date.parse(record[timeField])).sort((a, b) => a - b);
    }

    const epochs = (times: string[]) => times.map((time) => Date.parse(time));

    it("treats from and to as whole Taipei days", async () => {
      const url = await seed();

      expect(await listTimes(`${url}?from=2026-12-21&to=2026-12-21`)).toEqual(
        epochs([DAY_START, DAY_MORNING, DAY_END]),
      );
      expect(await listTimes(`${url}?from=2026-12-21`)).toEqual(
        epochs([DAY_START, DAY_MORNING, DAY_END, AFTER_DAY]),
      );
      expect(await listTimes(`${url}?to=2026-12-21`)).toEqual(
        epochs([BEFORE_DAY, DAY_START, DAY_MORNING, DAY_END]),
      );
      expect(await listTimes(url)).toEqual(epochs(ALL_TIMES));
    });
  });
});
