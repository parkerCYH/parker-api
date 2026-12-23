import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as Sentry from "@sentry/node";
import app from "../../app.js";
import { cleanupCatCareRoutesAfterAll, newCatCarePlayer } from "./routes.e2e.helpers.js";

vi.mock("@sentry/node", () => ({ init: vi.fn(), captureEvent: vi.fn(), flush: vi.fn(async () => true) }));
vi.mock("../../shared/env.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../shared/env.js")>();
  return { env: { ...actual.env, SENTRY_DSN: "https://key@example.invalid/1" } };
});

const printed: unknown[][] = [];
const output = () => printed.flat().map((value) => (value instanceof Error ? `${value.stack} ${JSON.stringify(value)} ${String(value.cause)}` : String(value))).join("\n");

beforeEach(() => {
  printed.length = 0;
  vi.mocked(Sentry.captureEvent).mockClear();
  for (const method of ["error", "warn", "log", "info"] as const) {
    vi.spyOn(console, method).mockImplementation((...values) => void printed.push(values));
  }
});

cleanupCatCareRoutesAfterAll();
afterAll(() => vi.restoreAllMocks());

describe("資料庫真的出錯時的紀錄", () => {
  it("API 的查詢錯誤:有錯誤代碼,沒有參數值", async () => {
    const { accessToken } = await newCatCarePlayer("error-report-query");
    const res = await app.request("/api/v1/cat-care/cats", {
      method: "POST",
      headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json" },
      body: JSON.stringify({ name: "SECRET王小明\nSECRET 'a' \"b\"\u0000" }),
    });
    expect(res.status).toBe(500);
    const sent = JSON.stringify(vi.mocked(Sentry.captureEvent).mock.calls);
    expect(sent).toContain("code=22021");
    expect(output()).toContain("code=22021");
    for (const leak of ["SECRET", "王小明", "params:"]) {
      expect(sent).not.toContain(leak);
      expect(output()).not.toContain(leak);
    }
  });

  it("登入元件自己印的查詢錯誤也沒有參數值", async () => {
    await app.request(`/api/v1/auth/better/callback/google?code=x&state=SECRET%00`);
    expect(output()).toContain("22021");
    for (const leak of ["SECRET", "params:"]) expect(output()).not.toContain(leak);
  });
});
