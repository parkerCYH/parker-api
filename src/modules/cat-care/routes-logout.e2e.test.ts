import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import app from "../../app.js";
import {
  CAT_CARE_REFERER,
  AUTHORIZED_PROFILE,
  loginPlayer,
  cleanupCatCareRoutesAfterEach,
  cleanupCatCareRoutesAfterAll,
} from "./routes.e2e.helpers.js";

function bearer(token: string) {
  return { authorization: `Bearer ${token}` };
}

describe("logout revokes access to protected cat-care API", () => {
  afterEach(async () => {
    vi.unstubAllGlobals();
    await cleanupCatCareRoutesAfterEach();
  });

  afterAll(async () => {
    await cleanupCatCareRoutesAfterAll();
  });

  it("returns 401 on cat-care API after logout while another session keeps working", async () => {
    const first = await loginPlayer(AUTHORIZED_PROFILE, CAT_CARE_REFERER, "catCare.access");
    const second = await loginPlayer(AUTHORIZED_PROFILE, CAT_CARE_REFERER, "catCare.access");

    expect((await app.request("/api/v1/cat-care/cats", { headers: bearer(first.accessToken) })).status).toBe(200);
    const out = await app.request("/api/v1/auth/logout", { method: "POST", headers: bearer(first.accessToken) });
    expect(out.status).toBe(204);
    expect((await app.request("/api/v1/cat-care/cats", { headers: bearer(first.accessToken) })).status).toBe(401);
    expect((await app.request("/api/v1/cat-care/cats", { headers: bearer(second.accessToken) })).status).toBe(200);
  });
});
