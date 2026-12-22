import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import app from "../../app.js";
import { listAllCats } from "./index.js";
import {
  CAT_CARE_REFERER,
  AUTHORIZED_PROFILE,
  loginPlayer,
  CatResponse,
  UNAUTHORIZED_PROFILE,
  OTHER_APP_REFERER,
  cleanupCatCareRoutesAfterEach,
  cleanupCatCareRoutesAfterAll,
} from "./routes.e2e.helpers.js";

describe("cat-care routes", () => {
  let authorizedToken: string;
  let unauthorizedToken: string;

  beforeAll(async () => {
    const owner = await loginPlayer(AUTHORIZED_PROFILE, CAT_CARE_REFERER, "catCare.access");
    authorizedToken = owner.accessToken;

    const noAccess = await loginPlayer(UNAUTHORIZED_PROFILE, OTHER_APP_REFERER, "otherApp.access");
    unauthorizedToken = noAccess.accessToken;
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await cleanupCatCareRoutesAfterEach();
  });

  afterAll(async () => {
    await cleanupCatCareRoutesAfterAll();
  });

  it("rejects requests without an access token", async () => {
    const res = await app.request("/api/v1/cat-care/cats", { method: "GET" });
    expect(res.status).toBe(401);
  });

  it("rejects a Player without catCare.access", async () => {
    const res = await app.request("/api/v1/cat-care/cats", {
      method: "GET",
      headers: { authorization: `Bearer ${unauthorizedToken}` },
    });
    expect(res.status).toBe(403);
  });

  it("lets an authorized Player create a cat and become its member", async () => {
    const res = await app.request("/api/v1/cat-care/cats", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${authorizedToken}`,
      },
      body: JSON.stringify({ name: "Mochi", birthdate: "2019-05-01", notes: "kidney diet" }),
    });

    expect(res.status).toBe(201);
    const cat = (await res.json()) as CatResponse;
    expect(cat.name).toBe("Mochi");

    const listRes = await app.request("/api/v1/cat-care/cats", {
      headers: { authorization: `Bearer ${authorizedToken}` },
    });
    const cats = (await listRes.json()) as CatResponse[];
    expect(cats.some((c) => c.id === cat.id)).toBe(true);

    const getRes = await app.request(`/api/v1/cat-care/cats/${cat.id}`, {
      headers: { authorization: `Bearer ${authorizedToken}` },
    });
    expect(getRes.status).toBe(200);
  });

  it("404s a cat the caller is not a member of", async () => {
    const createRes = await app.request("/api/v1/cat-care/cats", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${authorizedToken}`,
      },
      body: JSON.stringify({ name: "Someone Else's Cat" }),
    });
    const cat = (await createRes.json()) as CatResponse;

    const otherProfile = {
      sub: `google-other-${randomUUID()}`,
      email: `other-${randomUUID()}@example.com`,
      name: "Other Player",
      picture: "https://example.com/avatar.png",
    };
    const other = await loginPlayer(otherProfile, CAT_CARE_REFERER, "catCare.access");

    const res = await app.request(`/api/v1/cat-care/cats/${cat.id}`, {
      headers: { authorization: `Bearer ${other.accessToken}` },
    });
    expect(res.status).toBe(404);
  });

  it("exposes listAllCats() for the admin module to call in-process (ADR-0005)", async () => {
    const createRes = await app.request("/api/v1/cat-care/cats", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${authorizedToken}`,
      },
      body: JSON.stringify({ name: "Gateway Visible Cat" }),
    });
    const cat = (await createRes.json()) as CatResponse;

    const allCats = await listAllCats();
    expect(allCats.some((c) => c.id === cat.id)).toBe(true);
  });

  it("archives a cat instead of hard-deleting it (ticket #23)", async () => {
    const createRes = await app.request("/api/v1/cat-care/cats", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${authorizedToken}`,
      },
      body: JSON.stringify({ name: "Archive Test Cat" }),
    });
    const cat = (await createRes.json()) as CatResponse;

    const archiveRes = await app.request(`/api/v1/cat-care/cats/${cat.id}`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${authorizedToken}` },
    });
    expect(archiveRes.status).toBe(200);
    const archived = (await archiveRes.json()) as CatResponse & { archivedAt: string };
    expect(archived.archivedAt).toBeTruthy();

    const listRes = await app.request("/api/v1/cat-care/cats", {
      headers: { authorization: `Bearer ${authorizedToken}` },
    });
    const cats = (await listRes.json()) as CatResponse[];
    expect(cats.some((c) => c.id === cat.id)).toBe(false);

    const getRes = await app.request(`/api/v1/cat-care/cats/${cat.id}`, {
      headers: { authorization: `Bearer ${authorizedToken}` },
    });
    expect(getRes.status).toBe(404);

    const allCats = await listAllCats();
    const gatewayCat = allCats.find((c) => c.id === cat.id);
    expect(gatewayCat?.archivedAt).toBeTruthy();
  });

  it("404s archiving a cat the caller is not a member of", async () => {
    const createRes = await app.request("/api/v1/cat-care/cats", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${authorizedToken}`,
      },
      body: JSON.stringify({ name: "Not Yours To Archive" }),
    });
    const cat = (await createRes.json()) as CatResponse;

    const otherProfile = {
      sub: `google-other-${randomUUID()}`,
      email: `other-${randomUUID()}@example.com`,
      name: "Other Player",
      picture: "https://example.com/avatar.png",
    };
    const other = await loginPlayer(otherProfile, CAT_CARE_REFERER, "catCare.access");

    const res = await app.request(`/api/v1/cat-care/cats/${cat.id}`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${other.accessToken}` },
    });
    expect(res.status).toBe(404);
  });

  it("lets a member partially update a cat's basic profile (ticket 07)", async () => {
    const createRes = await app.request("/api/v1/cat-care/cats", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${authorizedToken}`,
      },
      body: JSON.stringify({ name: "Old Name", birthdate: "2019-05-01", notes: "old notes" }),
    });
    const cat = (await createRes.json()) as CatResponse;

    const updateRes = await app.request(`/api/v1/cat-care/cats/${cat.id}`, {
      method: "PATCH",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${authorizedToken}`,
      },
      body: JSON.stringify({ name: "New Name" }),
    });
    expect(updateRes.status).toBe(200);
    const updated = (await updateRes.json()) as CatResponse;
    expect(updated.name).toBe("New Name");
    expect(updated.birthdate).toBe("2019-05-01");
    expect(updated.notes).toBe("old notes");
  });

  it("404s updating a cat the caller is not a member of", async () => {
    const createRes = await app.request("/api/v1/cat-care/cats", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${authorizedToken}`,
      },
      body: JSON.stringify({ name: "Not Yours To Edit" }),
    });
    const cat = (await createRes.json()) as CatResponse;

    const otherProfile = {
      sub: `google-other-${randomUUID()}`,
      email: `other-${randomUUID()}@example.com`,
      name: "Other Player",
      picture: "https://example.com/avatar.png",
    };
    const other = await loginPlayer(otherProfile, CAT_CARE_REFERER, "catCare.access");

    const res = await app.request(`/api/v1/cat-care/cats/${cat.id}`, {
      method: "PATCH",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${other.accessToken}`,
      },
      body: JSON.stringify({ name: "Hijacked Name" }),
    });
    expect(res.status).toBe(404);
  });

  it("rejects an empty name and a future birthdate when updating a cat (ticket 07)", async () => {
    const createRes = await app.request("/api/v1/cat-care/cats", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${authorizedToken}`,
      },
      body: JSON.stringify({ name: "Validation Cat" }),
    });
    const cat = (await createRes.json()) as CatResponse;

    const emptyNameRes = await app.request(`/api/v1/cat-care/cats/${cat.id}`, {
      method: "PATCH",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${authorizedToken}`,
      },
      body: JSON.stringify({ name: "" }),
    });
    expect(emptyNameRes.status).toBe(400);

    const futureYear = new Date().getUTCFullYear() + 1;
    const futureBirthdateRes = await app.request(`/api/v1/cat-care/cats/${cat.id}`, {
      method: "PATCH",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${authorizedToken}`,
      },
      body: JSON.stringify({ birthdate: `${futureYear}-01-01` }),
    });
    expect(futureBirthdateRes.status).toBe(400);
  });

  it("accepts today in Taipei as birthdate and keeps it when a future date is rejected", async () => {
    const createRes = await app.request("/api/v1/cat-care/cats", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${authorizedToken}`,
      },
      body: JSON.stringify({ name: "Taipei Cat", birthdate: "2019-05-01" }),
    });
    const cat = (await createRes.json()) as CatResponse;
    const patchCat = (body: Record<string, string>) =>
      app.request(`/api/v1/cat-care/cats/${cat.id}`, {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${authorizedToken}`,
        },
        body: JSON.stringify(body),
      });
    const taipeiDate = (dayOffset: number) =>
      new Date(Date.now() + (8 + 24 * dayOffset) * 60 * 60 * 1000).toISOString().slice(0, 10);
    const today = taipeiDate(0);

    const todayRes = await patchCat({ birthdate: today });
    expect(todayRes.status).toBe(200);
    expect(((await todayRes.json()) as CatResponse).birthdate).toBe(today);

    const futureRes = await patchCat({ birthdate: taipeiDate(1) });
    expect(futureRes.status).toBe(400);

    const renameRes = await patchCat({ name: "Renamed Cat" });
    expect(renameRes.status).toBe(200);
    const renamed = (await renameRes.json()) as CatResponse;
    expect(renamed.name).toBe("Renamed Cat");
    expect(renamed.birthdate).toBe(today);
  });
});
