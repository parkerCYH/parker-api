import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import app from "../../app.js";
import { env } from "../../shared/env.js";
import { listRoles } from "../rbac/index.js";
import { findUserRowById, findUserRowsByEmail } from "./testing.js";
import {
  OWNER_PROFILE,
  PendingResponse,
  ApprovedResponse,
  loginAs,
  cleanupAdminAfterEach,
  cleanupAdminAfterAll,
} from "./routes.e2e.helpers.js";

vi.mock("../../shared/env.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../shared/env.js")>();
  return { env: { ...actual.env } };
});

const mutableEnv = env as { -readonly [K in keyof typeof env]: (typeof env)[K] };

function newProfile(label: string) {
  return {
    sub: `google-${label}-${randomUUID()}`,
    email: `${label}-${randomUUID()}@example.com`,
    name: label,
    picture: "https://example.com/avatar.png",
  };
}

async function loginOwner() {
  return (await (await loginAs(OWNER_PROFILE)).json()) as ApprovedResponse;
}

describe("admin routes apply or login", () => {
  beforeAll(() => {
    mutableEnv.SUPER_ADMIN_EMAILS = OWNER_PROFILE.email;
  });

  afterEach(async () => {
    mutableEnv.SUPER_ADMIN_EMAILS = OWNER_PROFILE.email;
    vi.unstubAllGlobals();
    await cleanupAdminAfterEach();
  });

  afterAll(async () => {
    await cleanupAdminAfterAll();
  });

  it("records the whitelist creator as approver on a whitelisted first login", async () => {
    const owner = await loginOwner();
    const invited = newProfile("approver");

    const addRes = await app.request("/api/v1/admin/whitelist", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${owner.accessToken}` },
      body: JSON.stringify({ email: invited.email, roleName: "Viewer" }),
    });
    expect(addRes.ok).toBe(true);

    const res = await loginAs(invited);
    expect(res.status).toBe(200);
    const body = (await res.json()) as ApprovedResponse;
    expect((await findUserRowById(body.user.id))?.approvedBy).toBe(owner.user.id);
  });

  it("bootstraps an Owner when SUPER_ADMIN_EMAILS differs in case and has spaces after commas", async () => {
    const profile = newProfile("mixed-case");
    mutableEnv.SUPER_ADMIN_EMAILS = `${OWNER_PROFILE.email}, ${profile.email.toUpperCase()}`;

    const res = await loginAs(profile);

    expect(res.status).toBe(200);
    const body = (await res.json()) as ApprovedResponse;
    const ownerRole = (await listRoles()).find((role) => role.name === "Owner");
    expect((await findUserRowById(body.user.id))?.roleId).toBe(ownerRole?.id);
  });

  it("lets a rejected User in after their email is added to SUPER_ADMIN_EMAILS", async () => {
    const owner = await loginOwner();
    const profile = newProfile("rejected");
    const { userId } = (await (await loginAs(profile)).json()) as PendingResponse;

    const rejectRes = await app.request(`/api/v1/admin/users/${userId}/reject`, {
      method: "POST",
      headers: { authorization: `Bearer ${owner.accessToken}` },
    });
    expect(rejectRes.ok).toBe(true);
    mutableEnv.SUPER_ADMIN_EMAILS = `${OWNER_PROFILE.email},${profile.email}`;

    const res = await loginAs(profile);

    expect(res.status).toBe(200);
    const ownerRole = (await listRoles()).find((role) => role.name === "Owner");
    expect((await findUserRowById(userId))?.roleId).toBe(ownerRole?.id);
    expect((await findUserRowById(userId))?.rejectedAt).toBeNull();
    expect(await findUserRowsByEmail(profile.email)).toHaveLength(1);
  });
});
