import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./credential-login.js", () => ({
  signInWithPassword: vi.fn(),
  revokeSessionToken: vi.fn(),
}));

import { revokeSessionToken, signInWithPassword } from "./credential-login.js";
import { loginHousePlayer } from "./house-player.js";

const signIn = vi.mocked(signInWithPassword);
const revoke = vi.mocked(revokeSessionToken);

describe("loginHousePlayer policy", () => {
  beforeEach(() => {
    signIn.mockReset();
    revoke.mockReset();
  });

  it("returns invalid_credentials without consulting the policy when the password check fails", async () => {
    signIn.mockResolvedValue(undefined);
    const policy = vi.fn();
    const result = await loginHousePlayer({ email: "a@b.c", password: "x", app: "catCare" }, policy);
    expect(result).toEqual({ kind: "invalid_credentials" });
    expect(policy).not.toHaveBeenCalled();
    expect(revoke).not.toHaveBeenCalled();
  });

  it("returns the session token when the policy allows the app", async () => {
    signIn.mockResolvedValue({ playerId: "p1", sessionToken: "token-1" });
    const policy = vi.fn().mockResolvedValue("ok");
    const result = await loginHousePlayer({ email: "a@b.c", password: "x", app: "catCare" }, policy);
    expect(result).toEqual({ kind: "ok", playerId: "p1", sessionToken: "token-1" });
    expect(policy).toHaveBeenCalledWith("p1", "catCare");
    expect(revoke).not.toHaveBeenCalled();
  });

  it("revokes the fresh session and reports forbidden_app when the policy blocks the app", async () => {
    signIn.mockResolvedValue({ playerId: "p2", sessionToken: "token-2" });
    const policy = vi.fn().mockResolvedValue("forbidden_app");
    const result = await loginHousePlayer({ email: "a@b.c", password: "x", app: "other" }, policy);
    expect(result).toEqual({ kind: "forbidden_app", playerId: "p2" });
    expect(revoke).toHaveBeenCalledWith("token-2");
  });
});
