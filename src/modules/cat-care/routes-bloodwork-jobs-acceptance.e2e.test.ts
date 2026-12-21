import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import app from "../../app.js";
import { findPlayerRowsByEmail } from "../auth/testing.js";
import {
  CAT_CARE_REFERER,
  AUTHORIZED_PROFILE,
  loginPlayer,
  newCatCarePlayer,
  CatResponse,
  cleanupCatCareRoutesAfterEach,
  cleanupCatCareRoutesAfterAll,
} from "./routes.e2e.helpers.js";
import {
  addCatMember,
  ageBloodworkJob,
  cleanupCatCareRows,
  countProcessingBloodworkJobs,
  createBloodworkJob,
  findBloodworkJob,
  listBloodworkJobColumns,
} from "./testing.js";

const BASE = "/api/v1/cat-care";

describe("bloodwork recognition jobs acceptance", () => {
  let token: string;
  const createdCatIds: string[] = [];

  beforeAll(async () => {
    token = (await loginPlayer(AUTHORIZED_PROFILE, CAT_CARE_REFERER, "catCare.access")).accessToken;
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await cleanupCatCareRows({ catIds: createdCatIds.splice(0), playerIds: [] });
    await cleanupCatCareRoutesAfterEach();
  });

  afterAll(async () => {
    await cleanupCatCareRoutesAfterAll();
  });

  const bearer = (accessToken: string) => ({ authorization: `Bearer ${accessToken}` });

  async function createCat() {
    const res = await app.request(`${BASE}/cats`, {
      method: "POST",
      headers: { "content-type": "application/json", ...bearer(token) },
      body: JSON.stringify({ name: "Job Acceptance Cat" }),
    });
    const { id } = (await res.json()) as CatResponse;
    createdCatIds.push(id);
    return id;
  }

  function upload(catId: string, accessToken: string = token) {
    const form = new FormData();
    form.set("photo", new Blob([new Uint8Array([1])], { type: "image/jpeg" }), "report.jpg");
    return app.request(`${BASE}/cats/${catId}/bloodwork-records/recognize`, {
      method: "POST",
      headers: bearer(accessToken),
      body: form,
    });
  }

  async function startJob(catId: string, accessToken: string = token) {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 202 })));
    const res = await upload(catId, accessToken);
    vi.unstubAllGlobals();
    expect(res.status).toBe(202);
    return ((await res.json()) as { jobId: string }).jobId;
  }

  async function newPlayer(label: string) {
    const player = await newCatCarePlayer(label);
    const [row] = await findPlayerRowsByEmail(player.profile.email);
    return { accessToken: player.accessToken, playerId: row!.id };
  }

  const succeed = (jobId: string) =>
    app.request(`${BASE}/eve-callback/bloodwork-recognition/${jobId}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-eve-to-parker-key": process.env.EVE_TO_PARKER_KEY as string },
      body: JSON.stringify({ status: "success", data: { glu: 90 } }),
    });

  async function records(catId: string) {
    const res = await app.request(`${BASE}/cats/${catId}/bloodwork-records`, { headers: bearer(token) });
    return (await res.json()) as { id: string; status: string; catId: string; recordedBy: string }[];
  }

  it("records the uploading member, not the cat creator, on the job and the draft", async () => {
    const catId = await createCat();
    const uploader = await newPlayer("job-uploader");
    await addCatMember(catId, uploader.playerId);
    const jobId = await startJob(catId, uploader.accessToken);

    expect((await succeed(jobId)).status).toBe(200);

    const [draft] = await records(catId);
    expect(draft).toMatchObject({ catId, status: "draft", recordedBy: uploader.playerId });
    expect(await findBloodworkJob(jobId)).toMatchObject({
      catId,
      requestedBy: uploader.playerId,
      status: "success",
      bloodworkRecordId: draft!.id,
    });
  });

  it("rejects a non-member of an existing cat with the same status as the record list", async () => {
    const catId = await createCat();
    const jobId = await startJob(catId);
    const outsider = await newPlayer("job-outsider");
    const headers = bearer(outsider.accessToken);

    const list = await app.request(`${BASE}/cats/${catId}/bloodwork-records`, { headers });
    const status = await app.request(`${BASE}/cats/${catId}/bloodwork-jobs/${jobId}`, { headers });

    expect(list.status).toBe(404);
    expect(status.status).toBe(list.status);
  });

  it("removes the jobs of a deleted cat and keeps the jobs of another cat", async () => {
    const catId = await createCat();
    const survivingCatId = await createCat();
    const doomedJob = await startJob(catId);
    const finishedJob = await startJob(catId);
    expect((await succeed(finishedJob)).status).toBe(200);
    const survivingJob = await startJob(survivingCatId);

    await cleanupCatCareRows({ catIds: [catId], playerIds: [] });

    expect(await findBloodworkJob(doomedJob)).toBeUndefined();
    expect(await findBloodworkJob(finishedJob)).toBeUndefined();
    expect(await findBloodworkJob(survivingJob)).toBeDefined();
  });

  it("returns 502 and leaves no processing job when eve cannot be reached", async () => {
    const catId = await createCat();
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new Error("connect ECONNREFUSED"))));
    expect((await upload(catId)).status).toBe(502);
    expect(await countProcessingBloodworkJobs(catId)).toBe(0);
  });

  it("still writes the draft when the success callback arrives after more than 90 seconds", async () => {
    const catId = await createCat();
    const jobId = await createBloodworkJob(catId, (await newPlayer("job-late")).playerId);
    await ageBloodworkJob(jobId, 60 * 60 * 1000);

    expect((await succeed(jobId)).status).toBe(200);
    expect(await records(catId)).toHaveLength(1);
  });

  it("stores no photo column on the job table", async () => {
    expect(await listBloodworkJobColumns()).toEqual([
      "bloodwork_record_id",
      "cat_id",
      "created_at",
      "id",
      "requested_by",
      "status",
      "updated_at",
    ]);
  });
});
