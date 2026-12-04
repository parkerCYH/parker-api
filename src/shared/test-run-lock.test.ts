import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { acquireTestRunLock, isTestRunActive } from "./test-run-lock.js";

function findDeadPid(): number {
  const child = spawnSync(process.execPath, ["-e", ""]);
  const pid = child.pid;
  try {
    process.kill(pid, 0);
  } catch {
    return pid;
  }
  throw new Error("dead pid is still alive");
}

describe("test run lock", () => {
  let lockDir: string;

  beforeEach(() => {
    lockDir = mkdtempSync(join(tmpdir(), "test-run-lock-"));
  });

  afterEach(() => {
    rmSync(lockDir, { recursive: true, force: true });
  });

  it("stale lock file of an exited pid does not count and is removed", () => {
    const deadFile = join(lockDir, String(findDeadPid()));
    writeFileSync(deadFile, "");
    expect(isTestRunActive(lockDir)).toBe(false);
    expect(existsSync(deadFile)).toBe(false);
  });

  it("lock file of a running pid counts and is kept", () => {
    const liveFile = join(lockDir, String(process.pid));
    writeFileSync(liveFile, "");
    expect(isTestRunActive(lockDir)).toBe(true);
    expect(existsSync(liveFile)).toBe(true);
  });

  it("with both, active is true and only the exited pid file is removed", () => {
    const deadFile = join(lockDir, String(findDeadPid()));
    const liveFile = join(lockDir, String(process.pid));
    writeFileSync(deadFile, "");
    writeFileSync(liveFile, "");
    expect(isTestRunActive(lockDir)).toBe(true);
    expect(existsSync(deadFile)).toBe(false);
    expect(existsSync(liveFile)).toBe(true);
  });

  it("missing directory is not active and does not throw", () => {
    const missing = join(lockDir, "missing");
    expect(isTestRunActive(missing)).toBe(false);
  });

  it("non-integer file name does not count and is removed", () => {
    const junk = join(lockDir, "not-a-pid");
    writeFileSync(junk, "");
    expect(isTestRunActive(lockDir)).toBe(false);
    expect(existsSync(junk)).toBe(false);
  });

  it("release function removes own lock file", () => {
    const release = acquireTestRunLock(lockDir);
    const own = join(lockDir, String(process.pid));
    expect(existsSync(own)).toBe(true);
    expect(isTestRunActive(lockDir)).toBe(true);
    release();
    expect(existsSync(own)).toBe(false);
  });
});
