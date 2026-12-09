import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import app from "../../app.js";
import { env } from "../../shared/env.js";
import { canUser } from "./service.js";
import { listSessionIdsOfUsers } from "./testing.js";
import {
  OWNER_PROFILE,
  APPLICANT_PROFILE,
  PendingResponse,
  ApprovedResponse,
  loginAs,
  loginWithRole,
  cleanupAdminAfterEach,
  cleanupAdminAfterAll,
} from "./routes.e2e.helpers.js";

vi.mock("../../shared/env.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../shared/env.js")>();
  return { env: { ...actual.env } };
});

const mutableEnv = env as { -readonly [K in keyof typeof env]: (typeof env)[K] };

describe("admin routes approval", () => {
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

  it("bootstraps the first User via SUPER_ADMIN_EMAILS with Owner role (ADR-0007)", async () => {
    const res = await loginAs(OWNER_PROFILE);

    expect(res.status).toBe(200);
    const body = (await res.json()) as ApprovedResponse;
    expect(body.status).toBe("approved");
    expect(body.accessToken).toEqual(expect.any(String));
    expect(body.user.email).toBe(OWNER_PROFILE.email);
  });

  it("creates a pending application for a non-allowlisted email", async () => {
    const res = await loginAs(APPLICANT_PROFILE);

    expect(res.status).toBe(202);
    const body = (await res.json()) as PendingResponse;
    expect(body.status).toBe("pending");
    expect(body.userId).toEqual(expect.any(String));
  });

  it("rejects approval attempts without a caller access token", async () => {
    const applicantRes = await loginAs(APPLICANT_PROFILE);
    const { userId } = (await applicantRes.json()) as PendingResponse;

    const res = await app.request(`/api/v1/admin/users/${userId}/approve`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ roleName: "Viewer" }),
    });

    expect(res.status).toBe(401);
  });

  it("lets an Owner approve a pending applicant and assign a Role", async () => {
    const ownerLogin = (await (await loginAs(OWNER_PROFILE)).json()) as ApprovedResponse;
    const applicantLogin = (await (await loginAs(APPLICANT_PROFILE)).json()) as PendingResponse;

    const res = await app.request(`/api/v1/admin/users/${applicantLogin.userId}/approve`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${ownerLogin.accessToken}`,
      },
      body: JSON.stringify({ roleName: "Viewer" }),
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as { id: string; email: string };
    expect(body.email).toBe(APPLICANT_PROFILE.email);

    const secondLogin = (await loginAs(APPLICANT_PROFILE)).status === 200;
    expect(secondLogin).toBe(true);
  });

  it("lets a SuperAdmin approve applications too (admin.users.approve is a real seeded rule)", async () => {
    const superAdminProfile = {
      sub: `google-superadmin-${randomUUID()}`,
      email: `superadmin-${randomUUID()}@example.com`,
      name: "SuperAdmin User",
      picture: "https://example.com/avatar.png",
    };
    const superAdmin = await loginWithRole(superAdminProfile, "SuperAdmin");

    const freshApplicant = {
      sub: `google-fresh-applicant-${randomUUID()}`,
      email: `fresh-applicant-${randomUUID()}@example.com`,
      name: "Fresh Applicant",
      picture: "https://example.com/avatar.png",
    };
    const applicantLogin = (await (await loginAs(freshApplicant)).json()) as PendingResponse;

    const res = await app.request(`/api/v1/admin/users/${applicantLogin.userId}/approve`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${superAdmin.accessToken}`,
      },
      body: JSON.stringify({ roleName: "Viewer" }),
    });

    expect(res.status).toBe(200);
  });

  it("forbids a Viewer from approving other applications", async () => {
    const viewerLogin = (await (await loginAs(APPLICANT_PROFILE)).json()) as ApprovedResponse;

    const anotherApplicant = {
      sub: `google-another-${randomUUID()}`,
      email: `another-${randomUUID()}@example.com`,
      name: "Another Applicant",
      picture: "https://example.com/avatar.png",
    };
    const anotherLogin = (await (await loginAs(anotherApplicant)).json()) as PendingResponse;

    const res = await app.request(`/api/v1/admin/users/${anotherLogin.userId}/approve`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${viewerLogin.accessToken}`,
      },
      body: JSON.stringify({ roleName: "Viewer" }),
    });

    expect(res.status).toBe(403);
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

  it("lets a Viewer see the User list but not approve, reject, or adjust Role", async () => {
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

    const someApplicant = {
      sub: `google-viewer-target-${randomUUID()}`,
      email: `viewer-target-${randomUUID()}@example.com`,
      name: "Viewer Target",
      picture: "https://example.com/avatar.png",
    };
    const targetLogin = (await (await loginAs(someApplicant)).json()) as PendingResponse;

    const approveRes = await app.request(`/api/v1/admin/users/${targetLogin.userId}/approve`, {
      method: "POST",
      headers: { "content-type": "application/json", ...authHeader },
      body: JSON.stringify({ roleName: "Viewer" }),
    });
    expect(approveRes.status).toBe(403);

    const rejectRes = await app.request(`/api/v1/admin/users/${targetLogin.userId}/reject`, {
      method: "POST",
      headers: authHeader,
    });
    expect(rejectRes.status).toBe(403);

    const patchRes = await app.request(`/api/v1/admin/users/${targetLogin.userId}/role`, {
      method: "PATCH",
      headers: { "content-type": "application/json", ...authHeader },
      body: JSON.stringify({ roleName: "Viewer" }),
    });
    expect(patchRes.status).toBe(403);
  });

  it("lets a SuperAdmin reject an application and it disappears from the pending list", async () => {
    const superAdminProfile = {
      sub: `google-superadmin-reject-${randomUUID()}`,
      email: `superadmin-reject-${randomUUID()}@example.com`,
      name: "SuperAdmin for reject test",
      picture: "https://example.com/avatar.png",
    };
    const superAdmin = await loginWithRole(superAdminProfile, "SuperAdmin");
    const authHeader = { authorization: `Bearer ${superAdmin.accessToken}` };

    const rejectedApplicant = {
      sub: `google-to-reject-${randomUUID()}`,
      email: `to-reject-${randomUUID()}@example.com`,
      name: "To Be Rejected",
      picture: "https://example.com/avatar.png",
    };
    const applicantLogin = (await (await loginAs(rejectedApplicant)).json()) as PendingResponse;

    const rejectRes = await app.request(`/api/v1/admin/users/${applicantLogin.userId}/reject`, {
      method: "POST",
      headers: authHeader,
    });
    expect(rejectRes.status).toBe(200);
    const rejectedBody = (await rejectRes.json()) as { status: string };
    expect(rejectedBody.status).toBe("rejected");

    const pendingRes = await app.request("/api/v1/admin/users?status=pending", { headers: authHeader });
    const pendingList = (await pendingRes.json()) as Array<{ id: string }>;
    expect(pendingList.some((u) => u.id === applicantLogin.userId)).toBe(false);

    const rejectedRes = await app.request("/api/v1/admin/users?status=rejected", { headers: authHeader });
    const rejectedList = (await rejectedRes.json()) as Array<{ id: string }>;
    expect(rejectedList.some((u) => u.id === applicantLogin.userId)).toBe(true);
  });

  it("leaves no session behind for a pending or rejected applicant", async () => {
    const superAdmin = await loginWithRole(
      {
        sub: `google-superadmin-nosession-${randomUUID()}`,
        email: `superadmin-nosession-${randomUUID()}@example.com`,
        name: "SuperAdmin for no-session test",
        picture: "https://example.com/avatar.png",
      },
      "SuperAdmin",
    );
    const applicant = {
      sub: `google-nosession-${randomUUID()}`,
      email: `nosession-${randomUUID()}@example.com`,
      name: "No Session Applicant",
      picture: "https://example.com/avatar.png",
    };
    const pending = (await (await loginAs(applicant)).json()) as PendingResponse;
    expect(await listSessionIdsOfUsers([pending.userId])).toEqual([]);

    const rejectRes = await app.request(`/api/v1/admin/users/${pending.userId}/reject`, {
      method: "POST",
      headers: { authorization: `Bearer ${superAdmin.accessToken}` },
    });
    expect(rejectRes.status).toBe(200);

    const again = await loginAs(applicant);
    expect(again.status).not.toBe(200);
    expect(await listSessionIdsOfUsers([pending.userId])).toEqual([]);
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
