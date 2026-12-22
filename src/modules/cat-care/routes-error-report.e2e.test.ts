import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import app from "../../app.js";
import * as catRepo from "./repository.js";
import { failNextRequestRecord } from "../usage-log/testing.js";
import { env } from "../../shared/env.js";
import { createSessionToken, createVerifiedPlayer, grantAccess } from "../auth/index.js";
import { deletePlayerRowsById } from "../auth/testing.js";
import { openMeteoBody } from "../weather/testing.js";
import { cleanupCatCareRoutesAfterAll, newCatCarePlayer } from "./routes.e2e.helpers.js";

vi.hoisted(() => {
  process.env.SENTRY_DSN = "http://key@127.0.0.1:38199/1";
});

const BASE = "/api/v1/cat-care";
const SECRET = "zzsecretzz";
const bodies: string[] = [];
let hang = false;
let sentry: Server;
let token: string;
let playerId: string;

interface SentryEvent {
  exception?: { values: Array<{ type: string; value: string; stacktrace: { frames: unknown[] } }> };
  tags: Record<string, string>;
  user?: { id?: string };
  release: string;
  environment: string;
}

const events = () =>
  bodies.flatMap((body) => {
    const lines = body.split("\n");
    return lines.flatMap((line, index) =>
      line.startsWith('{"type":"event"') ? [JSON.parse(lines[index + 1]!) as SentryEvent] : [],
    );
  });

async function onlyEvent() {
  await vi.waitFor(() => expect(events()).toHaveLength(1));
  return events()[0]!;
}

function call(path: string, body?: string | FormData, method = "POST") {
  const headers: Record<string, string> = { authorization: `Bearer ${token}`, cookie: `session=${SECRET}` };
  if (typeof body === "string") headers["content-type"] = "application/json";
  return app.request(`${path}?q=${SECRET}`, { method, headers, body });
}

async function createCat() {
  const res = await call(`${BASE}/cats`, JSON.stringify({ name: "cat" }));
  return ((await res.json()) as { id: string }).id;
}

beforeAll(async () => {
  sentry = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      bodies.push(Buffer.concat(chunks).toString());
      if (!hang) res.writeHead(200).end("{}");
    });
  });
  await new Promise<void>((resolve) => sentry.listen(38199, "127.0.0.1", resolve));
  const login = await newCatCarePlayer("error-report");
  token = login.accessToken;
  const me = await call("/api/v1/auth/me", undefined, "GET");
  playerId = ((await me.json()) as { id: string }).id;
});

