import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import app from "../../app.js";
import { env } from "../../shared/env.js";
import { canUser } from "./service.js";
import { OWNER_PROFILE, loginWithRole, cleanupAdminAfterEach, cleanupAdminAfterAll } from "./routes.e2e.helpers.js";

vi.mock("../../shared/env.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../shared/env.js")>();
  return { env: { ...actual.env } };
});

const mutableEnv = env as { -readonly [K in keyof typeof env]: (typeof env)[K] };

describe("admin routes role adjustment", () => {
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

  it("SuperAdmin no longer bypasses rules it wasn't explicitly given (ADR-0007)", async () => {
    const superAdminProfile = {
      sub: `google-superadmin2-${randomUUID()}`,
      email: `superadmin2-${randomUUID()}@example.com`,
      name: "SuperAdmin User 2",
      picture: "https://example.com/avatar.png",
    };
    const superAdmin = await loginWithRole(superAdminProfile, "SuperAdmin");

    const res = await app.request("/api/v1/admin/roles", {
      headers: { authorization: `Bearer ${superAdmin.accessToken}` },
    });

    expect(res.status).toBe(403);
  });

  it("lets a Viewer see the User list but not adjust Role", async () => {
    const viewerProfile = {
      sub: `google-viewer-users-${randomUUID()}`,
      email: `viewer-users-${randomUUID()}@example.com`,
      name: "Viewer for user mgmt test",
      picture: "https://example.com/avatar.png",
    };
    const viewer = await loginWithRole(viewerProfile, "Viewer");
    const authHeader = { authorization: `Bearer ${viewer.accessToken}` };

    const listRes = await app.request("/api/v1/admin/users", { headers: authHeader });
    expect(listRes.status).toBe(200);

    const target = await loginWithRole(
      {
        sub: `google-viewer-target-${randomUUID()}`,
        email: `viewer-target-${randomUUID()}@example.com`,
        name: "Viewer Target",
        picture: "https://example.com/avatar.png",
      },
      "Viewer",
    );

    const patchRes = await app.request(`/api/v1/admin/users/${target.user.id}/role`, {
      method: "PATCH",
      headers: { "content-type": "application/json", ...authHeader },
      body: JSON.stringify({ roleName: "Viewer" }),
    });
    expect(patchRes.status).toBe(403);
  });

  it("lets a SuperAdmin adjust an already-approved User's Role via PATCH", async () => {
    const superAdminProfile = {
      sub: `google-superadmin-patch-${randomUUID()}`,
      email: `superadmin-patch-${randomUUID()}@example.com`,
      name: "SuperAdmin for patch test",
      picture: "https://example.com/avatar.png",
    };
    const superAdmin = await loginWithRole(superAdminProfile, "SuperAdmin");
    const authHeader = { authorization: `Bearer ${superAdmin.accessToken}` };

    const viewerProfile = {
      sub: `google-promote-${randomUUID()}`,
      email: `promote-${randomUUID()}@example.com`,
      name: "Promote Me",
      picture: "https://example.com/avatar.png",
    };
    const viewer = await loginWithRole(viewerProfile, "Viewer");

    const patchRes = await app.request(`/api/v1/admin/users/${viewer.user.id}/role`, {
      method: "PATCH",
      headers: { "content-type": "application/json", ...authHeader },
      body: JSON.stringify({ roleName: "SuperAdmin" }),
    });
    expect(patchRes.status).toBe(200);
    const patchedBody = (await patchRes.json()) as { status: string };
    expect(patchedBody.status).toBe("approved");

    expect(await canUser(viewer.user.id, "admin.users.approve")).toBe(true);
  });
});
