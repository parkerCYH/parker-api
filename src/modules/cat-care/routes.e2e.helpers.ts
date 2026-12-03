import { randomUUID } from "node:crypto";
import { vi } from "vitest";
import app from "../../app.js";
import { grantAccess, verifyPlayerAccessToken } from "../auth/index.js";
import { deletePlayerRowsById } from "../auth/testing.js";
import { cleanupCatCareRows, findCatIdsOfPlayers } from "./testing.js";

export const CAT_CARE_REFERER = "http://test.cat-care.local/login";
// 另一個跟 catCare 無關的 app,用來證明「登入成功、拿到有效 token」不等於「對 catCare 有權限」
export const OTHER_APP_REFERER = "http://test.other-app.local/login";

export const AUTHORIZED_PROFILE = {
  sub: `google-player-${randomUUID()}`,
  email: `player-${randomUUID()}@example.com`,
  name: "Cat Owner",
  picture: "https://example.com/avatar.png",
};

export const UNAUTHORIZED_PROFILE = {
  sub: `google-noaccess-${randomUUID()}`,
  email: `noaccess-${randomUUID()}@example.com`,
  name: "No Access Player",
  picture: "https://example.com/avatar.png",
};

let currentProfile = AUTHORIZED_PROFILE;

const SHARED_PROFILES = new Set<string>([AUTHORIZED_PROFILE.email, UNAUTHORIZED_PROFILE.email]);
const sharedPlayerIds = new Set<string>();
const extraPlayerIds = new Set<string>();

async function trackPlayer(accessToken: string, shared: boolean) {
  if (!accessToken) return;
  const { playerId } = await verifyPlayerAccessToken(accessToken);
  (shared ? sharedPlayerIds : extraPlayerIds).add(playerId);
}

const pendingCatIds = new Set<string>();

export async function cleanupCatCareRoutesData(options: { includeShared: boolean }) {
  const playerIds = [...extraPlayerIds, ...(options.includeShared ? sharedPlayerIds : [])];
  extraPlayerIds.clear();
  if (options.includeShared) sharedPlayerIds.clear();
  for (const catId of await findCatIdsOfPlayers(playerIds)) pendingCatIds.add(catId);
  if (options.includeShared) {
    const catIds = [...pendingCatIds];
    pendingCatIds.clear();
    await cleanupCatCareRows({ catIds, playerIds });
  } else {
    await cleanupCatCareRows({ catIds: [], playerIds });
  }
  await deletePlayerRowsById(playerIds);
}

export function setCurrentProfile(profile: typeof AUTHORIZED_PROFILE) {
  currentProfile = profile;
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

export interface ForbiddenLoginResponse {
  error: string;
  playerId: string;
}

export async function attemptLogin(referer: string) {
  stubGoogleFetch();

  const startRes = await app.request("/api/v1/auth/google", { headers: { referer } });
  const cookie = startRes.headers.get("set-cookie") ?? "";
  const state = extractState(startRes.headers.get("location") ?? "");

  return app.request(`/api/v1/auth/google/callback?code=fake-code&state=${state}`, {
    headers: { cookie },
  });
}

// 先登入一次拿到 playerId,granting 之後的規則,再登入一次拿到真正的 token——跟
// auth/admin module 的 e2e 測試同一套模式(ADR-0006)。cat-care 登入即自動授權
// catCare.access(ticket #28)之後,第一次就會直接成功,不會被擋,所以這裡要能處理
// 兩種結果:403(該 app 仍要人工授予,例如 otherApp)或直接 302 成功。
export async function loginPlayer(profile: typeof AUTHORIZED_PROFILE, referer: string, rule: string) {
  currentProfile = profile;

  const first = await attemptLogin(referer);

  if (first.status !== 403) {
    const location = first.headers.get("location") ?? "";
    const params = new URL(location).searchParams;
    const accessToken = params.get("accessToken") ?? "";
    await trackPlayer(accessToken, SHARED_PROFILES.has(profile.email));
    return { accessToken, playerId: "" };
  }

  const { playerId } = (await first.json()) as ForbiddenLoginResponse;
  await grantAccess(playerId, rule);

  const res = await attemptLogin(referer);
  const location = res.headers.get("location") ?? "";
  const params = new URL(location).searchParams;
  const accessToken = params.get("accessToken") ?? "";
  await trackPlayer(accessToken, SHARED_PROFILES.has(profile.email));

  return { accessToken, playerId };
}

export interface CatResponse {
  id: string;
  name: string;
  birthdate?: string | null;
  notes?: string | null;
  createdAt: string;
  chipPlayerId?: string | null;
}

// 建一個全新、有 catCare.access 的 Player,給邀請/退出/晶片轉移這類需要「另一個真人」的測試用。
export async function newCatCarePlayer(label: string) {
  const profile = {
    sub: `google-${label}-${randomUUID()}`,
    email: `${label}-${randomUUID()}@example.com`,
    name: label,
    picture: "https://example.com/avatar.png",
  };
  const login = await loginPlayer(profile, CAT_CARE_REFERER, "catCare.access");
  return { ...login, profile };
}
