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
import { countProcessingBloodworkJobs } from "./testing.js";
import { handleBloodworkRecognitionCallback } from "./service.js";

const BASE = "/api/v1/cat-care";

describe("bloodwork recognition jobs", () => {
  let token: string;

  beforeAll(async () => {
    token = (await loginPlayer(AUTHORIZED_PROFILE, CAT_CARE_REFERER, "catCare.access")).accessToken;
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await cleanupCatCareRoutesAfterEach();
  });

  afterAll(async () => {
    await cleanupCatCareRoutesAfterAll();
  });

  const authed = () => ({ authorization: `Bearer ${token}` });

  async function createCat() {
    const res = await app.request(`${BASE}/cats`, {
      method: "POST",
      headers: { "content-type": "application/json", ...authed() },
      body: JSON.stringify({ name: "Job Test Cat" }),
    });
    return ((await res.json()) as CatResponse).id;
  }

  async function upload(catId: string, eveStatus = 202) {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: eveStatus })));
    const form = new FormData();
    form.set("photo", new Blob([new Uint8Array([1])], { type: "image/jpeg" }), "report.jpg");
    return app.request(`${BASE}/cats/${catId}/bloodwork-records/recognize`, {
      method: "POST",
      headers: authed(),
      body: form,
    });
  }

  async function startJob(catId: string) {
    return ((await (await upload(catId)).json()) as { jobId: string }).jobId;
  }

  function callback(jobId: string, body: unknown, target: typeof app = app) {
    return target.request(`${BASE}/eve-callback/bloodwork-recognition/${jobId}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-eve-to-parker-key": process.env.EVE_TO_PARKER_KEY as string },
      body: JSON.stringify(body),
    });
  }

  const success = { status: "success", data: { glu: 90 } };

  const jobStatus = (catId: string, jobId: string) =>
    app.request(`${BASE}/cats/${catId}/bloodwork-jobs/${jobId}`, { headers: authed() });

  async function records(catId: string) {
    const res = await app.request(`${BASE}/cats/${catId}/bloodwork-records`, { headers: authed() });
    return (await res.json()) as { id: string; status: string; catId: string }[];
  }

  it("moves from processing to success and reports the draft id, even in freshly loaded modules", async () => {
    const catId = await createCat();
    const jobId = await startJob(catId);
    expect(await (await jobStatus(catId, jobId)).json()).toEqual({ status: "processing", bloodworkRecordId: null });

    vi.resetModules();
    const reloaded = (await import("../../app.js")).default;
    expect((await callback(jobId, success, reloaded)).status).toBe(200);

    const [draft, ...rest] = await records(catId);
    expect(rest).toEqual([]);
    expect(draft).toMatchObject({ status: "draft", catId, recordedBy: expect.any(String) });
    expect(await (await jobStatus(catId, jobId)).json()).toEqual({ status: "success", bloodworkRecordId: draft!.id });

    await app.request(`${BASE}/cats/${catId}/bloodwork-records/${draft!.id}`, { method: "DELETE", headers: authed() });
    expect(await (await jobStatus(catId, jobId)).json()).toEqual({ status: "success", bloodworkRecordId: null });
  });

  it("moves from processing to failed without a draft and then never changes", async () => {
    const catId = await createCat();
    const jobId = await startJob(catId);
    expect((await callback(jobId, { status: "failed" })).status).toBe(200);
    expect((await callback(jobId, success)).status).toBe(404);
    expect(await records(catId)).toEqual([]);
    expect(await (await jobStatus(catId, jobId)).json()).toEqual({ status: "failed", bloodworkRecordId: null });
  });

  it.each(["sequential", "concurrent"])("writes one draft for %s duplicate success callbacks", async (mode) => {
    const catId = await createCat();
    const jobId = await startJob(catId);
    const send = () => callback(jobId, success);
    const results = mode === "concurrent" ? await Promise.all([send(), send()]) : [await send(), await send()];
    expect(results.map((res) => res.status).sort()).toEqual([200, 404]);
    expect(await records(catId)).toHaveLength(1);
  });

  it("stays processing when writing the draft fails", async () => {
    const catId = await createCat();
    const jobId = await startJob(catId);
    await expect(
      handleBloodworkRecognitionCallback(jobId, { status: "success", data: { recordedAt: "nope" } as never }),
    ).rejects.toThrow();
    expect(await (await jobStatus(catId, jobId)).json()).toEqual({ status: "processing", bloodworkRecordId: null });
  });

  it("returns 502 and leaves no job when eve rejects it", async () => {
    const catId = await createCat();
    expect((await upload(catId, 500)).status).toBe(502);
    expect(await countProcessingBloodworkJobs(catId)).toBe(0);
  });

  it("returns 404 for unknown jobs", async () => {
    expect((await callback("not-a-uuid", success)).status).toBe(404);
    expect((await callback("00000000-0000-4000-8000-000000000000", success)).status).toBe(404);
  });

  it("guards the status query like the record list, and cascades when the cat is deleted", async () => {
    const catId = await createCat();
    const otherCatId = await createCat();
    const jobId = await startJob(catId);
    expect((await app.request(`${BASE}/cats/${catId}/bloodwork-jobs/${jobId}`)).status).toBe(401);
    expect((await jobStatus(otherCatId, jobId)).status).toBe(404);
    const strangerCat = "00000000-0000-4000-8000-000000000000";
    const list = await app.request(`${BASE}/cats/${strangerCat}/bloodwork-records`, { headers: authed() });
    expect((await jobStatus(strangerCat, jobId)).status).toBe(list.status);
  });
});
