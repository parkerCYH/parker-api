import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import app from "../app.js";
import { env } from "./env.js";
import { OWNER_PROFILE, cleanupAdminAfterAll, loginAs, type ApprovedResponse } from "../modules/admin/routes.e2e.helpers.js";
import { failNextRequestRecord } from "../modules/usage-log/testing.js";

const sentry = await vi.hoisted(async () => {
  const { createServer } = await import("node:http");
  const state = {
    requests: [] as string[],
    mode: "ok" as "ok" | "hang" | "error",
    server: undefined as unknown as ReturnType<typeof createServer>,
  };
  state.server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      state.requests.push(`${req.url}\n${JSON.stringify(req.headers)}\n${Buffer.concat(chunks).toString()}`);
      if (state.mode === "ok") res.writeHead(200).end("{}");
      if (state.mode === "error") res.writeHead(500).end("down");
    });
  });
  await new Promise<void>((resolve) => state.server.listen(0, "127.0.0.1", resolve));
  const { port } = state.server.address() as { port: number };
  process.env.SENTRY_DSN = `http://key@127.0.0.1:${port}/1`;
  process.env.VERCEL_GIT_COMMIT_SHA = "error-report-sha";
  return state;
});

vi.mock("./env.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./env.js")>();
  return { env: { ...actual.env } };
});

const SECRET = "zzsecretzz";
const VAGUE = { error: "internal_server_error", message: "An unexpected error occurred" };
const CONTEXT = Symbol.for("@vercel/request-context");
let owner: ApprovedResponse;

interface SentryEvent {
  release: string;
  environment: string;
  transaction: string;
  exception: { values: Array<{ value: string; stacktrace: { frames: unknown[] } }> };
  tags: Record<string, string>;
  user?: Record<string, unknown>;
}

const events = () =>
  sentry.requests.flatMap((request) => {
    const lines = request.split("\n");
    return lines.flatMap((line, index) =>
      line.startsWith('{"type":"event"') ? [JSON.parse(lines[index + 1]!) as SentryEvent] : [],
    );
  });

const settle = () => new Promise((resolve) => setTimeout(resolve, 300));

async function exactlyOneEvent() {
  await vi.waitFor(() => expect(events()).toHaveLength(1));
  await settle();
  expect(events()).toHaveLength(1);
  return events()[0]!;
}

function call(path: string, method = "GET", body?: string) {
  const headers: Record<string, string> = {
    authorization: `Bearer ${owner.accessToken}`,
    cookie: `session=${SECRET}`,
    "content-type": "application/json",
  };
  return app.request(path, { method, headers, body });
}

function failWhitelistQueries() {
  const query = pg.Pool.prototype.query as (this: pg.Pool, ...args: unknown[]) => unknown;
  vi.spyOn(pg.Pool.prototype, "query").mockImplementation(function (this: pg.Pool, ...args: unknown[]) {
    const { text } = args[0] as { text?: string };
    if (/whitelist/i.test(text ?? "")) return Promise.reject(new Error(`boom '${SECRET}'`)) as never;
    return query.apply(this, args) as never;
  } as never);
}

async function failingInvite() {
  failWhitelistQueries();
  const res = await call(
    `/api/v1/admin/whitelist?q=${SECRET}`,
    "POST",
    JSON.stringify({ email: `${SECRET}@example.com`, roleName: "Viewer" }),
  );
  expect(res.status).toBe(500);
  expect(await res.json()).toEqual(VAGUE);
}

beforeAll(async () => {
  (env as { SUPER_ADMIN_EMAILS: string }).SUPER_ADMIN_EMAILS = OWNER_PROFILE.email;
  owner = await loginAs(OWNER_PROFILE);
  vi.unstubAllGlobals();
});

beforeEach(() => {
  sentry.requests.length = 0;
  sentry.mode = "ok";
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  delete (globalThis as Record<symbol, unknown>)[CONTEXT];
});

afterAll(async () => {
  await cleanupAdminAfterAll();
  sentry.server.closeAllConnections();
  await new Promise((resolve) => sentry.server.close(resolve));
});

describe("全站錯誤回報", () => {
  it("沒料到的 500 送一筆,帶版本、環境、stack frame 與登入帳號,不含使用者內容", async () => {
    await failingInvite();

    const event = await exactlyOneEvent();
    expect(event.release).toBe("error-report-sha");
    expect(event.environment).toBe("test");
    expect(event.user).toEqual({ id: owner.user.id });
    expect(event.tags).toMatchObject({ method: "POST", route: "/api/v1/admin/whitelist", status_code: "500" });
    expect(event.exception.values[0]!.value).toBe("boom '[已遮掉]'");
    expect(event.exception.values[0]!.stacktrace.frames.length).toBeGreaterThan(0);
    const sent = sentry.requests.join("");
    for (const leak of [SECRET, owner.accessToken, "@example.com"]) expect(sent).not.toContain(leak);
  });

  it("全域 middleware 出錯時,route 與 transaction 是路由樣式,沒登入時帳號是空的", async () => {
    failNextRequestRecord();
    const roleId = randomUUID();

    expect((await call(`/api/v1/admin/roles/${roleId}/rules`)).status).toBe(500);

    const event = await exactlyOneEvent();
    expect(event.tags.route).toBe("/api/v1/admin/roles/{roleId}/rules");
    expect(event.transaction).toBe("GET /api/v1/admin/roles/{roleId}/rules");
    expect(event.user).toBeUndefined();
    expect(sentry.requests.join("")).not.toContain(roleId);
  });

  it("呼叫端的錯(400、401、404)不送", async () => {
    expect((await call("/api/v1/admin/whitelist", "POST", "{}")).status).toBe(400);
    expect((await app.request("/api/v1/admin/roles")).status).toBe(401);
    expect((await app.request("/api/v1/auth/logout", { method: "POST" })).status).toBe(401);
    const missing = await call(`/api/v1/admin/users/${randomUUID()}/role`, "PATCH", JSON.stringify({ roleName: "Viewer" }));
    expect(missing.status).toBe(404);

    await settle();
    expect(events()).toHaveLength(0);
  });

  it.each(["hang", "error"] as const)("Sentry %s 時 API 回應不變、不等,送出有登記給 waitUntil", async (mode) => {
    sentry.mode = mode;
    const registered: Array<Promise<unknown>> = [];
    (globalThis as Record<symbol, unknown>)[CONTEXT] = {
      get: () => ({ waitUntil: (promise: Promise<unknown>) => void registered.push(promise) }),
    };
    const started = Date.now();

    await failingInvite();

    expect(Date.now() - started).toBeLessThan(1500);
    expect(registered).toHaveLength(1);
    await exactlyOneEvent();
  });
});
