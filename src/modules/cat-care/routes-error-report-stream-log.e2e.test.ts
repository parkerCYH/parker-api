import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { serve } from "@hono/node-server";
import { afterAll, describe, expect, it, vi } from "vitest";
import app from "../../app.js";
import * as catRepo from "./repository.js";
import { cleanupCatCareRoutesAfterAll, newCatCarePlayer } from "./routes.e2e.helpers.js";

const BASE = "/api/v1/cat-care";
const printed: unknown[][] = [];
const output = () => printed.flat().map((value) => (value instanceof Error ? `${value.stack} ${JSON.stringify(value)} ${String(value.cause)}` : String(value))).join("\n");

cleanupCatCareRoutesAfterAll();
afterAll(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("伺服器實際送出聊天串流時的紀錄", () => {
  it("串流結束後存訊息失敗:有錯誤代碼,沒有對話內容", async () => {
    const { accessToken } = await newCatCarePlayer("error-report-stream-log");
    const headers = { authorization: `Bearer ${accessToken}`, "content-type": "application/json" };
    const post = async (path: string, body: object) =>
      (await (await app.request(`${BASE}${path}`, { method: "POST", headers, body: JSON.stringify(body) })).json()) as { id: string };
    const cat = await post("/cats", { name: "串流紀錄" });
    const conversation = await post(`/cats/${cat.id}/conversations`, {});

    const createMessage = catRepo.createMessage;
    vi.spyOn(catRepo, "createMessage")
      .mockImplementationOnce(createMessage)
      .mockImplementationOnce(async (input) => createMessage({ ...input, content: `${input.content}\u0000` }));
    vi.stubGlobal("fetch", async () => new Response("reply-SECRET"));
    for (const method of ["error", "warn", "log", "info"] as const) {
      vi.spyOn(console, method).mockImplementation((...values) => void printed.push(values));
    }

    const server = serve({ fetch: app.fetch, port: 0 });
    await new Promise((resolve) => server.once("listening", resolve));
    const { port } = server.address() as AddressInfo;
    await new Promise<void>((resolve) => {
      const client = request({ host: "127.0.0.1", port, method: "POST", path: `${BASE}/cats/${cat.id}/conversations/${conversation.id}/messages`, headers }, (res) => {
        res.resume();
        res.on("close", () => resolve());
      });
      client.on("error", () => resolve());
      client.end(JSON.stringify({ content: "ask-SECRET" }));
    });
    await vi.waitFor(() => expect(output()).toContain("22021"), { timeout: 5000 });
    await new Promise((resolve) => setTimeout(resolve, 500));
    server.close();

    for (const leak of ["SECRET", "params:"]) expect(output()).not.toContain(leak);
  });
});
