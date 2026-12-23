import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const serve = vi.hoisted(() => vi.fn());

vi.mock("@hono/node-server", () => ({ serve }));

const vercelEntryPath: string = fileURLToPath(new URL("../../api/index.ts", import.meta.url));

const entries = [
  ["src/index.ts", () => import("../index.js")],
  ["api/index.ts", () => import(vercelEntryPath)],
] as const;

beforeEach(() => {
  serve.mockReset();
  vi.resetModules();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe.each(entries)("DISABLED_APPS at startup via %s", (_name, start) => {
  it("refuses to start and names the unknown app", async () => {
    vi.stubEnv("DISABLED_APPS", "weather,catcare");
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(start()).rejects.toThrow("Invalid environment variables");

    expect(JSON.stringify(errorSpy.mock.calls)).toContain(
      "DISABLED_APPS has unknown app name: catcare (allowed: cat-care, weather)",
    );
    expect(serve).not.toHaveBeenCalled();
  });

  it.each(["", "cat-care", "weather", " cat-care , weather "])("starts with %j", async (value) => {
    vi.stubEnv("DISABLED_APPS", value);

    await expect(start()).resolves.toBeDefined();
  });
});
