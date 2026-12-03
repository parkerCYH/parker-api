import { randomUUID } from "node:crypto";
import app from "../../app.js";
import { extractState, stubGoogleFetch as stubGoogleFetchWith } from "../../shared/google-login-stub.e2e.helpers.js";
import { grantAccess, verifyPlayerAccessToken } from "../auth/index.js";
import { deletePlayerRowsById } from "../auth/testing.js";
import { cleanupCatCareRows, findCatIdsOfPlayers } from "./testing.js";

export const CAT_CARE_REFERER = "http://test.cat-care.local/login";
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

const deferredCatIds = new Set<string>();

async function deletePlayers(playerIds: string[], catIds: string[]) {
  await cleanupCatCareRows({ catIds, playerIds });
  await deletePlayerRowsById(playerIds);
}

export async function cleanupCatCareRoutesAfterEach() {
  const playerIds = [...extraPlayerIds];
  extraPlayerIds.clear();
  for (const catId of await findCatIdsOfPlayers(playerIds)) deferredCatIds.add(catId);
  await deletePlayers(playerIds, []);
}

export async function cleanupCatCareRoutesAfterAll() {
  const playerIds = [...extraPlayerIds, ...sharedPlayerIds];
  extraPlayerIds.clear();
  sharedPlayerIds.clear();
  for (const catId of await findCatIdsOfPlayers(playerIds)) deferredCatIds.add(catId);
  const catIds = [...deferredCatIds];
  deferredCatIds.clear();
  await deletePlayers(playerIds, catIds);
}

export function setCurrentProfile(profile: typeof AUTHORIZED_PROFILE) {
  currentProfile = profile;
}

export function stubGoogleFetch() {
  stubGoogleFetchWith(() => currentProfile);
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
