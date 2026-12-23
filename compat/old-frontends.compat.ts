import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { serve } from "@hono/node-server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import app from "../src/app.js";
import { deletePlayerRowsById, findPlayerRowsByEmail } from "../src/modules/auth/testing.js";
import { cleanupCatCareRows, findCatIdsOfPlayers } from "../src/modules/cat-care/testing.js";
import { deletePlacesNamedLike, openMeteoBody } from "../src/modules/weather/testing.js";
import { stubGoogleFetch } from "../src/shared/google-login-stub.e2e.helpers.js";

const API = "http://localhost:3001";
const CAT_CARE = "http://localhost:5173";
const WEATHER = "http://localhost:3004";
const { PLAYWRIGHT_FROM, OLD_CAT_CARE_DIR, OLD_WEATHER_DIR, SCREENSHOT_DIR } = process.env;
const runId = randomUUID().slice(0, 8);
const email = `compat-${runId}@example.com`;
const placeName = `compat-place-${runId}`;
const placeOsmId = Math.floor(Math.random() * 1_000_000_000);
const apiCalls: string[] = [];
const servers: ChildProcess[] = [];

function startFrontend(cwd: string, bin: string, args: string[], env: Record<string, string>) {
  const child = spawn(`node_modules/.bin/${bin}`, args, {
    cwd,
    env: { ...process.env, NODE_ENV: "development", ...env },
    detached: true,
    stdio: "ignore",
  });
  servers.push(child);
}

async function waitFor(url: string) {
  await vi.waitFor(async () => expect((await fetch(url)).status).toBe(200), { timeout: 120_000, interval: 500 });
}

