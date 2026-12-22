import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import app from "../../app.js";
import { env } from "../../shared/env.js";
import { createRole } from "../rbac/index.js";
import { updateUserRole } from "./repository.js";
import {
  OWNER_PROFILE,
  PendingResponse,
  ApprovedResponse,
  loginAs,
  loginWithRole,
  loginPlayerWithCatCareAccess,
  cleanupAdminAfterEach,
  cleanupAdminAfterAll,
  trackRoleId,
  trackCatId,
} from "./routes.e2e.helpers.js";

vi.mock("../../shared/env.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../shared/env.js")>();
  return { env: { ...actual.env } };
});

const mutableEnv = env as { -readonly [K in keyof typeof env]: (typeof env)[K] };

describe("admin routes gateway", () => {
  beforeAll(() => {
    mutableEnv.SUPER_ADMIN_EMAILS = OWNER_PROFILE.email;
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await cleanupAdminAfterEach();
  });

  afterAll(async () => {
    await cleanupAdminAfterAll();
  });

  it("lets an Owner call the cat-care gateway route", async () => {
    const login = (await (await loginAs(OWNER_PROFILE)).json()) as ApprovedResponse;

    const res = await app.request("/api/v1/admin/cat-care/cats", {
      headers: { authorization: `Bearer ${login.accessToken}` },
    });

    expect(res.status).toBe(200);
    expect(Array.isArray(await res.json())).toBe(true);
  });

  it("lets a Viewer call the cat-care gateway route (admin.catCare.viewAll seeded on Viewer)", async () => {
    const viewerProfile = {
      sub: `google-viewer-${randomUUID()}`,
      email: `viewer-${randomUUID()}@example.com`,
      name: "Viewer User",
      picture: "https://example.com/avatar.png",
    };
    const viewer = await loginWithRole(viewerProfile, "Viewer");

    const res = await app.request("/api/v1/admin/cat-care/cats", {
      headers: { authorization: `Bearer ${viewer.accessToken}` },
    });

    expect(res.status).toBe(200);
  });

  it("forbids an approved User whose Role lacks admin.catCare.viewAll", async () => {
    const noRulesRole = await createRole(`NoRules-${randomUUID()}`);
    trackRoleId(noRulesRole.id);

    const noRulesApplicant = {
      sub: `google-norules-${randomUUID()}`,
      email: `norules-${randomUUID()}@example.com`,
      name: "No Rules User",
      picture: "https://example.com/avatar.png",
    };
    const applicantLogin = (await (await loginAs(noRulesApplicant)).json()) as PendingResponse;
    const ownerLogin = (await (await loginAs(OWNER_PROFILE)).json()) as ApprovedResponse;

    await updateUserRole(applicantLogin.userId, {
      roleId: noRulesRole.id,
      approvedBy: ownerLogin.user.id,
      approvedAt: new Date(),
    });

    const noRulesLogin = (await (await loginAs(noRulesApplicant)).json()) as ApprovedResponse;

    const res = await app.request("/api/v1/admin/cat-care/cats", {
      headers: { authorization: `Bearer ${noRulesLogin.accessToken}` },
    });

    expect(res.status).toBe(403);
  });

  it("rejects the gateway route without a caller access token", async () => {
    const res = await app.request("/api/v1/admin/cat-care/cats");
    expect(res.status).toBe(401);
  });

  it("gives an Owner a single cat's detail, bowel movements, and weight records via the gateway", async () => {
    const owner = (await (await loginAs(OWNER_PROFILE)).json()) as ApprovedResponse;
    const adminAuthHeader = { authorization: `Bearer ${owner.accessToken}` };

    const player = await loginPlayerWithCatCareAccess();
    const playerAuthHeader = { authorization: `Bearer ${player.accessToken}` };

    const createCatRes = await app.request("/api/v1/cat-care/cats", {
      method: "POST",
      headers: { "content-type": "application/json", ...playerAuthHeader },
      body: JSON.stringify({ name: "Gateway Detail Cat" }),
    });
    const cat = (await createCatRes.json()) as { id: string; name: string };
    trackCatId(cat.id);

    await app.request(`/api/v1/cat-care/cats/${cat.id}/bowel-movements`, {
      method: "POST",
      headers: { "content-type": "application/json", ...playerAuthHeader },
      body: JSON.stringify({ stoolType: "normal", isAbnormal: false }),
    });
    await app.request(`/api/v1/cat-care/cats/${cat.id}/weight-records`, {
      method: "POST",
      headers: { "content-type": "application/json", ...playerAuthHeader },
      body: JSON.stringify({ weightGrams: 4300 }),
    });
    await app.request(`/api/v1/cat-care/cats/${cat.id}/vomit-records`, {
      method: "POST",
      headers: { "content-type": "application/json", ...playerAuthHeader },
      body: JSON.stringify({ vomitType: "liquid" }),
    });
    const vomitRes = await app.request(`/api/v1/admin/cat-care/cats/${cat.id}/vomit-records`, { headers: adminAuthHeader });
    expect(vomitRes.status).toBe(200);
    expect(await vomitRes.json()).toMatchObject([{ vomitType: "liquid" }]);

    await app.request(`/api/v1/cat-care/cats/${cat.id}/fluid-injections`, {
      method: "POST",
      headers: { "content-type": "application/json", ...playerAuthHeader },
      body: JSON.stringify({ site: "nape", volumeMl: 100, fluidType: "lactatedRingers" }),
    });

    const detailRes = await app.request(`/api/v1/admin/cat-care/cats/${cat.id}`, {
      headers: adminAuthHeader,
    });
    expect(detailRes.status).toBe(200);
    const detail = (await detailRes.json()) as { id: string; name: string };
    expect(detail.name).toBe("Gateway Detail Cat");

    const bowelRes = await app.request(`/api/v1/admin/cat-care/cats/${cat.id}/bowel-movements`, {
      headers: adminAuthHeader,
    });
    expect(bowelRes.status).toBe(200);
    const bowelRecords = (await bowelRes.json()) as unknown[];
    expect(bowelRecords.length).toBeGreaterThanOrEqual(1);

    const weightRes = await app.request(`/api/v1/admin/cat-care/cats/${cat.id}/weight-records`, {
      headers: adminAuthHeader,
    });
    expect(weightRes.status).toBe(200);
    const weightRecords = (await weightRes.json()) as Array<{ weightGrams: number }>;
    expect(weightRecords.some((r) => r.weightGrams === 4300)).toBe(true);

    const fluidRes = await app.request(`/api/v1/admin/cat-care/cats/${cat.id}/fluid-injections`, {
      headers: adminAuthHeader,
    });
    expect(fluidRes.status).toBe(200);
    const fluidRecords = (await fluidRes.json()) as Array<{ volumeMl: number; fluidType: string }>;
    expect(fluidRecords.some((r) => r.volumeMl === 100 && r.fluidType === "lactatedRingers")).toBe(
      true,
    );
  });

  it("keeps an archived cat visible via the gateway, with archivedAt set (ticket #23)", async () => {
    const owner = (await (await loginAs(OWNER_PROFILE)).json()) as ApprovedResponse;
    const adminAuthHeader = { authorization: `Bearer ${owner.accessToken}` };

    const player = await loginPlayerWithCatCareAccess();
    const playerAuthHeader = { authorization: `Bearer ${player.accessToken}` };

    const createCatRes = await app.request("/api/v1/cat-care/cats", {
      method: "POST",
      headers: { "content-type": "application/json", ...playerAuthHeader },
      body: JSON.stringify({ name: "Archived Gateway Cat" }),
    });
    const cat = (await createCatRes.json()) as { id: string };
    trackCatId(cat.id);

    const archiveRes = await app.request(`/api/v1/cat-care/cats/${cat.id}`, {
      method: "DELETE",
      headers: playerAuthHeader,
    });
    expect(archiveRes.status).toBe(200);

    const playerListRes = await app.request("/api/v1/cat-care/cats", { headers: playerAuthHeader });
    const playerCats = (await playerListRes.json()) as Array<{ id: string }>;
    expect(playerCats.some((c) => c.id === cat.id)).toBe(false);

    const listRes = await app.request("/api/v1/admin/cat-care/cats", { headers: adminAuthHeader });
    const cats = (await listRes.json()) as Array<{ id: string; archivedAt?: string | null }>;
    const gatewayCat = cats.find((c) => c.id === cat.id);
    expect(gatewayCat?.archivedAt).toBeTruthy();

    const detailRes = await app.request(`/api/v1/admin/cat-care/cats/${cat.id}`, {
      headers: adminAuthHeader,
    });
    expect(detailRes.status).toBe(200);
    const detail = (await detailRes.json()) as { archivedAt?: string | null };
    expect(detail.archivedAt).toBeTruthy();
  });

  it("surfaces chipPlayerId via the gateway list and detail routes (ticket #25)", async () => {
    const owner = (await (await loginAs(OWNER_PROFILE)).json()) as ApprovedResponse;
    const adminAuthHeader = { authorization: `Bearer ${owner.accessToken}` };

    const player = await loginPlayerWithCatCareAccess();
    const playerAuthHeader = { authorization: `Bearer ${player.accessToken}` };

    const createCatRes = await app.request("/api/v1/cat-care/cats", {
      method: "POST",
      headers: { "content-type": "application/json", ...playerAuthHeader },
      body: JSON.stringify({ name: "Chip Player Gateway Cat" }),
    });
    const cat = (await createCatRes.json()) as { id: string };
    trackCatId(cat.id);

    await app.request(`/api/v1/cat-care/cats/${cat.id}/chip-player`, {
      method: "PUT",
      headers: { "content-type": "application/json", ...playerAuthHeader },
      body: JSON.stringify({ email: player.profile.email }),
    });

    const listRes = await app.request("/api/v1/admin/cat-care/cats", { headers: adminAuthHeader });
    const cats = (await listRes.json()) as Array<{ id: string; chipPlayerId?: string | null }>;
    expect(cats.find((c) => c.id === cat.id)?.chipPlayerId).toBeTruthy();

    const detailRes = await app.request(`/api/v1/admin/cat-care/cats/${cat.id}`, {
      headers: adminAuthHeader,
    });
    const detail = (await detailRes.json()) as { chipPlayerId?: string | null };
    expect(detail.chipPlayerId).toBeTruthy();
  });

  it("404s the cat detail/records gateway routes for a nonexistent cat", async () => {
    const owner = (await (await loginAs(OWNER_PROFILE)).json()) as ApprovedResponse;
    const authHeader = { authorization: `Bearer ${owner.accessToken}` };
    const fakeCatId = randomUUID();

    const detailRes = await app.request(`/api/v1/admin/cat-care/cats/${fakeCatId}`, { headers: authHeader });
    expect(detailRes.status).toBe(404);

    const bowelRes = await app.request(`/api/v1/admin/cat-care/cats/${fakeCatId}/bowel-movements`, {
      headers: authHeader,
    });
    expect(bowelRes.status).toBe(404);
  });

  it("lists cat-care-related Players with profile info via the gateway", async () => {
    const owner = (await (await loginAs(OWNER_PROFILE)).json()) as ApprovedResponse;
    const adminAuthHeader = { authorization: `Bearer ${owner.accessToken}` };

    const player = await loginPlayerWithCatCareAccess();

    const listRes = await app.request("/api/v1/admin/cat-care/players", { headers: adminAuthHeader });
    expect(listRes.status).toBe(200);
    const players = (await listRes.json()) as Array<{ player: { id: string; email: string } }>;
    const found = players.find((p) => p.player.id === player.playerId);
    expect(found).toBeDefined();
    expect(found?.player.email).toBe(player.profile.email);

    const detailRes = await app.request(`/api/v1/admin/cat-care/players/${player.playerId}`, {
      headers: adminAuthHeader,
    });
    expect(detailRes.status).toBe(200);
    const detail = (await detailRes.json()) as { player: { email: string } };
    expect(detail.player.email).toBe(player.profile.email);
  });

  it("404s the Player detail gateway route for a Player unrelated to cat-care", async () => {
    const owner = (await (await loginAs(OWNER_PROFILE)).json()) as ApprovedResponse;
    const authHeader = { authorization: `Bearer ${owner.accessToken}` };

    const res = await app.request(`/api/v1/admin/cat-care/players/${randomUUID()}`, { headers: authHeader });
    expect(res.status).toBe(404);
  });

  it("forbids a caller without admin.catCare.viewAll from the new cat-care gateway routes", async () => {
    const noRulesRole = await createRole(`NoCatCareRules-${randomUUID()}`);
    trackRoleId(noRulesRole.id);

    const noRulesApplicant = {
      sub: `google-nocatcare-${randomUUID()}`,
      email: `nocatcare-${randomUUID()}@example.com`,
      name: "No CatCare Rules User",
      picture: "https://example.com/avatar.png",
    };
    const applicantLogin = (await (await loginAs(noRulesApplicant)).json()) as PendingResponse;
    const ownerLogin = (await (await loginAs(OWNER_PROFILE)).json()) as ApprovedResponse;

    await updateUserRole(applicantLogin.userId, {
      roleId: noRulesRole.id,
      approvedBy: ownerLogin.user.id,
      approvedAt: new Date(),
    });

    const noRulesLogin = (await (await loginAs(noRulesApplicant)).json()) as ApprovedResponse;
    const authHeader = { authorization: `Bearer ${noRulesLogin.accessToken}` };
    const someId = randomUUID();

    const results = await Promise.all([
      app.request(`/api/v1/admin/cat-care/cats/${someId}`, { headers: authHeader }),
      app.request(`/api/v1/admin/cat-care/cats/${someId}/bowel-movements`, { headers: authHeader }),
      app.request(`/api/v1/admin/cat-care/cats/${someId}/weight-records`, { headers: authHeader }),
      app.request(`/api/v1/admin/cat-care/cats/${someId}/vomit-records`, { headers: authHeader }),
      app.request("/api/v1/admin/cat-care/players", { headers: authHeader }),
      app.request(`/api/v1/admin/cat-care/players/${someId}`, { headers: authHeader }),
    ]);

    for (const res of results) {
      expect(res.status).toBe(403);
    }
  });
});
