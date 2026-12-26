import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "check-new-comments.mjs");
const OLD = "// old comment\nexport const a = 1;\n";

function repo(t) {
  const dir = mkdtempSync(join(tmpdir(), "comments-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], {
      cwd: dir,
      encoding: "utf8",
    }).trim();
  const commit = (files) => {
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), content);
    }
    git("add", "-A");
    git("commit", "-q", "--allow-empty", "-m", "x");
    return git("rev-parse", "HEAD");
  };
  git("init", "-q");
  const run = (base, cwd = dir) => {
    const env = { ...process.env };
    delete env.BASE_SHA;
    if (base !== undefined) env.BASE_SHA = base;
    return spawnSync(process.execPath, [SCRIPT], { cwd, env, encoding: "utf8" });
  };
  return { commit, run, git, dir };
}

function check(t, path, added) {
  const { commit, run } = repo(t);
  const base = commit({ [path]: OLD });
  commit({ [path]: OLD + added });
  return run(base);
}

const failing = {
  "line comment": ["a.ts", "// new\n", 3],
  "trailing comment": ["a.ts", "export const b = 2; // new\n", 3],
  "block comment": ["a.ts", "/* new */\nexport const b = 2;\n", 3],
  "doc comment": ["a.js", "/**\n * new\n */\nexport const b = 2;\n", 3],
  "jsx comment": ["a.tsx", "export const B = () => (\n  <div>\n    {/* new */}\n  </div>\n);\n", 5],
  "comment in empty block": ["a.ts", "export function f() {\n  // new\n}\n", 4],
  "comment in template expression": ["a.ts", "export const b = `${a /* new */}`;\n", 3],
  "comment at end of file": ["a.mjs", "\n// new\n", 4],
  "doc comment at end of file": ["a.ts", "/** new */\n", 3],
};

for (const [name, [path, added, line]] of Object.entries(failing)) {
  test(`fails on ${name}`, (t) => {
    const result = check(t, path, added);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stdout, new RegExp(`${path}:${line}: `));
  });
}

const passing = {
  "url in string": ["a.ts", 'export const u = "https://example.com/*x*/";\n'],
  "url in template": ["a.ts", "export const u = `https://${a}//b`;\n"],
  "slashes in regex": ["a.ts", "export const r = /\\/\\/.*/;\n"],
  "url in jsx text": ["a.tsx", "export const B = () => <a>https://example.com</a>;\n"],
  "jsx text starting with slashes": ["a.tsx", "export const B = () => <p>// text</p>;\n"],
  "tool comments": [
    "a.ts",
    '/// <reference types="node" />\n// eslint-disable-next-line no-console\n/* eslint-enable */\n// @ts-expect-error reason\n// @ts-ignore\n// @vitest-environment jsdom\n/** @type {number} */\nexport const b = 2;\n',
  ],
  "untouched old comment": ["a.ts", "export const b = 2;\n"],
  "non source file": ["a.md", "// new\n"],
};

for (const [name, [path, added]] of Object.entries(passing)) {
  test(`passes on ${name}`, (t) => {
    const result = check(t, path, added);
    assert.equal(result.status, 0, result.stdout + result.stderr);
  });
}

test("passes on a shebang in a new file", (t) => {
  const { commit, run } = repo(t);
  const base = commit({});
  commit({ "b.mjs": "#!/usr/bin/env node\nexport const b = 2;\n" });
  assert.equal(run(base).status, 0);
});

test("skips generated files", (t) => {
  const { commit, run } = repo(t);
  const base = commit({});
  commit({ "src/api/generated/a.ts": "// new\n", "next-env.d.ts": "// new\n" });
  assert.equal(run(base).status, 0);
});

test("does not count old comments in a renamed file", (t) => {
  const { commit, run, git } = repo(t);
  const base = commit({ "a.ts": OLD });
  git("mv", "a.ts", "b.ts");
  commit({});
  assert.equal(run(base).status, 0);
});

for (const [name, base] of Object.entries({ missing: undefined, zero: "0".repeat(40), unknown: "f".repeat(40) })) {
  test(`explains the fallback and still checks when the base is ${name}`, (t) => {
    const { commit, run } = repo(t);
    commit({ "a.ts": OLD });
    commit({ "b.ts": "// new\n" });
    const result = run(base);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stdout, /::warning::.*改用/);
  });
}

test("fails with the reason on a shallow clone that has no usable base", (t) => {
  const { commit, run, git, dir } = repo(t);
  commit({ "a.ts": "export const a = 1;\n" });
  commit({ "a.ts": "export const a = 2;\n" });
  const shallow = join(dir, "shallow");
  git("clone", "-q", "--depth", "1", pathToFileURL(dir).href, shallow);
  const result = run("f".repeat(40), shallow);
  assert.notEqual(result.status, 0, result.stdout);
  assert.match(result.stderr, /shallow clone,沒有可比較的起點/);
});

test("checks every line when there is no earlier commit", (t) => {
  const { commit, run } = repo(t);
  commit({ "a.ts": OLD });
  const result = run("0".repeat(40));
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /改成檢查全部的行/);
});
