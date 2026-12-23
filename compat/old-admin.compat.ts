import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { serve } from "@hono/node-server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import app from "../src/app.js";
import { createHouseUser, deleteHouseUsers } from "../src/modules/admin/house-player.js";
import { cleanupHouseUserRows } from "../src/modules/admin/testing.js";
import { findPlayerRowsByEmail } from "../src/modules/auth/testing.js";
import { KNOWN_RULES } from "../src/modules/rbac/index.js";
import { stubGoogleFetch } from "../src/shared/google-login-stub.e2e.helpers.js";

const API = "http://localhost:3001";
const ADMIN = "http://localhost:3005";
const { PLAYWRIGHT_FROM, OLD_ADMIN_DIR, SCREENSHOT_DIR } = process.env;
const email = `compat-admin-${randomUUID().slice(0, 8)}@example.com`;
const apiCalls: string[] = [];

describe.skipIf(!PLAYWRIGHT_FROM || !OLD_ADMIN_DIR)("old admin dashboard on the new backend", () => {
  let server: ReturnType<typeof serve>;
  let frontend: ChildProcess;
  let browser: any;
  let inviter: { userId: string; sessionToken?: string; email: string };

  beforeAll(async () => {
    const realFetch = globalThis.fetch;
    stubGoogleFetch(() => ({ sub: email, email, name: "Compat Admin", picture: "https://example.com/c.png" }));
    const googleFetch = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : input.toString();
      if (url.startsWith("https://oauth2.googleapis.com/")) return googleFetch(input, init);
      return realFetch(input, init);
    });
    inviter = await createHouseUser({ rules: KNOWN_RULES.map((entry) => entry.rule) });
    server = serve({
      fetch: async (request) => {
        const response = await app.fetch(request);
        apiCalls.push(`${request.method} ${new URL(request.url).pathname} ${response.status}`);
        return response;
      },
      port: 3001,
    });
    const invited = await realFetch(`${API}/api/v1/admin/whitelist`, {
      method: "POST",
      headers: { authorization: `Bearer ${inviter.sessionToken}`, "content-type": "application/json" },
      body: JSON.stringify({ email, roleName: "Owner" }),
    });
    expect(invited.status).toBe(201);
    frontend = spawn("node_modules/.bin/next", ["dev", "-p", "3005"], {
      cwd: OLD_ADMIN_DIR!,
      env: { ...process.env, NODE_ENV: "development", PARKER_API_BASE_URL: API },
      detached: true,
      stdio: "ignore",
    });
    await vi.waitFor(async () => expect((await realFetch(`${ADMIN}/login`)).status).toBe(200), {
      timeout: 120_000,
      interval: 500,
    });
    browser = await createRequire(PLAYWRIGHT_FROM!)("@playwright/test").chromium.launch();
  });

  afterAll(async () => {
    await browser?.close();
    if (frontend?.pid) process.kill(-frontend.pid, "SIGTERM");
    server?.close();
    vi.unstubAllGlobals();
    const playerIds = (await findPlayerRowsByEmail(email)).map((row) => row.id);
    await cleanupHouseUserRows({ emails: [email], userIds: playerIds });
    await deleteHouseUsers([inviter.userId]);
  });

  it("logs in, survives reload, lists users and whitelist and roles, logs out", async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    page.setDefaultTimeout(90_000);
    await page.route(`${API}/api/v1/admin/login/google`, async (route: any) => {
      const response = await route.fetch({ maxRedirects: 0 });
      const google = new URL(response.headers().location);
      expect(google.host).toBe("accounts.google.com");
      const callback = `${API}/api/v1/auth/better/callback/google?code=fake&state=${google.searchParams.get("state")}`;
      await route.fulfill({ status: 302, headers: { ...response.headers(), location: callback } });
    });
    async function shot(name: string) {
      if (SCREENSHOT_DIR) await page.screenshot({ path: `${SCREENSHOT_DIR}/${name}.png`, fullPage: true });
    }

    await page.goto(`${ADMIN}/login`);
    await page.getByRole("link", { name: "使用 Google 登入" }).click();
    await page.waitForURL(`${ADMIN}/`);
    await page.getByText(email).first().waitFor();
    await page.reload();
    await page.getByText(email).first().waitFor();
    await shot("old-admin-home");

    await page.goto(`${ADMIN}/users`);
    await page.getByText("已核准", { exact: true }).click();
    await page.getByRole("row").filter({ hasText: email }).waitFor();
    await shot("old-admin-users");
    for (const path of ["/whitelist", "/roles"]) {
      const listed = page.waitForResponse((r: any) => r.url().includes(`/api/v1/admin${path}`));
      await page.goto(`${ADMIN}${path}`);
      expect((await listed).status()).toBe(200);
    }

    const token = (await context.cookies()).find((cookie: any) => cookie.name === "parker_admin_session")!.value;
    await page.getByText(email).first().click();
    await page.getByText("登出").click();
    await page.waitForURL(`${ADMIN}/login`);
    const me = await fetch(`${API}/api/v1/admin/me`, { headers: { authorization: `Bearer ${token}` } });
    expect(me.status).toBe(401);
    console.log(apiCalls.join("\n"));
    await context.close();
  });
});
