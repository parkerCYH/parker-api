import { createHash, randomBytes, randomUUID } from "node:crypto";
import app from "../../app.js";
import { cookieHeaderFrom, extractState, runGoogleLogin, stubGoogleFetch as stubGoogleFetchWith } from "../../shared/google-login-stub.e2e.helpers.js";
import { registerOAuthClient, verifySessionToken } from "../auth/index.js";
import { deleteOAuthClientRows, deletePlayerRowsById, findPlayerRowsByEmail } from "../auth/testing.js";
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
    for (const row of await findPlayerRowsByEmail(email)) createdPlayerIds.add(row.id);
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
  if (adminClient) await deleteOAuthClientRows([(await adminClient).clientId]);
  adminClient = undefined;
}

export function trackEmail(email: string) {
  createdEmails.add(email);
}

export function setCurrentProfile(profile: typeof OWNER_PROFILE) {
  currentProfile = profile;
  createdEmails.add(profile.email);
}

export function stubGoogleFetch() {
  stubGoogleFetchWith(() => currentProfile);
}

export interface ApprovedResponse {
  accessToken: string;
  user: { id: string; email: string; name: string; avatarUrl?: string; status: string };
}

const REDIRECT_URI = "https://test.admin.local/auth/callback";
const OAUTH_BASE = "/api/v1/auth/better/oauth2";
let adminClient: Promise<{ clientId: string; clientSecret: string }> | undefined;

function locationOf(response: Response): URL {
  return new URL(response.headers.get("location") ?? "", "http://localhost");
}

export async function signInToAdmin(profile: typeof OWNER_PROFILE) {
  setCurrentProfile(profile);
  stubGoogleFetch();
  adminClient ??= registerOAuthClient({ name: "parker-admin", redirectUris: [REDIRECT_URI] });
  const client = await adminClient;
  const verifier = randomBytes(32).toString("base64url");
  const query = new URLSearchParams({
    client_id: client.clientId,
    redirect_uri: REDIRECT_URI,
    response_type: "code",
    scope: "openid profile email",
    state: "app-state",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
  });
  const authorize = await app.request(`${OAUTH_BASE}/authorize?${query}`, { headers: { "sec-fetch-mode": "navigate" } });
  const toGoogle = locationOf(authorize);
  const start = await app.request(`${toGoogle.pathname}${toGoogle.search}`);
  const callback = await app.request(
    `/api/v1/auth/better/callback/google?code=fake&state=${extractState(locationOf(start).toString())}`,
    { headers: { cookie: cookieHeaderFrom(start), "sec-fetch-mode": "navigate" } },
  );
  const token = await app.request(`${OAUTH_BASE}/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      redirect_uri: REDIRECT_URI,
      client_id: client.clientId,
      client_secret: client.clientSecret,
      code: locationOf(callback).searchParams.get("code") ?? "",
      code_verifier: verifier,
    }).toString(),
  });
  const { access_token: accessToken } = (await token.json()) as { access_token: string };
  const me = await app.request("/api/v1/admin/me", { headers: { authorization: `Bearer ${accessToken}` } });
  return { accessToken, me };
}

export async function loginAs(profile: typeof OWNER_PROFILE): Promise<ApprovedResponse> {
  const { accessToken, me } = await signInToAdmin(profile);
  if (me.status !== 200) throw new Error(`admin sign-in refused with ${me.status}`);
  return { accessToken, user: (await me.json()) as ApprovedResponse["user"] };
}

export async function loginWithRole(profile: typeof OWNER_PROFILE, roleName: string) {
  const owner = await loginAs(OWNER_PROFILE);
  setCurrentProfile(profile);
  const invited = await app.request("/api/v1/admin/whitelist", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${owner.accessToken}` },
    body: JSON.stringify({ email: profile.email, roleName }),
  });
  if (!invited.ok) throw new Error(`whitelist invite failed with ${invited.status}`);
  return loginAs(profile);
}
export const CAT_CARE_REFERER = "http://test.cat-care.local/login";

export const WEATHER_REFERER = "http://test.weather.local/login";

export async function loginPlayerWithCatCareAccess() {
  return loginPlayerFrom(CAT_CARE_REFERER);
}

export async function loginPlayerFrom(referer: string) {
  const playerProfile = {
    sub: `google-player-${randomUUID()}`,
    email: `player-${randomUUID()}@example.com`,
    name: "Legacy Login Player",
    picture: "https://example.com/avatar.png",
  };

  currentProfile = playerProfile;
  stubGoogleFetch();

  const result = await runGoogleLogin((path, init) => app.request(path, init), {
    startPath: "/api/v1/auth/google",
    referer,
  });
  const target = new URL(result.complete?.headers.get("location") ?? "");
  const exchange = await app.request("/api/v1/auth/exchange", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code: target.searchParams.get("code") ?? "" }),
  });
  const { sessionToken: accessToken } = (await exchange.json()) as { sessionToken: string };
  const session = await verifySessionToken(accessToken);
  const playerId = session?.playerId ?? "";
  createdPlayerIds.add(playerId);

  return { playerId, accessToken, profile: playerProfile };
}
