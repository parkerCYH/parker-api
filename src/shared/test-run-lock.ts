import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const LOCK_DIR = join(tmpdir(), "parker-api-test-runs");

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

export function acquireTestRunLock(): () => void {
  mkdirSync(LOCK_DIR, { recursive: true });
  const lockFile = join(LOCK_DIR, String(process.pid));
  writeFileSync(lockFile, String(Date.now()));
  return () => rmSync(lockFile, { force: true });
}

export function isTestRunActive(): boolean {
  let names: string[];
  try {
    names = readdirSync(LOCK_DIR);
  } catch {
    return false;
  }

  let active = false;
  for (const name of names) {
    const pid = Number(name);
    if (Number.isInteger(pid) && isProcessAlive(pid)) {
      active = true;
    } else {
      rmSync(join(LOCK_DIR, name), { force: true });
    }
  }
  return active;
}
