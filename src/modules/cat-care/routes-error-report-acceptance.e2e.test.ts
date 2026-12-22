import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import app from "../../app.js";
import * as catRepo from "./repository.js";
import { env } from "../../shared/env.js";
import { createSessionToken, createVerifiedPlayer, grantAccess } from "../auth/index.js";
import { deletePlayerRowsById } from "../auth/testing.js";
import { EveDoubleConfigError } from "../eve/index.js";
import { openMeteoBody, weatherRuntime } from "../weather/testing.js";
import { runInRolledBackTransaction } from "./testing.js";
import { cleanupCatCareRoutesAfterAll, newCatCarePlayer } from "./routes.e2e.helpers.js";

const sentry = await vi.hoisted(async () => {
  const { createServer } = await import("node:http");
  const state = {
    requests: [] as string[],
    mode: "ok" as "ok" | "hang" | "error",
    port: 0,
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
  state.port = (state.server.address() as { port: number }).port;
  process.env.SENTRY_DSN = `http://key@127.0.0.1:${state.port}/1`;
  return state;
});

const BASE = "/api/v1/cat-care";
const SECRET = "zzsecretzz";
const VAGUE = { error: "internal_server_error", message: "An unexpected error occurred" };
const CONTEXT = Symbol.for("@vercel/request-context");
let token: string;
let playerId: string;

interface SentryEvent {
  timestamp: number;
  release: string;
  environment: string;
  exception?: { values: Array<{ type: string; value: string; stacktrace: { frames: Array<Record<string, unknown>> } }> };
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

function call(path: string, body?: string | FormData, method = "POST", extra: Record<string, string> = {}) {
  const headers: Record<string, string> = { authorization: `Bearer ${token}`, cookie: `session=${SECRET}`, ...extra };
  if (typeof body === "string") headers["content-type"] ??= "application/json";
  return app.request(path, { method, headers, body });
}

const createCatRequest = () => call(`${BASE}/cats`, JSON.stringify({ name: "cat" }));

async function createCat() {
  return ((await (await createCatRequest()).json()) as { id: string }).id;
}

async function failingCreateCat(error: Error) {
  vi.spyOn(catRepo, "createCat").mockRejectedValueOnce(error);
  const res = await createCatRequest();
  expect(res.status).toBe(500);
  expect(await res.json()).toEqual(VAGUE);
}

beforeAll(async () => {
  const login = await newCatCarePlayer("error-report-qa");
  token = login.accessToken;
  playerId = ((await (await call("/api/v1/auth/me", undefined, "GET")).json()) as { id: string }).id;
});

beforeEach(() => {
  sentry.requests.length = 0;
  sentry.mode = "ok";
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete (globalThis as Record<symbol, unknown>)[CONTEXT];
});

afterAll(async () => {
  await cleanupCatCareRoutesAfterAll();
  sentry.server.closeAllConnections();
  await new Promise((resolve) => sentry.server.close(resolve));
});

describe("#136 驗收:送出的內容", () => {
  it("整包送出的內容搜不到任何事先放進去的字串", async () => {
    await failingCreateCat(new Error("warm up"));
    await exactlyOneEvent();
    sentry.requests.length = 0;

    console.log(`console-log-${SECRET}`);
    console.warn(`console-warn-${SECRET}`);
    console.info(`console-info-${SECRET}`);
    const pathId = randomUUID();
    vi.spyOn(catRepo, "createWeightRecord").mockRejectedValueOnce(
      new Error(`a "${SECRET}" b '${SECRET}' c \`${SECRET}\``, {
        cause: new Error(`inner '${SECRET}'`, { cause: new TypeError(`deep "${SECRET}"`) }),
      }),
    );
    const catId = await createCat();

    const res = await call(
      `${BASE}/cats/${catId}/weight-records?token=query-${SECRET}&id=${pathId}`,
      JSON.stringify({ weightGrams: 4321987, notes: `body-${SECRET}` }),
      "POST",
      { "x-custom": `header-${SECRET}`, "x-forwarded-for": "203.0.113.77", "user-agent": `agent-${SECRET}` },
    );
    expect(res.status).toBe(500);

    const event = await exactlyOneEvent();
    expect(event.tags.route).toBe(`${BASE}/cats/{catId}/weight-records`);
    expect(event.exception!.values.map((value) => value.value)).toEqual([
      'deep "[已遮掉]"',
      "inner '[已遮掉]'",
      expect.stringContaining("[已遮掉]"),
    ]);
    expect(event.user).toEqual({ id: playerId });
    const sent = sentry.requests.join("");
    for (const leak of [SECRET, token, catId, pathId, "@example.com", "203.0.113.77", "4321987", "Cat Owner"]) {
      expect(sent, leak).not.toContain(leak);
    }
    for (const key of ["context_line", "pre_context", "breadcrumbs", "\"request\"", "server_name", "\"vars\""]) {
      expect(sent, key).not.toContain(key);
    }
  });

  it("每一筆有時間、版本、環境、錯誤種類與檔名、函式、行號", async () => {
    const before = Date.now() / 1000 - 1;
    await failingCreateCat(new RangeError("plain"));

    const event = await exactlyOneEvent();
    expect(event.timestamp).toBeGreaterThan(before);
    expect(event.release).toBe(env.VERCEL_GIT_COMMIT_SHA);
    expect(event.environment).toBe("test");
    expect(event.tags).toMatchObject({ method: "POST", route: `${BASE}/cats`, status_code: "500" });
    const [value] = event.exception!.values;
    expect(value).toMatchObject({ type: "RangeError", value: "plain" });
    expect(value!.stacktrace.frames.at(-1)).toMatchObject({
      filename: expect.stringContaining("routes-error-report-acceptance.e2e.test.ts"),
      function: expect.any(String),
      lineno: expect.any(Number),
    });
  });

  it.each([
    [
      "唯一限制",
      ["create temp table qa_report (a text constraint qa_report_a_key unique) on commit drop", `insert into qa_report values ('${SECRET}'), ('${SECRET}')`],
      "code=23505 table=qa_report constraint=qa_report_a_key",
    ],
    [
      "非空欄位",
      ["create temp table qa_report (a text not null, b text) on commit drop", `insert into qa_report values (null, '${SECRET}')`],
      "code=23502 table=qa_report column=a",
    ],
    ["型別轉換", [`select '${SECRET}'::int`], "code=22P02"],
  ])("真的 Postgres 錯誤(%s)只送代碼與名稱", async (_name, statements, expected) => {
    vi.spyOn(catRepo, "createCat").mockImplementationOnce(async () => {
      await runInRolledBackTransaction(statements);
      return undefined as never;
    });

    expect((await createCatRequest()).status).toBe(500);

    expect((await exactlyOneEvent()).exception!.values.at(-1)!.value).toBe(expected);
    expect(sentry.requests.join("")).not.toContain(SECRET);
  });

  it("呼叫端的錯、429、eve 替身設定錯誤都不送", async () => {
    const catId = await createCat();

    const badJson = await call(`${BASE}/cats/${catId}/weight-records`, `{"note": ${SECRET}`);
    expect(badJson.status).toBe(400);
    expect(await badJson.json()).toEqual(VAGUE);

    const badForm = await call(`${BASE}/cats/${catId}/bloodwork-records/recognize`, "not-a-form", "POST", {
      "content-type": "multipart/form-data; boundary=zz",
    });
    expect(badForm.status).toBeGreaterThanOrEqual(400);
    expect(badForm.status).toBeLessThan(500);

    expect((await app.request(`${BASE}/cats`)).status).toBe(401);
    expect((await call(`${BASE}/cats`, "{}")).status).toBe(400);
    expect((await call("/api/v1/nope", undefined, "GET")).status).toBe(404);

    vi.spyOn(weatherRuntime.store, "increment").mockResolvedValueOnce(501);
    expect((await app.request("/api/v1/weather/summary?latitude=1&longitude=2")).status).toBe(429);

    vi.spyOn(catRepo, "createCat").mockRejectedValueOnce(new EveDoubleConfigError("double"));
    expect((await createCatRequest()).status).toBe(503);

    await settle();
    expect(sentry.requests).toHaveLength(0);

    await failingCreateCat(new Error("control"));
    await exactlyOneEvent();
  });

  it("天氣摘要連不上 eve:送一筆,分得出是連不上", async () => {
    const player = await createVerifiedPlayer({ email: `${randomUUID()}@example.com`, name: "qa-w" });
    await grantAccess(player.id, "weather.access");
    const accessToken = await createSessionToken(player.id);
    vi.spyOn(weatherRuntime.store, "get").mockResolvedValue(null);
    vi.stubGlobal("fetch", async (input: string | URL) => {
      if (String(input).includes("open-meteo")) return Response.json(openMeteoBody);
      throw new Error(SECRET);
    });
    onTestFinished(async () => {
      await deletePlayerRowsById([player.id]);
    });

    const res = await app.request("/api/v1/weather/summary?latitude=23.45&longitude=67.89", {
      headers: { authorization: `Bearer ${accessToken}` },
    });

    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: "eve_unreachable" });
    const event = await exactlyOneEvent();
    expect(event.tags).toMatchObject({
      feature: "weather_summary",
      eve_failure: "unreachable",
      eve_status: "0",
      route: "/api/v1/weather/summary",
      status_code: "502",
    });
    expect(event.user).toEqual({ id: player.id });
    expect(sentry.requests.join("")).not.toContain("23.45");
  });

  it("聊天串流結束後存訊息失敗(真的資料庫錯誤):只送一筆,不含對話內容", async () => {
    const catId = await createCat();
    const conversation = await call(`${BASE}/cats/${catId}/conversations`);
    const conversationId = ((await conversation.json()) as { id: string }).id;
    const createMessage = catRepo.createMessage;
    vi.spyOn(catRepo, "createMessage")
      .mockImplementationOnce(createMessage)
      .mockImplementationOnce(async (input) => createMessage({ ...input, content: `${input.content}\u0000` }));
    vi.stubGlobal("fetch", async () => new Response(`reply-${SECRET}`));

    const res = await call(`${BASE}/cats/${catId}/conversations/${conversationId}/messages`, JSON.stringify({ content: `ask-${SECRET}` }));
    expect(res.status).toBe(200);
    await expect(res.text()).rejects.toThrow();

    const event = await exactlyOneEvent();
    expect(event.exception!.values.at(-1)!.value).toBe("code=22021");
    expect(event.tags).toMatchObject({
      status_code: "200",
      route: `${BASE}/cats/{catId}/conversations/{id}/messages`,
    });
    expect(event.user).toEqual({ id: playerId });
    expect(sentry.requests.join("")).not.toContain(SECRET);
  });
});

