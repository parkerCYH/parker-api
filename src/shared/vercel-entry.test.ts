import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import app from "../app.js";

vi.mock("../modules/usage-log/index.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  usageLogMiddleware: async (_context: unknown, next: () => Promise<void>) => next(),
}));

const vercelEntryPath: string = fileURLToPath(new URL("../../api/index.ts", import.meta.url));

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"] as const;

type Handler = (request: Request) => Response | Promise<Response>;

const entry: Record<string, unknown> = await import(vercelEntryPath);

afterEach(() => {
  vi.restoreAllMocks();
});

describe("api/index.ts", () => {
  it("has no default export and runs on nodejs", () => {
    expect(entry).not.toHaveProperty("default");
    expect(entry.runtime).toBe("nodejs");
  });

  it.each(METHODS)("exports %s and passes the request to the app", async (method) => {
    expect(entry[method]).toBeTypeOf("function");
    const fetchSpy = vi.spyOn(app, "fetch");
    const request = new Request("http://localhost/health", { method });

    const response = await (entry[method] as Handler)(request);

    expect(response).toBeInstanceOf(Response);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const passed = fetchSpy.mock.calls[0]![0];
    expect(passed).toBe(request);
    expect(passed.method).toBe(method);
    expect(response).toBe(await fetchSpy.mock.results[0]!.value);
  });

  it("answers GET /health from the app", async () => {
    const response = await (entry.GET as Handler)(new Request("http://localhost/health"));

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: "ok" });
  });
});
