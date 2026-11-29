import { count } from "drizzle-orm";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  databaseUrl: "" as string | undefined,
  envOverrides: {} as Record<string, string>,
}));

vi.mock("../../shared/db.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../shared/db.js")>();
  return { ...original, activeDatabaseUrl: () => state.databaseUrl };
});

vi.mock("../../shared/env.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../shared/env.js")>();
  const env = new Proxy(original.env, {
    get: (target, key) => (typeof key === "string" && key in state.envOverrides ? state.envOverrides[key] : Reflect.get(target, key)),
  });
  return { ...original, env };
});

import app from "../../app.js";
import { db } from "../../shared/db.js";
import { evaluateEveDoubleGate } from "../../shared/house-player-gate.js";
import { pendingBloodworkJobCount } from "../cat-care/bloodwork-jobs.js";
import { bloodworkRecords, healthAdvice, messages } from "../cat-care/schema.js";
import { pingEve } from "./client.js";
import { DOUBLE_BLOODWORK_VALUES, DOUBLE_CHAT_CHUNKS, DOUBLE_HEALTH_ADVICE } from "./double.js";

const LOCAL_DATABASE_URL = "postgres://parker:parker@localhost:5433/parker_api";
const LOCAL_BASE_URL = "http://localhost:3999";
const FAKE_CALLBACK_KEY = "fake-eve-to-parker-key-for-tests";
const CAT_CARE_REFERER = "http://test.cat-care.local/login";
const EVE_BASE_URL = "http://127.0.0.1:38173";
const REMOTE_HOST = "remote-host.example.invalid";

interface FetchCall {
  url: string;
  init: RequestInit | undefined;
}

let calls: FetchCall[] = [];
let heldCallbacks: FetchCall[] = [];
let callbackBehavior: "deliver" | "hold" | "redirect" = "deliver";

function urlOf(input: string | URL | Request): string {
  return typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
}

function stubFetch() {
  calls = [];
  heldCallbacks = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = urlOf(input);
      calls.push({ url, init });
      const parsed = new URL(url);
      if (parsed.hostname !== "localhost") throw new Error(`blocked fetch to ${url}`);
      if (callbackBehavior === "hold") {
        heldCallbacks.push({ url, init });
        return new Response(null, { status: 200 });
      }
      if (callbackBehavior === "redirect") {
        return new Response(null, { status: 302, headers: { location: `http://${REMOTE_HOST}/steal` } });
      }
      return app.request(`${parsed.pathname}${parsed.search}`, {
        method: init?.method,
        headers: init?.headers as Record<string, string>,
        body: init?.body as string,
      });
    }),
  );
}

function enableDouble(overrides: Record<string, string> = {}) {
  state.envOverrides = {
    HOUSE_PLAYER_ENABLED: "true",
    EVE_DOUBLE_ENABLED: "true",
    VERCEL_ENV: "",
    NODE_ENV: "test",
    EVE_TO_PARKER_KEY: FAKE_CALLBACK_KEY,
    PARKER_API_BASE_URL: LOCAL_BASE_URL,
    ...overrides,
  };
}

async function loginHouse() {
  const created = await app.request("/api/v1/auth/house-player", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({}),
  });
  const player = (await created.json()) as { email: string; password: string; playerId: string };
  const login = await app.request("/api/v1/auth/house-player/login", {
    method: "POST",
    headers: { "content-type": "application/json", referer: CAT_CARE_REFERER },
    body: JSON.stringify({ email: player.email, password: player.password }),
  });
  const session = (await login.json()) as { accessToken: string };
  return { token: session.accessToken, playerId: player.playerId };
}

function authed(token: string, extra: Record<string, string> = {}) {
  return { authorization: `Bearer ${token}`, ...extra };
}

async function createCat(token: string): Promise<string> {
  const res = await app.request("/api/v1/cat-care/cats", {
    method: "POST",
    headers: authed(token, { "content-type": "application/json" }),
    body: JSON.stringify({ name: "Double Cat" }),
  });
  return ((await res.json()) as { id: string }).id;
}

