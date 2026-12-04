import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const DEFAULT_LOCK_DIR = join(tmpdir(), "parker-api-test-runs");

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

export function acquireTestRunLock(lockDir: string = DEFAULT_LOCK_DIR): () => void {
  mkdirSync(lockDir, { recursive: true });
  const lockFile = join(lockDir, String(process.pid));
  writeFileSync(lockFile, String(Date.now()));
  return () => rmSync(lockFile, { force: true });
}

export function isTestRunActive(lockDir: string = DEFAULT_LOCK_DIR): boolean {
  let names: string[];
  try {
    names = readdirSync(lockDir);
  } catch {
    return false;
  }

  let active = false;
  for (const name of names) {
    const pid = Number(name);
    if (Number.isInteger(pid) && isProcessAlive(pid)) {
      active = true;
    } else {
      rmSync(join(lockDir, name), { force: true });
    }
  }
  return active;
}