beforeEach(() => {
  bodies.length = 0;
  hang = false;
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

afterAll(async () => {
  await cleanupCatCareRoutesAfterAll();
  sentry.closeAllConnections();
  await new Promise((resolve) => sentry.close(resolve));
});

describe("錯誤紀錄", () => {
  it("沒料到的錯誤送一筆,不含使用者內容", async () => {
    console.log(SECRET);
    vi.spyOn(catRepo, "createCat").mockRejectedValueOnce(
      new Error(`boom '${SECRET}'`, { cause: new Error(`"${SECRET}"`) }),
    );

    const res = await call(`${BASE}/cats`, JSON.stringify({ name: SECRET }));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "internal_server_error", message: "An unexpected error occurred" });

    const event = await onlyEvent();
    expect(event.tags).toMatchObject({ method: "POST", route: `${BASE}/cats`, status_code: "500" });
    expect(event.user?.id).toBe(playerId);
    expect(event.release).toBe(env.VERCEL_GIT_COMMIT_SHA);
    expect(event.environment).toBe("test");
    expect(event.exception!.values.at(-1)).toMatchObject({ type: "Error", value: "boom '[已遮掉]'" });
    expect(event.exception!.values.at(-1)!.stacktrace.frames.length).toBeGreaterThan(0);
    const sent = bodies.join("");
    for (const leak of [SECRET, token, "@example.com"]) expect(sent).not.toContain(leak);
  });

  it("沒登入時帳號是空的,路徑用路由樣式;資料庫錯誤只送代碼", async () => {
    vi.spyOn(catRepo, "finishBloodworkJob").mockRejectedValueOnce(
      Object.assign(new Error(SECRET), { severity: "ERROR", code: "22P02", detail: SECRET }),
    );
    const id = randomUUID();

    const res = await app.request(`${BASE}/eve-callback/bloodwork-recognition/${id}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-eve-to-parker-key": env.EVE_TO_PARKER_KEY },
      body: JSON.stringify({ status: "failed" }),
    });
    expect(res.status).toBe(500);

    const event = await onlyEvent();
    expect(event.user?.id).toBeUndefined();
    expect(event.exception!.values.at(-1)!.value).toBe("code=22P02");
    expect(bodies.join("")).not.toContain(SECRET);
    expect(bodies.join("")).not.toContain(id);
  });

  it("全域 middleware 出錯時,路徑仍是路由樣式", async () => {
    failNextRequestRecord();
    const catId = randomUUID();

    expect((await call(`${BASE}/cats/${catId}/weight-records`, undefined, "GET")).status).toBe(500);

    const event = await onlyEvent();
    expect(event.tags.route).toBe(`${BASE}/cats/{catId}/weight-records`);
    expect(bodies.join("")).not.toContain(catId);
  });

  it("壞掉的 JSON 回 400,呼叫端的錯都不送", async () => {
    expect((await call(`${BASE}/cats`, `{${SECRET}`)).status).toBe(400);
    expect((await app.request(`${BASE}/cats`)).status).toBe(401);
    expect((await call(`${BASE}/cats`, "{}")).status).toBe(400);
    expect((await call(`${BASE}/cats/${randomUUID()}/weight-records`, undefined, "GET")).status).toBe(404);
    expect((await call("/api/v1/admin/roles", undefined, "GET")).status).toBe(403);

    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(events()).toHaveLength(0);
  });

  it.each([
    ["unreachable", undefined],
    ["error_response", 500],
  ])("eve %s:各功能各送一筆", async (failure, status) => {
    const catId = await createCat();
    const record = await call(`${BASE}/cats/${catId}/bloodwork-records`, JSON.stringify({ glu: 1 }));
    const recordId = ((await record.json()) as { id: string }).id;
    const conversation = await call(`${BASE}/cats/${catId}/conversations`);
    const conversationId = ((await conversation.json()) as { id: string }).id;
    vi.stubGlobal("fetch", async () => {
      if (status === undefined) throw new Error("down");
      return new Response(SECRET, { status });
    });
    const form = new FormData();
    form.set("photo", new Blob([new Uint8Array([1])], { type: "image/jpeg" }), `${SECRET}.jpg`);
    const calls: Array<[string, string, string | FormData]> = [
      ["bloodwork_recognition", `${BASE}/cats/${catId}/bloodwork-records/recognize`, form],
      ["health_advice", `${BASE}/cats/${catId}/bloodwork-records/health-advice`, JSON.stringify({ bloodworkRecordIds: [recordId] })],
      ["cat_care_chat", `${BASE}/cats/${catId}/conversations/${conversationId}/messages`, JSON.stringify({ content: SECRET })],
    ];

    for (const [feature, path, body] of calls) {
      bodies.length = 0;
      const res = await call(path, body);
      expect(res.status, `${feature} ${vi.mocked(console.error).mock.calls.join(" ")}`).toBe(502);
      expect(await res.json()).toEqual({ error: "eve_unreachable" });
      expect((await onlyEvent()).tags).toMatchObject({ feature, eve_failure: failure, status_code: "502" });
      expect(bodies.join("")).not.toContain(SECRET);
    }
  });

  it("天氣摘要叫 eve 失敗送一筆", async () => {
    const player = await createVerifiedPlayer({ email: `${randomUUID()}@example.com`, name: "w" });
    await grantAccess(player.id, "weather.access");
    const accessToken = await createSessionToken(player.id);
    vi.stubGlobal("fetch", async (input: string | URL) =>
      String(input).includes("open-meteo") ? Response.json(openMeteoBody) : new Response("", { status: 503 }),
    );

    onTestFinished(async () => {
      await deletePlayerRowsById([player.id]);
    });

    const res = await app.request("/api/v1/weather/summary?latitude=12.34&longitude=56.78", {
      headers: { authorization: `Bearer ${accessToken}` },
    });

    expect(res.status).toBe(502);
    expect((await onlyEvent()).tags).toMatchObject({ feature: "weather_summary", eve_status: "503" });
  });

  it("串流結束後存訊息失敗會送一筆", async () => {
    const catId = await createCat();
    const conversation = await call(`${BASE}/cats/${catId}/conversations`);
    const conversationId = ((await conversation.json()) as { id: string }).id;
    const createMessage = catRepo.createMessage;
    vi.spyOn(catRepo, "createMessage")
      .mockImplementationOnce(createMessage)
      .mockRejectedValueOnce(new Error("save failed"));
    vi.stubGlobal("fetch", async () => new Response("hi"));

    const res = await call(`${BASE}/cats/${catId}/conversations/${conversationId}/messages`, JSON.stringify({ content: "x" }));
    expect(res.status).toBe(200);
    await expect(res.text()).rejects.toThrow("save failed");

    expect((await onlyEvent()).exception!.values.at(-1)!.value).toBe("save failed");
  });

  it("Sentry 收了不回應時,API 照常回應", async () => {
    hang = true;
    vi.spyOn(catRepo, "createCat").mockRejectedValueOnce(new Error("boom"));
    const started = Date.now();

    expect((await call(`${BASE}/cats`, JSON.stringify({ name: "cat" }))).status).toBe(500);
    expect(Date.now() - started).toBeLessThan(1500);
  });
});