describe.skipIf(!PLAYWRIGHT_FROM || !OLD_CAT_CARE_DIR || !OLD_WEATHER_DIR)("old frontends on the new backend", () => {
  let server: ReturnType<typeof serve>;
  let browser: any;

  beforeAll(async () => {
    const realFetch = globalThis.fetch;
    stubGoogleFetch(() => ({ sub: email, email, name: "Compat Player", picture: "https://example.com/c.png" }));
    const googleFetch = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : input.toString();
      if (url.startsWith("https://oauth2.googleapis.com/")) return googleFetch(input, init);
      if (url.startsWith("http://open-meteo.compat.local/")) return Response.json(openMeteoBody);
      if (url.includes("nominatim")) {
        return Response.json([
          {
            osm_type: "node",
            osm_id: placeOsmId,
            display_name: placeName,
            class: "place",
            type: "city",
            lat: "25.0330",
            lon: "121.5654",
          },
        ]);
      }
      return realFetch(input, init);
    });
    server = serve({
      fetch: async (request) => {
        const response = await app.fetch(request);
        if (request.method !== "OPTIONS") {
          apiCalls.push(`${request.method} ${new URL(request.url).pathname} ${response.status}`);
        }
        return response;
      },
      port: 3001,
    });
    startFrontend(OLD_CAT_CARE_DIR!, "vite", ["--port", "5173", "--strictPort"], { VITE_API_BASE_URL: API });
    startFrontend(OLD_WEATHER_DIR!, "next", ["dev", "-p", "3004"], { NEXT_PUBLIC_PARKER_API_URL: API });
    await waitFor(CAT_CARE);
    await waitFor(`${WEATHER}/login`);
    browser = await createRequire(PLAYWRIGHT_FROM!)("@playwright/test").chromium.launch();
  });

  afterAll(async () => {
    await browser?.close();
    for (const child of servers) if (child.pid) process.kill(-child.pid, "SIGTERM");
    server?.close();
    vi.unstubAllGlobals();
    const playerIds = (await findPlayerRowsByEmail(email)).map((row) => row.id);
    await cleanupCatCareRows({ catIds: await findCatIdsOfPlayers(playerIds), playerIds });
    await deletePlacesNamedLike(`${placeName}%`);
    await deletePlayerRowsById(playerIds);
  });

  async function openPage() {
    const context = await browser.newContext({ serviceWorkers: "block" });
    const page = await context.newPage();
    page.setDefaultTimeout(90_000);
    await page.route(`${API}/api/v1/auth/google`, async (route: any) => {
      const response = await route.fetch({ maxRedirects: 0 });
      const google = new URL(response.headers().location);
      expect(google.host).toBe("accounts.google.com");
      const callback = `${API}/api/v1/auth/better/callback/google?code=fake&state=${google.searchParams.get("state")}`;
      await route.fulfill({ status: 302, headers: { ...response.headers(), location: callback } });
    });
    return page;
  }

  async function shot(page: any, name: string) {
    if (SCREENSHOT_DIR) await page.screenshot({ path: `${SCREENSHOT_DIR}/${name}.png`, fullPage: true });
  }

  it("cat-care: logs in, lists cats, adds a bowel movement, logs out", async () => {
    const page = await openPage();
    await page.goto(`${CAT_CARE}/login`);
    await page.getByRole("link", { name: "使用 Google 登入" }).click();
    await page.waitForFunction(() => localStorage.getItem("cat-care-auth")?.includes("sessionToken\":\""));
    await shot(page, "cat-care-after-login");
    const token: string = await page.evaluate(() => JSON.parse(localStorage.getItem("cat-care-auth")!).state.sessionToken);
    const catName = `compat-cat-${runId}`;
    const created = await fetch(`${API}/api/v1/cat-care/cats`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ name: catName }),
    });
    expect(created.status).toBe(201);

    await page.goto(`${CAT_CARE}/cats`);
    await page.getByText(catName).first().waitFor();
    await shot(page, "cat-care-cats");

    await page.goto(`${CAT_CARE}/bowel/new`);
    const save = page.getByRole("button", { name: "儲存" });
    const saved = page.waitForResponse((r: any) => r.url().includes("/bowel-movements") && r.request().method() === "POST");
    await page.getByRole("textbox", { name: "備註" }).fill(`compat-note-${runId}`);
    await save.click();
    expect((await saved).status()).toBe(201);
    await page.goto(`${CAT_CARE}/bowel/table`);
    await expect.poll(() => page.locator(`a[href^="/bowel/"] [aria-label="有備註"]`).count(), { timeout: 30_000 }).toBe(1);
    await shot(page, "cat-care-bowel");

    await page.goto(CAT_CARE);
    await page.getByRole("button", { name: "開啟選單" }).click();
    const out = page.waitForResponse((r: any) => r.url().endsWith("/auth/logout") && r.request().method() === "POST");
    await page.getByRole("button", { name: "登出" }).click();
    expect((await out).status()).toBe(204);
    await page.getByRole("link", { name: "使用 Google 登入" }).waitFor();
    await shot(page, "cat-care-logged-out");
    const me = await fetch(`${API}/api/v1/auth/me`, { headers: { authorization: `Bearer ${token}` } });
    expect(me.status).toBe(401);
    await page.context().close();
  });

  it("weather: logs in, searches, favorites, logs out", async () => {
    const page = await openPage();
    await page.goto(`${WEATHER}/login`);
    await page.getByRole("button", { name: "Continue with Google" }).click();
    await expect.poll(() => page.getByTestId("player-name").textContent().catch(() => ""), { timeout: 90_000 }).toBe("Compat Player");
    const token: string = await page.evaluate(() => JSON.parse(localStorage.getItem("weather-session")!).sessionToken);

    await page.getByRole("button", { name: /^Search$/i }).click();
    await page.getByPlaceholder(/Search a place/i).fill("compat");
    await page.getByText(placeName).first().waitFor();
    const added = page.waitForResponse((r: any) => r.url().includes("/favorites") && r.request().method() === "POST");
    await page.getByLabel("Add to favorites").first().click();
    expect((await added).status()).toBe(201);
    await page.reload();
    await page.getByRole("link", { name: new RegExp(placeName) }).waitFor();
    await shot(page, "weather-favorite");

    const out = page.waitForResponse((r: any) => r.url().endsWith("/auth/logout") && r.request().method() === "POST");
    await page.getByRole("button", { name: "Sign out" }).click();
    expect((await out).status()).toBe(204);
    await page.getByText("Guest", { exact: true }).waitFor();
    await shot(page, "weather-logged-out");
    const me = await fetch(`${API}/api/v1/auth/me`, { headers: { authorization: `Bearer ${token}` } });
    expect(me.status).toBe(401);
    await page.context().close();
    console.log(apiCalls.join("\n"));
  });
});
