import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(ROOT, "scripts", "check-new-comments.mjs");
const WORKFLOW = readFileSync(join(ROOT, ".github", "workflows", "ci.yml"), "utf8");
const PEERS = ["parker-api", "parker-admin", "cat-care", "weather-dashboard"];
const RUN_STEPS = [...WORKFLOW.matchAll(/^\s*- run: (.+)$/gm)].map((match) => match[1]);
const PASSTHROUGH = /^(PATH|HOME|CI|SSL_CERT_FILE|NODE_EXTRA_CA_CERTS|NODE_USE_ENV_PROXY|(https?|no)_proxy|npm_config_.*)$/i;

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), "ci-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("grants only contents: read and uses no secrets", () => {
  const blocks = [...WORKFLOW.matchAll(/^\s*permissions:.*\n((?:[ \t]+.*\n)*)/gm)];
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0][1].trim(), "contents: read");
  assert.doesNotMatch(WORKFLOW, /secrets|pull_request_target/);
});

test("runs on pushes and pull requests to main", () => {
  assert.match(WORKFLOW, /^on:\n {2}push:\n {4}branches: \[main\]\n {2}pull_request:\n {4}branches: \[main\]\n/m);
});

test("installs from the lockfile, tests the checker, checks comments, then verifies", () => {
  const npm = existsSync(join(ROOT, "package-lock.json"));
  assert.deepEqual(RUN_STEPS, [
    npm ? "npm ci" : "pnpm install --frozen-lockfile",
    "node --test scripts/check-new-comments.test.mjs",
    "node scripts/check-new-comments.mjs",
    npm ? "npm run verify" : "pnpm verify",
  ]);
  assert.match(WORKFLOW, /fetch-depth: 0/);
});

test("fails with the reason on a shallow clone that has no usable base", (t) => {
  const dir = scratch(t);
  const origin = join(dir, "origin");
  mkdirSync(origin);
  git(origin, "init", "-q");
  for (const content of ["export const a = 1;\n", "export const a = 2;\n"]) {
    writeFileSync(join(origin, "a.ts"), content);
    git(origin, "add", "a.ts");
    git(origin, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "commit", "-qm", "x");
  }
  const shallow = join(dir, "shallow");
  git(dir, "clone", "-q", "--depth", "1", pathToFileURL(origin).href, shallow);
  const result = spawnSync(process.execPath, [SCRIPT], {
    cwd: shallow,
    env: { ...process.env, BASE_SHA: "f".repeat(40) },
    encoding: "utf8",
  });
  assert.notEqual(result.status, 0, result.stdout);
  assert.match(result.stderr, /shallow clone,沒有可比較的起點/);
});

test("keeps the checker identical to the sibling repos", (t) => {
  const present = PEERS.filter((name) => existsSync(join(ROOT, "..", name, "scripts")));
  if (present.length !== PEERS.length) return t.skip("sibling repos are not checked out");
  for (const file of ["check-new-comments.mjs", "check-new-comments.test.mjs"]) {
    const hashes = present.map((name) =>
      createHash("sha256").update(readFileSync(join(ROOT, "..", name, "scripts", file))).digest("hex"),
    );
    assert.equal(new Set(hashes).size, 1, `${file}: ${hashes.join(" ")}`);
  }
});

test("every run step passes in a clean clone without .env", (t) => {
  const clone = join(scratch(t), "clone");
  git(ROOT, "clone", "-q", ROOT, clone);
  assert.equal(existsSync(join(clone, ".env")), false);
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => PASSTHROUGH.test(name)));
  env.CI = "true";
  env.BASE_SHA = git(ROOT, "rev-parse", "origin/main");
  for (const step of RUN_STEPS) {
    const result = spawnSync("bash", ["-eo", "pipefail", "-c", step], {
      cwd: clone,
      env,
      encoding: "utf8",
      maxBuffer: 256 * 1024 * 1024,
    });
    t.diagnostic(`${step} -> exit ${result.status}`);
    assert.equal(result.status, 0, `${step}\n${result.stdout.slice(-4000)}\n${result.stderr.slice(-4000)}`);
  }
});
