import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import app from "../../app.js";
import {
  CAT_CARE_REFERER,
  AUTHORIZED_PROFILE,
  loginPlayer,
  CatResponse,
  newCatCarePlayer,
  cleanupCatCareRoutesData,
} from "./routes.e2e.helpers.js";

describe("cat-care routes", () => {
  let authorizedToken: string;
  beforeAll(async () => {
    const owner = await loginPlayer(AUTHORIZED_PROFILE, CAT_CARE_REFERER, "catCare.access");
    authorizedToken = owner.accessToken;
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await cleanupCatCareRoutesData({ includeShared: false });
  });

  afterAll(async () => {
    await cleanupCatCareRoutesData({ includeShared: true });
  });

  it("records and lists bowel movements for a cat", async () => {
    const createRes = await app.request("/api/v1/cat-care/cats", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${authorizedToken}`,
      },
      body: JSON.stringify({ name: "Bowel Test Cat" }),
    });
    const cat = (await createRes.json()) as CatResponse;

    const recordRes = await app.request(`/api/v1/cat-care/cats/${cat.id}/bowel-movements`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${authorizedToken}`,
      },
      body: JSON.stringify({ stoolType: "normal", isAbnormal: false }),
    });
    expect(recordRes.status).toBe(201);

    const listRes = await app.request(`/api/v1/cat-care/cats/${cat.id}/bowel-movements`, {
      headers: { authorization: `Bearer ${authorizedToken}` },
    });
    expect(listRes.status).toBe(200);
    const records = (await listRes.json()) as unknown[];
    expect(records.length).toBeGreaterThanOrEqual(1);
  });

  it("records and lists weight measurements for a cat, with history", async () => {
    const createRes = await app.request("/api/v1/cat-care/cats", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${authorizedToken}`,
      },
      body: JSON.stringify({ name: "Weight Test Cat" }),
    });
    const cat = (await createRes.json()) as CatResponse;

    for (const weightGrams of [4200, 4150]) {
      const res = await app.request(`/api/v1/cat-care/cats/${cat.id}/weight-records`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${authorizedToken}`,
        },
        body: JSON.stringify({ weightGrams }),
      });
      expect(res.status).toBe(201);
    }

    const listRes = await app.request(`/api/v1/cat-care/cats/${cat.id}/weight-records`, {
      headers: { authorization: `Bearer ${authorizedToken}` },
    });
    expect(listRes.status).toBe(200);
    const records = (await listRes.json()) as Array<{ weightGrams: number }>;
    expect(records.length).toBeGreaterThanOrEqual(2);
  });

  it("lets only the recording Player edit a bowel movement (ticket #23)", async () => {
    const createRes = await app.request("/api/v1/cat-care/cats", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${authorizedToken}`,
      },
      body: JSON.stringify({ name: "Bowel Edit Test Cat" }),
    });
    const cat = (await createRes.json()) as CatResponse;

    const recordRes = await app.request(`/api/v1/cat-care/cats/${cat.id}/bowel-movements`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${authorizedToken}`,
      },
      body: JSON.stringify({ stoolType: "normal", isAbnormal: false }),
    });
    const record = (await recordRes.json()) as { id: string };

    const editRes = await app.request(
      `/api/v1/cat-care/cats/${cat.id}/bowel-movements/${record.id}`,
      {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${authorizedToken}`,
        },
        body: JSON.stringify({ isAbnormal: true, notes: "corrected" }),
      },
    );
    expect(editRes.status).toBe(200);
    const updated = (await editRes.json()) as { isAbnormal: boolean; notes?: string | null };
    expect(updated.isAbnormal).toBe(true);
    expect(updated.notes).toBe("corrected");

    // 另一個有 catCare.access 但不是 recorded_by 本人的 Player 不能編輯
    const otherProfile = {
      sub: `google-other-${randomUUID()}`,
      email: `other-${randomUUID()}@example.com`,
      name: "Other Player",
      picture: "https://example.com/avatar.png",
    };
    const other = await loginPlayer(otherProfile, CAT_CARE_REFERER, "catCare.access");

    const forbiddenRes = await app.request(
      `/api/v1/cat-care/cats/${cat.id}/bowel-movements/${record.id}`,
      {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${other.accessToken}`,
        },
        body: JSON.stringify({ notes: "not mine to edit" }),
      },
    );
    expect(forbiddenRes.status).toBe(403);
  });

  it("lets only the measuring Player edit a weight record (ticket #23)", async () => {
    const createRes = await app.request("/api/v1/cat-care/cats", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${authorizedToken}`,
      },
      body: JSON.stringify({ name: "Weight Edit Test Cat" }),
    });
    const cat = (await createRes.json()) as CatResponse;

    const recordRes = await app.request(`/api/v1/cat-care/cats/${cat.id}/weight-records`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${authorizedToken}`,
      },
      body: JSON.stringify({ weightGrams: 4300 }),
    });
    const record = (await recordRes.json()) as { id: string };

    const editRes = await app.request(
      `/api/v1/cat-care/cats/${cat.id}/weight-records/${record.id}`,
      {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${authorizedToken}`,
        },
        body: JSON.stringify({ weightGrams: 4280 }),
      },
    );
    expect(editRes.status).toBe(200);
    const updated = (await editRes.json()) as { weightGrams: number };
    expect(updated.weightGrams).toBe(4280);

    const otherProfile = {
      sub: `google-other-${randomUUID()}`,
      email: `other-${randomUUID()}@example.com`,
      name: "Other Player",
      picture: "https://example.com/avatar.png",
    };
    const other = await loginPlayer(otherProfile, CAT_CARE_REFERER, "catCare.access");

    const forbiddenRes = await app.request(
      `/api/v1/cat-care/cats/${cat.id}/weight-records/${record.id}`,
      {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${other.accessToken}`,
        },
        body: JSON.stringify({ weightGrams: 1 }),
      },
    );
    expect(forbiddenRes.status).toBe(403);
  });

  it("filters bowel-movement and weight-record history by ?from=&to= (ticket #24)", async () => {
    const createRes = await app.request("/api/v1/cat-care/cats", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${authorizedToken}`,
      },
      body: JSON.stringify({ name: "Date Filter Cat" }),
    });
    const cat = (await createRes.json()) as CatResponse;

    const oldDate = "2020-01-01T00:00:00.000Z";
    // 刻意用非 00:00 的時間,且跟下面查詢的 `to=2026-06-01` 同一天——用來驗證 `to` 篩選涵蓋
    // 「當天結束」而非被誤判成「當天 00:00」(否則這筆會被 lte 濾掉,見 service.ts 的
    // `endOfDayUtc` 註解)。
    const recentDate = "2026-06-01T15:30:00.000Z";

    await app.request(`/api/v1/cat-care/cats/${cat.id}/bowel-movements`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${authorizedToken}`,
      },
      body: JSON.stringify({ recordedAt: oldDate, stoolType: "hard" }),
    });
    await app.request(`/api/v1/cat-care/cats/${cat.id}/bowel-movements`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${authorizedToken}`,
      },
      body: JSON.stringify({ recordedAt: recentDate, stoolType: "watery" }),
    });

    await app.request(`/api/v1/cat-care/cats/${cat.id}/weight-records`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${authorizedToken}`,
      },
      body: JSON.stringify({ measuredAt: oldDate, weightGrams: 4000 }),
    });
    await app.request(`/api/v1/cat-care/cats/${cat.id}/weight-records`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${authorizedToken}`,
      },
      body: JSON.stringify({ measuredAt: recentDate, weightGrams: 4100 }),
    });

    const bowelRes = await app.request(
      `/api/v1/cat-care/cats/${cat.id}/bowel-movements?from=2025-01-01&to=2026-06-01`,
      { headers: { authorization: `Bearer ${authorizedToken}` } },
    );
    expect(bowelRes.status).toBe(200);
    const bowelRecords = (await bowelRes.json()) as Array<{ stoolType: string }>;
    expect(bowelRecords.some((r) => r.stoolType === "watery")).toBe(true);
    expect(bowelRecords.some((r) => r.stoolType === "hard")).toBe(false);

    const weightRes = await app.request(
      `/api/v1/cat-care/cats/${cat.id}/weight-records?from=2025-01-01&to=2026-06-01`,
      { headers: { authorization: `Bearer ${authorizedToken}` } },
    );
    expect(weightRes.status).toBe(200);
    const weightRecords = (await weightRes.json()) as Array<{ weightGrams: number }>;
    expect(weightRecords.some((r) => r.weightGrams === 4100)).toBe(true);
    expect(weightRecords.some((r) => r.weightGrams === 4000)).toBe(false);
  });

  it("lets only the recording Player hard-delete a bowel movement (ticket #25)", async () => {
    const createRes = await app.request("/api/v1/cat-care/cats", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${authorizedToken}`,
      },
      body: JSON.stringify({ name: "Bowel Delete Test Cat" }),
    });
    const cat = (await createRes.json()) as CatResponse;

    const recordRes = await app.request(`/api/v1/cat-care/cats/${cat.id}/bowel-movements`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${authorizedToken}`,
      },
      body: JSON.stringify({ stoolType: "normal" }),
    });
    const record = (await recordRes.json()) as { id: string };

    const otherMember = await newCatCarePlayer("bowel-delete-other");
    await app.request(`/api/v1/cat-care/cats/${cat.id}/players`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${authorizedToken}`,
      },
      body: JSON.stringify({ email: otherMember.profile.email }),
    });

    const forbiddenRes = await app.request(
      `/api/v1/cat-care/cats/${cat.id}/bowel-movements/${record.id}`,
      { method: "DELETE", headers: { authorization: `Bearer ${otherMember.accessToken}` } },
    );
    expect(forbiddenRes.status).toBe(403);

    const deleteRes = await app.request(
      `/api/v1/cat-care/cats/${cat.id}/bowel-movements/${record.id}`,
      { method: "DELETE", headers: { authorization: `Bearer ${authorizedToken}` } },
    );
    expect(deleteRes.status).toBe(204);

    const listRes = await app.request(`/api/v1/cat-care/cats/${cat.id}/bowel-movements`, {
      headers: { authorization: `Bearer ${authorizedToken}` },
    });
    const records = (await listRes.json()) as Array<{ id: string }>;
    expect(records.some((r) => r.id === record.id)).toBe(false);

    // 已刪除,再刪一次回 404
    const secondDeleteRes = await app.request(
      `/api/v1/cat-care/cats/${cat.id}/bowel-movements/${record.id}`,
      { method: "DELETE", headers: { authorization: `Bearer ${authorizedToken}` } },
    );
    expect(secondDeleteRes.status).toBe(404);
  });

  it("lets only the measuring Player hard-delete a weight record (ticket #25)", async () => {
    const createRes = await app.request("/api/v1/cat-care/cats", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${authorizedToken}`,
      },
      body: JSON.stringify({ name: "Weight Delete Test Cat" }),
    });
    const cat = (await createRes.json()) as CatResponse;

    const recordRes = await app.request(`/api/v1/cat-care/cats/${cat.id}/weight-records`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${authorizedToken}`,
      },
      body: JSON.stringify({ weightGrams: 4321 }),
    });
    const record = (await recordRes.json()) as { id: string };

    const otherMember = await newCatCarePlayer("weight-delete-other");
    await app.request(`/api/v1/cat-care/cats/${cat.id}/players`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${authorizedToken}`,
      },
      body: JSON.stringify({ email: otherMember.profile.email }),
    });

    const forbiddenRes = await app.request(
      `/api/v1/cat-care/cats/${cat.id}/weight-records/${record.id}`,
      { method: "DELETE", headers: { authorization: `Bearer ${otherMember.accessToken}` } },
    );
    expect(forbiddenRes.status).toBe(403);

    const deleteRes = await app.request(
      `/api/v1/cat-care/cats/${cat.id}/weight-records/${record.id}`,
      { method: "DELETE", headers: { authorization: `Bearer ${authorizedToken}` } },
    );
    expect(deleteRes.status).toBe(204);

    const listRes = await app.request(`/api/v1/cat-care/cats/${cat.id}/weight-records`, {
      headers: { authorization: `Bearer ${authorizedToken}` },
    });
    const records = (await listRes.json()) as Array<{ id: string }>;
    expect(records.some((r) => r.id === record.id)).toBe(false);
  });

  it("rejects out-of-enum stoolType and method values (ticket #27)", async () => {
    const createRes = await app.request("/api/v1/cat-care/cats", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${authorizedToken}`,
      },
      body: JSON.stringify({ name: "Enum Validation Cat" }),
    });
    const cat = (await createRes.json()) as CatResponse;

    const badStoolTypeRes = await app.request(`/api/v1/cat-care/cats/${cat.id}/bowel-movements`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${authorizedToken}`,
      },
      body: JSON.stringify({ stoolType: "not-a-real-type" }),
    });
    expect(badStoolTypeRes.status).toBe(400);

    const badMethodRes = await app.request(`/api/v1/cat-care/cats/${cat.id}/weight-records`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${authorizedToken}`,
      },
      body: JSON.stringify({ weightGrams: 4000, method: "not-a-real-method" }),
    });
    expect(badMethodRes.status).toBe(400);
  });
});
