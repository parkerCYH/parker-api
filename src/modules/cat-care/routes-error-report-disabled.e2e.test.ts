import * as Sentry from "@sentry/node";
import { afterAll, describe, expect, it, vi } from "vitest";
import app from "../../app.js";
import * as catRepo from "./repository.js";
import { env } from "../../shared/env.js";
import { cleanupCatCareRoutesAfterAll, newCatCarePlayer } from "./routes.e2e.helpers.js";

const CONTEXT = Symbol.for("@vercel/request-context");

afterAll(async () => {
  delete (globalThis as Record<symbol, unknown>)[CONTEXT];
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await cleanupCatCareRoutesAfterAll();
});

describe("#136 驗收:沒設 SENTRY_DSN", () => {
  it("500 與 eve 502 照常回應,不啟動 Sentry、不登記任何送出", async () => {
    const { accessToken } = await newCatCarePlayer("error-report-off");
    const headers = { authorization: `Bearer ${accessToken}`, "content-type": "application/json" };
    const post = (path: string, body: unknown) =>
      app.request(`/api/v1/cat-care${path}`, { method: "POST", headers, body: JSON.stringify(body) });
    const catId = ((await (await post("/cats", { name: "cat" })).json()) as { id: string }).id;
    const conversationId = ((await (await post(`/cats/${catId}/conversations`, {})).json()) as { id: string }).id;
    const flushed: unknown[] = [];
    (globalThis as Record<symbol, unknown>)[CONTEXT] = {
      get: () => ({
        waitUntil: (promise: Promise<unknown>) => void promise.then((value) => typeof value === "boolean" && flushed.push(value)),
      }),
    };
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(catRepo, "createCat").mockRejectedValueOnce(new Error("boom"));
    vi.stubGlobal("fetch", async () => new Response("", { status: 500 }));

    expect(env.SENTRY_DSN).toBeUndefined();
    expect((await post("/cats", { name: "cat" })).status).toBe(500);
    expect((await post(`/cats/${catId}/conversations/${conversationId}/messages`, { content: "x" })).status).toBe(502);
    await new Promise((resolve) => setTimeout(resolve, 300));

    expect(Sentry.getClient()).toBeUndefined();
    expect(flushed).toEqual([]);
  });
});
