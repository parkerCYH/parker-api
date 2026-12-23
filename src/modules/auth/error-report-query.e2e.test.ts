import * as Sentry from "@sentry/node";
import pg from "pg";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import app from "../../app.js";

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

afterAll(() => vi.restoreAllMocks());

describe("登入元件遇到資料庫錯誤時的紀錄", () => {
  it("元件自己印的查詢錯誤沒有參數值", async () => {
    await app.request(`/api/v1/auth/better/callback/google?code=x&state=SECRET%00`);
    expect(output()).toContain("22021");
    for (const leak of ["SECRET", "params:"]) expect(output()).not.toContain(leak);
  });

  it("端點沒接住的查詢錯誤:有錯誤代碼,沒有參數值", async () => {
    const query = pg.Pool.prototype.query as (this: pg.Pool, ...args: unknown[]) => unknown;
    vi.spyOn(pg.Pool.prototype, "query").mockImplementation(function (this: pg.Pool, ...args: unknown[]) {
      const { text } = args[0] as { text?: string };
      return query.apply(this, /oauth_?client/i.test(text ?? "") ? ["select 1 / 0"] : args) as never;
    } as never);
    const res = await app.request(
      "/api/v1/auth/better/oauth2/authorize?client_id=SECRET&response_type=code&redirect_uri=http%3A%2F%2Flocalhost%2Fcb&scope=openid",
    );
    expect(res.status).toBe(500);
    const sent = JSON.stringify(vi.mocked(Sentry.captureEvent).mock.calls);
    expect(sent).toContain("code=22012");
    expect(output()).toContain("code=22012");
    for (const leak of ["SECRET", "params:"]) {
      expect(sent).not.toContain(leak);
      expect(output()).not.toContain(leak);
    }
  });
});