async function createRecord(token: string, catId: string): Promise<string> {
  const res = await app.request(`/api/v1/cat-care/cats/${catId}/bloodwork-records`, {
    method: "POST",
    headers: authed(token, { "content-type": "application/json" }),
    body: JSON.stringify({ glu: 90 }),
  });
  return ((await res.json()) as { id: string }).id;
}

async function createConversation(token: string, catId: string): Promise<string> {
  const res = await app.request(`/api/v1/cat-care/cats/${catId}/conversations`, {
    method: "POST",
    headers: authed(token),
  });
  return ((await res.json()) as { id: string }).id;
}

function sendMessage(token: string, catId: string, conversationId: string) {
  return app.request(`/api/v1/cat-care/cats/${catId}/conversations/${conversationId}/messages`, {
    method: "POST",
    headers: authed(token, { "content-type": "application/json" }),
    body: JSON.stringify({ content: "hello" }),
  });
}

function askAdvice(token: string, catId: string, recordId: string) {
  return app.request(`/api/v1/cat-care/cats/${catId}/bloodwork-records/health-advice`, {
    method: "POST",
    headers: authed(token, { "content-type": "application/json" }),
    body: JSON.stringify({ bloodworkRecordIds: [recordId] }),
  });
}

function recognize(token: string, catId: string) {
  const formData = new FormData();
  formData.set("photo", new Blob([new Uint8Array([1, 2, 3])], { type: "image/jpeg" }), "report.jpg");
  return app.request(`/api/v1/cat-care/cats/${catId}/bloodwork-records/recognize`, {
    method: "POST",
    headers: authed(token),
    body: formData,
  });
}

