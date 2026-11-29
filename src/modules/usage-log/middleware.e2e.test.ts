import { describe, expect, it, vi } from "vitest";
import app from "../../app.js";
import { countRequests } from "./index.js";
import * as repository from "./repository.js";

describe("usageLogMiddleware(票 04)", () => {
  it("記錄一般請求", async () => {
    const recordSpy = vi.spyOn(repository, "recordRequest");
    const before = await countRequests();

    await app.request("/health");

    expect(recordSpy).toHaveBeenCalledTimes(1);
    expect(await countRequests()).toBeGreaterThanOrEqual(before + 1);
    recordSpy.mockRestore();
  });

  it("不記錄 /pin(票 03)", async () => {
    const recordSpy = vi.spyOn(repository, "recordRequest");

    await app.request("/pin");

    expect(recordSpy).not.toHaveBeenCalled();
    recordSpy.mockRestore();
  });
});
