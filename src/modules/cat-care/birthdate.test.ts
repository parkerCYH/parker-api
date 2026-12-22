import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nonFutureDateSchema } from "./birthdate.js";

describe("nonFutureDateSchema judges today in Asia/Taipei", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    { now: "2026-12-21T16:30:00Z", today: "2026-12-22", tomorrow: "2026-12-23" },
    { now: "2026-12-21T15:59:00Z", today: "2026-12-21", tomorrow: "2026-12-22" },
  ])("at $now accepts $today and rejects $tomorrow", ({ now, today, tomorrow }) => {
    vi.setSystemTime(new Date(now));

    expect(nonFutureDateSchema.safeParse(today).success).toBe(true);
    const rejected = nonFutureDateSchema.safeParse(tomorrow);
    expect(rejected.error?.issues[0]?.message).toBe("birthdate must not be in the future");
  });

  it.each(["2026/12/01", "2026-12-1", "2026-13-01", ""])("rejects the format %j", (value) => {
    expect(nonFutureDateSchema.safeParse(value).success).toBe(false);
  });
});
