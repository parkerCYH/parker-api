import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import app from "../../app.js";
import { createCredentialPlayer, grantAccess, signInWithPassword } from "../auth/index.js";
import { deletePlayerRowsById } from "../auth/testing.js";
import { openMeteoBody, resetWeatherRuntimeForTest } from "./testing.js";

const ip = () => ({
  "x-forwarded-for": `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`,
});

describe("weather summary route", () => {
  const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
  const playerIds: string[] = [];
  let eveBehavior: "ok" | "down" | "error";
  let place: { latitude: number; longitude: number };

  function eveCalls() {
    return fetchMock.mock.calls.filter(([url]) => new URL(url).pathname === "/weather-summary");
  }

  async function newPlayer(withAccess = true) {
    const email = `weather-summary-${randomUUID()}@example.com`;
    const password = randomUUID();
    const player = await createCredentialPlayer({ email, name: "Weather Summary", password });
    playerIds.push(player.id);
    if (withAccess) await grantAccess(player.id, "weather.access");
    const session = await signInWithPassword(email, password);
    return session?.sessionToken ?? "";
  }

  function getSummary(token: string | undefined, target = place) {
    return app.request(`/api/v1/weather/summary?latitude=${target.latitude}&longitude=${target.longitude}`, {
      headers: { ...ip(), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    });
  }

  beforeEach(() => {
    resetWeatherRuntimeForTest();
    fetchMock.mockReset();
    eveBehavior = "ok";
    place = {
      latitude: Math.floor(Math.random() * 8000) / 100,
      longitude: Math.floor(Math.random() * 14000) / 100,
    };
    fetchMock.mockImplementation(async (url) => {
      const { pathname } = new URL(url);
      if (pathname === "/weather-summary") {
        if (eveBehavior === "down") throw new TypeError("fetch failed");
        if (eveBehavior === "error") return new Response("bad gateway", { status: 502 });
        return Response.json({ summary: "今天出門記得帶傘。" });
      }
      return Response.json(openMeteoBody);
    });
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await deletePlayerRowsById(playerIds.splice(0));
  });

  it("returns the summary written by eve to a player and sends weather data with the shared key", async () => {
    const token = await newPlayer();
    const res = await getSummary(token);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ summary: "今天出門記得帶傘。", cached: false });

    const [, init] = eveCalls()[0] ?? [];
    expect((init?.headers as Record<string, string>)["x-parker-to-eve-key"]).toBeTruthy();
    const sent = JSON.parse(String(init?.body)) as { current_weather: { temperature: number } };
    expect(sent.current_weather.temperature).toBe(24.5);
  });

  it("serves the same place within the hour from cache, shared across players", async () => {
    const first = await getSummary(await newPlayer());
    expect(first.status).toBe(200);
    const second = await getSummary(await newPlayer());
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual({ summary: "今天出門記得帶傘。", cached: true });
    expect(eveCalls()).toHaveLength(1);
  });

  it("calls eve again for a different place", async () => {
    const token = await newPlayer();
    await getSummary(token);
    await getSummary(token, { latitude: place.latitude + 1, longitude: place.longitude });
    expect(eveCalls()).toHaveLength(2);
  });

  it("answers 502 eve_unreachable when eve cannot be reached and retries next time", async () => {
    const token = await newPlayer();
    eveBehavior = "down";
    const failed = await getSummary(token);
    expect(failed.status).toBe(502);
    expect(await failed.json()).toEqual({ error: "eve_unreachable" });

    eveBehavior = "ok";
    const retried = await getSummary(token);
    expect(retried.status).toBe(200);
    expect(await retried.json()).toEqual({ summary: "今天出門記得帶傘。", cached: false });
    expect(eveCalls()).toHaveLength(2);
  });

  it("answers 502 and does not cache when eve answers an error status", async () => {
    const token = await newPlayer();
    eveBehavior = "error";
    expect((await getSummary(token)).status).toBe(502);
    eveBehavior = "ok";
    expect((await getSummary(token)).status).toBe(200);
    expect(eveCalls()).toHaveLength(2);
  });

  it("answers 401 to a guest and never calls eve", async () => {
    const res = await getSummary(undefined);
    expect(res.status).toBe(401);
    expect(eveCalls()).toHaveLength(0);
  });

  it("answers 403 to a player without weather.access and never calls eve", async () => {
    const res = await getSummary(await newPlayer(false));
    expect(res.status).toBe(403);
    expect(eveCalls()).toHaveLength(0);
  });
});
