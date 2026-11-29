import { count } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ url: "" as string | undefined }));

vi.mock("../../shared/db.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../shared/db.js")>();
  return { ...original, activeDatabaseUrl: () => state.url };
});

import app from "../../app.js";
import { db } from "../../shared/db.js";
import { players } from "./schema.js";

const LOCAL_URL = "postgres://parker:parker@localhost:5433/parker_api";

function create() {
  return app.request("/api/v1/auth/house-player", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({}),
  });
}

async function playerCount() {
  const [row] = await db.select({ value: count() }).from(players);
  return row?.value ?? 0;
}

describe("House Player creation database guard", () => {
  beforeEach(() => {
    state.url = LOCAL_URL;
  });

  it("creates a House Player on the local parker_api database", async () => {
    const before = await playerCount();
    const res = await create();
    expect(res.status).toBe(201);
    expect(await playerCount()).toBe(before + 1);
  });

  it.each([
    ["remote host", "postgres://u:p@ep-example.neon.tech/parker_api"],
    ["docker service host", "postgres://u:p@postgres:5432/parker_api"],
    ["other local database", "postgres://parker:parker@localhost:5433/postgres"],
    ["remote host via url parameter", `${LOCAL_URL}?host=remote.example.invalid`],
    ["missing url", undefined],
  ])("refuses %s and writes nothing", async (_label, url) => {
    state.url = url;
    const before = await playerCount();
    const res = await create();
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "database_not_local" });
    expect(await playerCount()).toBe(before);
  });
});