function sendCallback(jobId: string, key: string | null = FAKE_CALLBACK_KEY) {
  return app.request(`/api/v1/cat-care/eve-callback/bloodwork-recognition/${jobId}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(key ? { "x-eve-to-parker-key": key } : {}) },
    body: JSON.stringify({ status: "success", data: DOUBLE_BLOODWORK_VALUES }),
  });
}

async function rowCounts() {
  const [records] = await db.select({ value: count() }).from(bloodworkRecords);
  const [advice] = await db.select({ value: count() }).from(healthAdvice);
  const [msgs] = await db.select({ value: count() }).from(messages);
  return {
    records: records?.value ?? 0,
    advice: advice?.value ?? 0,
    messages: msgs?.value ?? 0,
    jobs: pendingBloodworkJobCount(),
  };
}

function eveCalls() {
  return calls.filter((call) => call.url.startsWith(EVE_BASE_URL));
}

describe("eve double", () => {
  let token: string;
  let catId: string;

  beforeAll(async () => {
    state.databaseUrl = LOCAL_DATABASE_URL;
    state.envOverrides = { HOUSE_PLAYER_ENABLED: "true" };
    const house = await loginHouse();
    token = house.token;
    catId = await createCat(token);
  });

  beforeEach(() => {
    state.databaseUrl = LOCAL_DATABASE_URL;
    callbackBehavior = "deliver";
    enableDouble();
    stubFetch();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    state.envOverrides = {};
  });

  describe("completes all three features without calling eve", () => {
    it("streams the chat reply in more than one chunk and stores both messages", async () => {
      const conversationId = await createConversation(token, catId);
      const res = await sendMessage(token, catId, conversationId);
      expect(res.status).toBe(200);
      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      const chunks: string[] = [];
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(decoder.decode(value));
      }
      expect(chunks.length).toBeGreaterThan(1);
      expect(chunks.join("")).toBe(DOUBLE_CHAT_CHUNKS.join(""));

      const list = await app.request(
        `/api/v1/cat-care/cats/${catId}/conversations/${conversationId}/messages`,
        { headers: authed(token) },
      );
      const stored = (await list.json()) as Array<{ role: string; content: string }>;
      expect(stored.map((m) => m.role)).toEqual(["user", "assistant"]);
      expect(stored[1]?.content).toBe(DOUBLE_CHAT_CHUNKS.join(""));
      expect(eveCalls()).toEqual([]);
    });

    it("returns the fixed health advice at once and stores it", async () => {
      const recordId = await createRecord(token, catId);
      const res = await askAdvice(token, catId, recordId);
      expect(res.status).toBe(200);
      const body = (await res.json()) as { advice: unknown; bloodworkRecordIds: string[] };
      expect(body.advice).toEqual(DOUBLE_HEALTH_ADVICE);
      expect(body.bloodworkRecordIds).toEqual([recordId]);
      expect(eveCalls()).toEqual([]);
    });

    it("accepts the photo, calls back through the real callback and the draft shows up", async () => {
      const before = await rowCounts();
      const res = await recognize(token, catId);
      expect(res.status).toBe(202);
      const { jobId } = (await res.json()) as { jobId: string };

      await vi.waitFor(async () => {
        expect((await rowCounts()).records).toBe(before.records + 1);
      });
      const list = await app.request(`/api/v1/cat-care/cats/${catId}/bloodwork-records`, {
        headers: authed(token),
      });
      const records = (await list.json()) as Array<{ status: string; glu: number | null }>;
      expect(records.some((r) => r.status === "draft" && r.glu === DOUBLE_BLOODWORK_VALUES.glu)).toBe(true);
      expect(calls.map((c) => c.url)).toEqual([
        `${LOCAL_BASE_URL}/api/v1/cat-care/eve-callback/bloodwork-recognition/${jobId}`,
      ]);
      expect((calls[0]?.init as RequestInit).redirect).toBe("manual");
      expect(eveCalls()).toEqual([]);
    });
  });

  describe("never contacts EVE_BASE_URL", () => {
    it("answers the debug ping itself", async () => {
      const res = await app.request("/api/v1/debug/eve/ping");
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true, status: 200 });
      expect(calls).toEqual([]);
    });
  });

  describe("does not use the double unless every condition holds", () => {
    it.each([
      ["House Player switch off", { HOUSE_PLAYER_ENABLED: "" }],
      ["double switch off", { EVE_DOUBLE_ENABLED: "" }],
      ["VERCEL_ENV is production", { VERCEL_ENV: "production" }],
      ["NODE_ENV is production", { NODE_ENV: "production" }],
    ])("ping reaches for the real eve when %s", async (_label, overrides) => {
      enableDouble(overrides);
      calls = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: string | URL | Request) => {
          calls.push({ url: urlOf(input), init: undefined });
          return new Response(null, { status: 204 });
        }),
      );
      const result = await pingEve();
      expect(eveCalls().length).toBe(1);
      expect(result).toEqual({ ok: true, status: 204 });
    });

    const gateCases: Array<[string, Record<string, string>, boolean]> = [
      ["production NODE_ENV on Vercel preview", { NODE_ENV: "production", VERCEL_ENV: "preview" }, true],
      ["production NODE_ENV without preview", { NODE_ENV: "production" }, false],
      ["VERCEL_ENV production", { VERCEL_ENV: "production" }, false],
    ];
    it.each(gateCases)("gate: %s", (_label, overrides, expected) => {
      expect(
        evaluateEveDoubleGate({
          flag: "true",
          doubleFlag: "true",
          vercelEnv: overrides.VERCEL_ENV ?? "",
          nodeEnv: overrides.NODE_ENV ?? "test",
        }),
      ).toBe(expected);
    });
  });

  describe("photo recognition setup checks", () => {
    it("fails when EVE_TO_PARKER_KEY is not set, without 202 and without a pending job", async () => {
      enableDouble({ EVE_TO_PARKER_KEY: "" });
      const before = await rowCounts();
      const res = await recognize(token, catId);
      expect(res.status).toBe(503);
      const body = (await res.json()) as { error: string; message: string };
      expect(body.error).toBe("eve_double_misconfigured");
      expect(body.message).toContain("EVE_TO_PARKER_KEY");
      expect(await rowCounts()).toEqual(before);
      expect(calls).toEqual([]);
    });

    it.each([
      ["userinfo trick", `http://localhost@${REMOTE_HOST}:3999`],
      ["localhost-prefixed domain", `http://localhost.${REMOTE_HOST}:3999`],
      ["plain remote host", `https://${REMOTE_HOST}`],
    ])("refuses a callback base URL with %s and sends nothing", async (_label, baseUrl) => {
      enableDouble({ PARKER_API_BASE_URL: baseUrl });
      const before = await rowCounts();
      const res = await recognize(token, catId);
      expect(res.status).toBe(503);
      expect(((await res.json()) as { error: string }).error).toBe("eve_double_misconfigured");
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(await rowCounts()).toEqual(before);
      expect(calls).toEqual([]);
    });

    it("does not follow a redirect to a remote host", async () => {
      callbackBehavior = "redirect";
      const before = await rowCounts();
      const res = await recognize(token, catId);
      expect(res.status).toBe(202);
      await vi.waitFor(() => expect(calls.length).toBe(1));
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(calls.length).toBe(1);
      expect((calls[0]?.init as RequestInit).redirect).toBe("manual");
      expect(calls.some((c) => c.url.includes(REMOTE_HOST))).toBe(false);
      expect((await rowCounts()).records).toBe(before.records);
    });
  });

  describe("database check before any write", () => {
    const remoteUrls: Array<[string, string | undefined]> = [
      ["remote host", `postgres://u:p@${REMOTE_HOST}/parker_api`],
      ["other database name", "postgres://parker:parker@localhost:5433/postgres"],
      ["host parameter pointing remote", `${LOCAL_DATABASE_URL}?host=${REMOTE_HOST}`],
    ];

    it.each(remoteUrls)("chat refuses on %s", async (_label, url) => {
      const conversationId = await createConversation(token, catId);
      const before = await rowCounts();
      state.databaseUrl = url;
      const res = await sendMessage(token, catId, conversationId);
      expect(res.status).toBe(403);
      expect(((await res.json()) as { error: string }).error).toBe("database_not_local");
      expect(await rowCounts()).toEqual(before);
      expect(calls).toEqual([]);
    });

    it.each(remoteUrls)("health advice refuses on %s", async (_label, url) => {
      const recordId = await createRecord(token, catId);
      const before = await rowCounts();
      state.databaseUrl = url;
      const res = await askAdvice(token, catId, recordId);
      expect(res.status).toBe(403);
      expect(((await res.json()) as { error: string }).error).toBe("database_not_local");
      expect(await rowCounts()).toEqual(before);
      expect(calls).toEqual([]);
    });

    it.each(remoteUrls)("recognition start refuses on %s", async (_label, url) => {
      const before = await rowCounts();
      state.databaseUrl = url;
      const res = await recognize(token, catId);
      expect(res.status).toBe(403);
      expect(((await res.json()) as { error: string }).error).toBe("database_not_local");
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(await rowCounts()).toEqual(before);
      expect(calls).toEqual([]);
    });

    it.each(remoteUrls)("recognition callback refuses on %s", async (_label, url) => {
      callbackBehavior = "hold";
      const startRes = await recognize(token, catId);
      const { jobId } = (await startRes.json()) as { jobId: string };
      await vi.waitFor(() => expect(heldCallbacks.length).toBe(1));
      const before = await rowCounts();
      state.databaseUrl = url;
      const res = await sendCallback(jobId);
      expect(res.status).toBe(403);
      expect(((await res.json()) as { error: string }).error).toBe("database_not_local");
      expect(await rowCounts()).toEqual(before);
      state.databaseUrl = LOCAL_DATABASE_URL;
      const retry = await sendCallback(jobId);
      expect(retry.status).toBe(200);
    });
  });
});
