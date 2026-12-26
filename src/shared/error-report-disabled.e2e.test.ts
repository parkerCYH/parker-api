import * as Sentry from "@sentry/node";
import { afterAll, describe, expect, it, vi } from "vitest";
import app from "../app.js";
import { env } from "./env.js";
import { failNextRequestRecord } from "../modules/usage-log/testing.js";

const CONTEXT = Symbol.for("@vercel/request-context");

afterAll(() => {
  delete (globalThis as Record<symbol, unknown>)[CONTEXT];
  vi.restoreAllMocks();
});

describe("沒設 SENTRY_DSN 時的錯誤回報", () => {
  it("500 照常回應,不啟動 Sentry、不登記送出", async () => {
    const registered: unknown[] = [];
    (globalThis as Record<symbol, unknown>)[CONTEXT] = {
      get: () => ({ waitUntil: (promise: unknown) => void registered.push(promise) }),
    };
    vi.spyOn(console, "error").mockImplementation(() => {});
    failNextRequestRecord();

    expect(env.SENTRY_DSN).toBeFalsy();
    expect((await app.request("/api/v1/admin/roles")).status).toBe(500);
    expect(Sentry.getClient()).toBeUndefined();
    expect(registered).toEqual([]);
  });
});
