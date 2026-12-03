import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import app from "../../app.js";
import { env } from "../../shared/env.js";
import { createRole } from "../rbac/index.js";
import {
  OWNER_PROFILE,
  PendingResponse,
  ApprovedResponse,
  loginAs,
  loginWithRole,
  cleanupAdminTestData,
  trackRoleId,
} from "./routes.e2e.helpers.js";

vi.mock("../../shared/env.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../shared/env.js")>();
  return { env: { ...actual.env } };
});

const mutableEnv = env as { -readonly [K in keyof typeof env]: (typeof env)[K] };

describe("admin routes roles-users", () => {
  beforeAll(() => {
    mutableEnv.SUPER_ADMIN_EMAILS = OWNER_PROFILE.email;
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await cleanupAdminTestData({ includeShared: false });
  });

  afterAll(async () => {
    await cleanupAdminTestData({ includeShared: true });
  });

  it("lets an Owner manage Roles and their rules end to end", async () => {
    const owner = (await (await loginAs(OWNER_PROFILE)).json()) as ApprovedResponse;
    const authHeader = { authorization: `Bearer ${owner.accessToken}` };

    const createRes = await app.request("/api/v1/admin/roles", {
      method: "POST",
      headers: { "content-type": "application/json", ...authHeader },
      body: JSON.stringify({ name: `Owner-Managed-${randomUUID()}` }),
    });
    expect(createRes.status).toBe(201);
    const role = (await createRes.json()) as { id: string; name: string };
    trackRoleId(role.id);

    const listRes = await app.request("/api/v1/admin/roles", { headers: authHeader });
    expect(listRes.status).toBe(200);
    const rolesList = (await listRes.json()) as Array<{ id: string }>;
    expect(rolesList.some((r) => r.id === role.id)).toBe(true);

    const addRuleRes = await app.request(`/api/v1/admin/roles/${role.id}/rules`, {
      method: "POST",
      headers: { "content-type": "application/json", ...authHeader },
      body: JSON.stringify({ rule: "some.test.rule" }),
    });
    expect(addRuleRes.status).toBe(204);

    const removeRuleRes = await app.request(`/api/v1/admin/roles/${role.id}/rules/some.test.rule`, {
      method: "DELETE",
      headers: authHeader,
    });
    expect(removeRuleRes.status).toBe(204);

    const deleteRes = await app.request(`/api/v1/admin/roles/${role.id}`, {
      method: "DELETE",
      headers: authHeader,
    });
    expect(deleteRes.status).toBe(204);

    const listAfterDelete = (await (
      await app.request("/api/v1/admin/roles", { headers: authHeader })
    ).json()) as Array<{ id: string }>;
    expect(listAfterDelete.some((r) => r.id === role.id)).toBe(false);
  });

  it("rejects whitelist API calls from a User without admin.whitelist.manage", async () => {
    const viewerProfile = {
      sub: `google-viewer-wl-${randomUUID()}`,
      email: `viewer-wl-${randomUUID()}@example.com`,
      name: "Viewer for whitelist test",
      picture: "https://example.com/avatar.png",
    };
    const viewer = await loginWithRole(viewerProfile, "Viewer");

    const res = await app.request("/api/v1/admin/whitelist", {
      headers: { authorization: `Bearer ${viewer.accessToken}` },
    });

    expect(res.status).toBe(403);
  });

  it("auto-approves a whitelisted email with the pre-assigned Role on first login (ADR-0001)", async () => {
    const owner = (await (await loginAs(OWNER_PROFILE)).json()) as ApprovedResponse;
    const authHeader = { authorization: `Bearer ${owner.accessToken}` };

    const invitedProfile = {
      sub: `google-invited-${randomUUID()}`,
      email: `invited-${randomUUID()}@example.com`,
      name: "Invited User",
      picture: "https://example.com/avatar.png",
    };

    const addRes = await app.request("/api/v1/admin/whitelist", {
      method: "POST",
      headers: { "content-type": "application/json", ...authHeader },
      body: JSON.stringify({ email: invitedProfile.email, roleName: "Viewer" }),
    });
    expect(addRes.status).toBe(201);

    const listRes = await app.request("/api/v1/admin/whitelist", { headers: authHeader });
    const entries = (await listRes.json()) as Array<{ email: string }>;
    expect(entries.some((e) => e.email === invitedProfile.email)).toBe(true);

    // 第一次登入就該直接核准,不是 pending
    const loginRes = await loginAs(invitedProfile);
    expect(loginRes.status).toBe(200);
    const body = (await loginRes.json()) as ApprovedResponse;
    expect(body.status).toBe("approved");

    // 套用的是白名單指定的 Viewer,能看 cat-care gateway route 但不能管 Role
    const catCareRes = await app.request("/api/v1/admin/cat-care/cats", {
      headers: { authorization: `Bearer ${body.accessToken}` },
    });
    expect(catCareRes.status).toBe(200);

    const rolesRes = await app.request("/api/v1/admin/roles", {
      headers: { authorization: `Bearer ${body.accessToken}` },
    });
    expect(rolesRes.status).toBe(403);
  });

  it("removes a whitelist entry so the email falls back to the pending flow", async () => {
    const owner = (await (await loginAs(OWNER_PROFILE)).json()) as ApprovedResponse;
    const authHeader = { authorization: `Bearer ${owner.accessToken}` };

    const removedProfile = {
      sub: `google-removed-${randomUUID()}`,
      email: `removed-${randomUUID()}@example.com`,
      name: "Removed From Whitelist",
      picture: "https://example.com/avatar.png",
    };

    await app.request("/api/v1/admin/whitelist", {
      method: "POST",
      headers: { "content-type": "application/json", ...authHeader },
      body: JSON.stringify({ email: removedProfile.email, roleName: "Viewer" }),
    });

    const deleteRes = await app.request(
      `/api/v1/admin/whitelist/${encodeURIComponent(removedProfile.email)}`,
      { method: "DELETE", headers: authHeader },
    );
    expect(deleteRes.status).toBe(204);

    const loginRes = await loginAs(removedProfile);
    expect(loginRes.status).toBe(202);
    const body = (await loginRes.json()) as PendingResponse;
    expect(body.status).toBe("pending");
  });

  it("lists Users filtered by status (requires admin.users.view)", async () => {
    const owner = (await (await loginAs(OWNER_PROFILE)).json()) as ApprovedResponse;
    const authHeader = { authorization: `Bearer ${owner.accessToken}` };

    const pendingProfile = {
      sub: `google-list-pending-${randomUUID()}`,
      email: `list-pending-${randomUUID()}@example.com`,
      name: "List Pending",
      picture: "https://example.com/avatar.png",
    };
    const pendingLogin = (await (await loginAs(pendingProfile)).json()) as PendingResponse;

    const pendingRes = await app.request("/api/v1/admin/users?status=pending", { headers: authHeader });
    expect(pendingRes.status).toBe(200);
    const pendingList = (await pendingRes.json()) as Array<{ id: string; status: string }>;
    expect(pendingList.some((u) => u.id === pendingLogin.userId && u.status === "pending")).toBe(true);

    const approvedRes = await app.request("/api/v1/admin/users?status=approved", { headers: authHeader });
    const approvedList = (await approvedRes.json()) as Array<{ id: string; status: string }>;
    expect(approvedList.some((u) => u.id === pendingLogin.userId)).toBe(false);
    expect(approvedList.every((u) => u.status === "approved")).toBe(true);

    const allRes = await app.request("/api/v1/admin/users", { headers: authHeader });
    const allList = (await allRes.json()) as Array<{ id: string }>;
    expect(allList.some((u) => u.id === pendingLogin.userId)).toBe(true);
  });

  it("lets an Owner query a Role's current rules and the KNOWN_RULES catalog (ticket #21)", async () => {
    const owner = (await (await loginAs(OWNER_PROFILE)).json()) as ApprovedResponse;
    const authHeader = { authorization: `Bearer ${owner.accessToken}` };

    const role = await createRole(`Rule-Query-${randomUUID()}`);
    trackRoleId(role.id);
    await app.request(`/api/v1/admin/roles/${role.id}/rules`, {
      method: "POST",
      headers: { "content-type": "application/json", ...authHeader },
      body: JSON.stringify({ rule: "some.query.rule" }),
    });

    const roleRulesRes = await app.request(`/api/v1/admin/roles/${role.id}/rules`, { headers: authHeader });
    expect(roleRulesRes.status).toBe(200);
    const roleRules = (await roleRulesRes.json()) as string[];
    expect(roleRules).toContain("some.query.rule");

    const knownRulesRes = await app.request("/api/v1/admin/rules", { headers: authHeader });
    expect(knownRulesRes.status).toBe(200);
    const knownRules = (await knownRulesRes.json()) as Array<{ rule: string; description: string }>;
    expect(knownRules.some((r) => r.rule === "admin.catCare.viewAll")).toBe(true);
    expect(knownRules.every((r) => typeof r.description === "string" && r.description.length > 0)).toBe(
      true,
    );
  });

  it("forbids a SuperAdmin (no rbac.roles.manage) from querying rules", async () => {
    const superAdminProfile = {
      sub: `google-superadmin-rules-${randomUUID()}`,
      email: `superadmin-rules-${randomUUID()}@example.com`,
      name: "SuperAdmin for rule query test",
      picture: "https://example.com/avatar.png",
    };
    const superAdmin = await loginWithRole(superAdminProfile, "SuperAdmin");
    const authHeader = { authorization: `Bearer ${superAdmin.accessToken}` };

    const role = await createRole(`Rule-Query-Forbidden-${randomUUID()}`);
    trackRoleId(role.id);

    const roleRulesRes = await app.request(`/api/v1/admin/roles/${role.id}/rules`, { headers: authHeader });
    expect(roleRulesRes.status).toBe(403);

    const knownRulesRes = await app.request("/api/v1/admin/rules", { headers: authHeader });
    expect(knownRulesRes.status).toBe(403);
  });
});