describe("#136 驗收:送出不影響回應", () => {
  function captureWaitUntil() {
    const flushes: Array<Promise<unknown>> = [];
    (globalThis as Record<symbol, unknown>)[CONTEXT] = {
      get: () => ({ waitUntil: (promise: Promise<unknown>) => flushes.push(promise) }),
    };
    return async () => {
      const settled = await Promise.race([
        Promise.any(flushes.map((flush) => flush.then((value) => (typeof value === "boolean" ? value : Promise.reject())))),
        new Promise<string>((resolve) => setTimeout(() => resolve("timeout"), 4000)),
      ]);
      return settled;
    };
  }

  it("送出有登記給 waitUntil,完成時 Sentry 已收到", async () => {
    const flushed = captureWaitUntil();
    await failingCreateCat(new Error("boom"));

    expect(await flushed()).toBe(true);
    expect(events()).toHaveLength(1);
  });

  it("Sentry 收了不回應:回應不變、不等,登記的工作在上限時間內結束", async () => {
    sentry.mode = "hang";
    const flushed = captureWaitUntil();
    const started = Date.now();

    await failingCreateCat(new Error("boom"));
    expect(Date.now() - started).toBeLessThan(1500);

    expect(await flushed()).toBe(false);
    expect(Date.now() - started).toBeLessThan(3500);
  });

  it("Sentry 回 500:回應不變", async () => {
    sentry.mode = "error";
    await failingCreateCat(new Error("boom"));
    await exactlyOneEvent();
  });

  it("Sentry 連不上:500 與 502 的回應不變、不等", async () => {
    const catId = await createCat();
    const conversation = await call(`${BASE}/cats/${catId}/conversations`);
    const conversationId = ((await conversation.json()) as { id: string }).id;
    sentry.server.closeAllConnections();
    await new Promise((resolve) => sentry.server.close(resolve));
    onTestFinished(async () => {
      await new Promise<void>((resolve) => sentry.server.listen(sentry.port, "127.0.0.1", resolve));
    });
    const started = Date.now();

    await failingCreateCat(new Error("boom"));
    vi.stubGlobal("fetch", async () => new Response("", { status: 500 }));
    const res = await call(`${BASE}/cats/${catId}/conversations/${conversationId}/messages`, JSON.stringify({ content: "x" }));
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: "eve_unreachable" });
    expect(Date.now() - started).toBeLessThan(1500);
  });
});
