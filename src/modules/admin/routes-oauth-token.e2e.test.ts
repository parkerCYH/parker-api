import { randomBytes } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import app from "../../app.js";
import { registerOAuthClient } from "../auth/index.js";
import { deleteOAuthClientRows, insertAccessToken } from "../auth/testing.js";
import { createHouseUser, deleteHouseUsers } from "./house-player.js";

const userIds: string[] = [];
const clientIds: string[] = [];

afterAll(async () => {
  await deleteOAuthClientRows(clientIds);
  if (userIds.length > 0) await deleteHouseUsers(userIds);
});

async function newHouseUser(status: "approved" | "pending" = "approved") {
  const user = await createHouseUser({ status, rules: status === "approved" ? ["admin.users.view"] : [] });
  userIds.push(user.userId);
  return user;
}

function call(path: string, token: string, method = "GET") {
  return app.request(path, { method, headers: { authorization: `Bearer ${token}` } });
}

describe("後台的標準登入 token", () => {
  it("有 Role 的人拿後台 token 進得去,登出後回 401", async () => {
    const user = await newHouseUser();
    const token = user.sessionToken!;
    expect((await call("/api/v1/admin/me", token)).status).toBe(200);
    expect((await call("/api/v1/admin/users", token)).status).toBe(200);
    expect((await call("/api/v1/auth/logout", token, "POST")).status).toBeLessThan(300);
    expect((await call("/api/v1/admin/me", token)).status).toBe(401);
  });

  it("發給別的 app 的 token 打後台 API 被擋,就算是有 Role 的同一個人", async () => {
    const user = await newHouseUser();
    const other = await registerOAuthClient({ name: "other-app", redirectUris: ["https://other.example.com/callback"] });
    clientIds.push(other.clientId);
    const token = randomBytes(32).toString("base64url");
    await insertAccessToken({ token, clientId: other.clientId, userId: user.userId });
    expect((await call("/api/v1/admin/me", token)).status).toBe(401);
  });

  it("後台 token 不能拿去當 Player 的登入", async () => {
    const user = await newHouseUser();
    expect((await call("/api/v1/auth/me", user.sessionToken!)).status).toBe(401);
  });
});
