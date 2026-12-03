import { randomUUID } from "node:crypto";
import { vi } from "vitest";
import app from "../../app.js";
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

export async function cleanupAdminTestData(options: { includeShared: boolean }) {
  const emails = [...createdEmails].filter((email) => options.includeShared || !SHARED_EMAILS.has(email));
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

export function setCurrentProfile(profile: typeof OWNER_PROFILE) {
  currentProfile = profile;
  createdEmails.add(profile.email);
}

export function stubGoogleFetch() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input.toString();

      if (url.startsWith("https://oauth2.googleapis.com/token")) {
        return new Response(JSON.stringify({ access_token: "fake-google-access-token" }), { status: 200 });
      }

      if (url.startsWith("https://www.googleapis.com/oauth2/v3/userinfo")) {
        return new Response(JSON.stringify(currentProfile), { status: 200 });
      }

      throw new Error(`unexpected fetch to ${url}`);
    }),
  );
}

export function extractState(location: string): string {
  return new URL(location).searchParams.get("state") ?? "";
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

// ADR-0008:callback 現在是 302 導回 Admin Dashboard(pending 帶 userId,approved 帶一次性
// exchange code),不再直接回 JSON token。這支 helper 把「導轉 → (approved 才需要)拿 code
// 換 token」包起來,回傳跟改版前一樣形狀的 Response,讓其餘既有測試不用大改。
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

// 申請 → 用 Owner 核准指定的 roleName → 用同一個 profile 再登入一次拿 token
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

// ticket #20 的 gateway route 測試需要真的 cat-care 資料——透過 auth 的 Player 登入
// (跟 admin 的 User 登入是完全不同的端點)+ catCare.access 授權 + cat-care 自己的 API 建資料,
// 不直接碰 cat-care 的 repository,走真實流程。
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

  // cat-care 登入即自動授權 catCare.access(ticket #28),第一次就會直接成功,不用先手動 grant。
  const attempt = await attemptPlayerLogin();
  const location = attempt.headers.get("location") ?? "";
  const accessToken = new URL(location).searchParams.get("accessToken") ?? "";
  const { playerId } = await verifyPlayerAccessToken(accessToken);
  createdPlayerIds.add(playerId);

  return { playerId, accessToken, profile: playerProfile };
}
