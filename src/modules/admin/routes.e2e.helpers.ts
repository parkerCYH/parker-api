import { randomUUID } from "node:crypto";
import app from "../../app.js";
import { extractState, stubGoogleFetch as stubGoogleFetchWith } from "../../shared/google-login-stub.e2e.helpers.js";
import { verifyPlayerAccessToken } from "../auth/index.js";
import { deletePlayerRowsById } from "../auth/testing.js";
import { cleanupCatCareRows } from "../cat-care/testing.js";
import { deleteRole } from "../rbac/index.js";
import { cleanupHouseUserRows, findUserRowsByEmail } from "./testing.js";

export const OWNER_PROFILE = {
  sub: `google-owner-${randomUUID()}`,
  email: `owner-${randomUUID()}@example.com`,
  name: "Bootstrap Owner",
  picture: "https://example.com/avatar.png",
};

export const APPLICANT_PROFILE = {
  sub: `google-applicant-${randomUUID()}`,
  email: `applicant-${randomUUID()}@example.com`,
  name: "Pending Applicant",
  picture: "https://example.com/avatar.png",
};

let currentProfile = OWNER_PROFILE;

const SHARED_EMAILS = new Set([OWNER_PROFILE.email, APPLICANT_PROFILE.email]);
const createdEmails = new Set<string>();
const createdPlayerIds = new Set<string>();
const createdCatIds = new Set<string>();
const createdRoleIds = new Set<string>();

export function trackCatId(id: string) {
  createdCatIds.add(id);
}

export function trackRoleId(id: string) {
  createdRoleIds.add(id);
}

async function deleteTrackedData(emails: string[]) {
  const userIds: string[] = [];
  for (const email of emails) {
    for (const row of await findUserRowsByEmail(email)) userIds.push(row.id);
  }
  const catIds = [...createdCatIds];
  const playerIds = [...createdPlayerIds];
  const roleIds = [...createdRoleIds];
  createdCatIds.clear();
  createdPlayerIds.clear();
  createdRoleIds.clear();
  for (const email of emails) createdEmails.delete(email);
  await cleanupCatCareRows({ catIds, playerIds });
  await deletePlayerRowsById(playerIds);
  await cleanupHouseUserRows({ emails, userIds });
  for (const roleId of roleIds) await deleteRole(roleId);
}

export async function cleanupAdminAfterEach() {
  await deleteTrackedData([...createdEmails].filter((email) => !SHARED_EMAILS.has(email)));
}

export async function cleanupAdminAfterAll() {
  await deleteTrackedData([...createdEmails]);
}

export function setCurrentProfile(profile: typeof OWNER_PROFILE) {
  currentProfile = profile;
  createdEmails.add(profile.email);
}

export function stubGoogleFetch() {
  stubGoogleFetchWith(() => currentProfile);
}

export interface PendingResponse {
  status: "pending";
  userId: string;
}

export interface ApprovedResponse {
  status: "approved";
  accessToken: string;
  refreshToken: string;
  user: { id: string; email: string; name: string; avatarUrl?: string };
}

export function parseAdminCallbackRedirect(location: string) {
  const url = new URL(location);
  return {
    status: url.searchParams.get("status"),
    code: url.searchParams.get("code"),
    userId: url.searchParams.get("userId"),
  };
}
export async function loginAs(profile: typeof OWNER_PROFILE): Promise<Response> {
  currentProfile = profile;
  createdEmails.add(profile.email);
  stubGoogleFetch();

  const startRes = await app.request("/api/v1/admin/login/google");
  const cookie = startRes.headers.get("set-cookie") ?? "";
  const state = extractState(startRes.headers.get("location") ?? "");

  const callbackRes = await app.request(`/api/v1/admin/login/google/callback?code=fake-code&state=${state}`, {
    headers: { cookie },
  });

  const redirect = parseAdminCallbackRedirect(callbackRes.headers.get("location") ?? "");

  if (redirect.status === "pending") {
    return new Response(JSON.stringify({ status: "pending", userId: redirect.userId }), { status: 202 });
  }

  const exchangeRes = await app.request("/api/v1/admin/login/exchange", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code: redirect.code }),
  });

  const session = (await exchangeRes.json()) as { accessToken: string; refreshToken: string; user: unknown };
  return new Response(JSON.stringify({ status: "approved", ...session }), { status: 200 });
}
export async function loginWithRole(profile: typeof OWNER_PROFILE, roleName: "Owner" | "SuperAdmin" | "Viewer") {
  const applicantLogin = (await (await loginAs(profile)).json()) as PendingResponse;
  const ownerLogin = (await (await loginAs(OWNER_PROFILE)).json()) as ApprovedResponse;

  await app.request(`/api/v1/admin/users/${applicantLogin.userId}/approve`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${ownerLogin.accessToken}`,
    },
    body: JSON.stringify({ roleName }),
  });

  return (await (await loginAs(profile)).json()) as ApprovedResponse;
}
export const CAT_CARE_REFERER = "http://test.cat-care.local/login";

export async function loginPlayerWithCatCareAccess() {
  const playerProfile = {
    sub: `google-player-${randomUUID()}`,
    email: `player-${randomUUID()}@example.com`,
    name: "Cat Care Player",
    picture: "https://example.com/avatar.png",
  };

  currentProfile = playerProfile;
  stubGoogleFetch();

  async function attemptPlayerLogin() {
    const startRes = await app.request("/api/v1/auth/google", { headers: { referer: CAT_CARE_REFERER } });
    const cookie = startRes.headers.get("set-cookie") ?? "";
    const state = extractState(startRes.headers.get("location") ?? "");

    return app.request(`/api/v1/auth/google/callback?code=fake-code&state=${state}`, {
      headers: { cookie },
    });
  }
  const attempt = await attemptPlayerLogin();
  const location = attempt.headers.get("location") ?? "";
  const accessToken = new URL(location).searchParams.get("accessToken") ?? "";
  const { playerId } = await verifyPlayerAccessToken(accessToken);
  createdPlayerIds.add(playerId);

  return { playerId, accessToken, profile: playerProfile };
}
