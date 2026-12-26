import { afterEach, describe, expect, it } from "vitest";
import app from "../../app.js";
import { verifySessionToken } from "../auth/index.js";
import { deletePlayerRowsById } from "../auth/testing.js";
import { deleteRole } from "../rbac/index.js";
import { cleanupHouseUserRows } from "./testing.js";

const playerIds: string[] = [];
const userIds: string[] = [];
const roleIds: string[] = [];

function post(path: string, body: unknown) {
  return app.request(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function get(path: string, token: string) {
  return app.request(path, { headers: { authorization: `Bearer ${token}` } });
}

afterEach(async () => {
  await cleanupHouseUserRows({ emails: [], userIds });
  for (const roleId of roleIds) await deleteRole(roleId).catch(() => undefined);
  await deletePlayerRowsById(playerIds);
  playerIds.length = 0;
  userIds.length = 0;
  roleIds.length = 0;
});

describe("session from the create API after the delete API", () => {
  it("a Player token works, then returns 401 once the Player delete API removes it", async () => {
    const created = (await (await post("/api/v1/auth/house-player", {})).json()) as {
      playerId: string;
      sessionToken: string;
    };
    playerIds.push(created.playerId);
    expect((await verifySessionToken(created.sessionToken))?.playerId).toBe(created.playerId);
    const res = await post("/api/v1/auth/house-player/delete", { playerIds: [created.playerId] });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ deleted: 1 });
    expect(await verifySessionToken(created.sessionToken)).toBeFalsy();
  });

  it("a User token works, then returns 401 once the User delete API removes it", async () => {
    const created = (await (
      await post("/api/v1/admin/house-player", { status: "approved", rules: ["admin.users.view"] })
    ).json()) as { userId: string; roleId: string; sessionToken: string };
    userIds.push(created.userId);
    roleIds.push(created.roleId);
    expect((await get("/api/v1/admin/users", created.sessionToken)).status).toBe(200);
    const res = await post("/api/v1/admin/house-player/delete", { userIds: [created.userId] });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ deleted: 1 });
    expect((await get("/api/v1/admin/users", created.sessionToken)).status).toBe(401);
  });
});
