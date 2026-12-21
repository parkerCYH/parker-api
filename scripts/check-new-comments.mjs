import { execFileSync } from "node:child_process";
import ts from "typescript";

const SOURCE_FILE = /\.([cm]?[jt]s|[jt]sx)$/;
const GENERATED = [/^src\/lib\/api\/generated\//, /^src\/api\/generated(-zod)?\//, /(^|\/)next-env\.d\.ts$/];
const TOOL_COMMENTS = [
  /^\/\/\s*eslint-(disable|enable)\b/,
  /^\/\*\s*eslint-(disable|enable)\b/,
  /^\/\/\s*@ts-(expect-error|ignore)\b/,
  /^\/\*\s*@ts-(expect-error|ignore)\b/,
  /^\/\/\/\s*<reference\s/,
  /^(\/\/|\/\*\*?)\s*@vitest-environment\s/,
  /^\/\*\*\s*@type\s*\{[^\n]*\}\s*\*\/$/,
];

function git(...args) {
  return execFileSync("git", ["-c", "core.quotePath=false", ...args], {
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function tryGit(...args) {
  try {
    return git(...args).trim();
  } catch {
    return null;
  }
}

function resolveBase(requested) {
  const head = git("rev-parse", "HEAD").trim();
  let reason = "沒有指定比較起點";
  if (requested && !/^0+$/.test(requested)) {
    const base = tryGit("merge-base", requested, head);
    if (base) return base;
    reason = `找不到指定的起點 ${requested}`;
  } else if (requested) {
    reason = "起點是全 0(第一次推的分支)";
  }
  const mainBase = tryGit("merge-base", "origin/main", head);
  if (mainBase && mainBase !== head) {
    console.log(`::warning::${reason},改用與 origin/main 的分岔點 ${mainBase}`);
    return mainBase;
  }
  const parent = tryGit("rev-parse", "--verify", "--quiet", "HEAD^1");
  if (parent) {
    console.log(`::warning::${reason},改用 HEAD 的前一筆 commit ${parent},更早的 commit 沒有檢查到`);
    return parent;
  }
  if (git("rev-parse", "--is-shallow-repository").trim() === "true") {
    throw new Error(`${reason},而且這是 shallow clone,沒有可比較的起點`);
  }
  console.log(`::warning::${reason},HEAD 沒有前一筆 commit,改成檢查全部的行`);
  return execFileSync("git", ["hash-object", "-t", "tree", "--stdin"], { encoding: "utf8", input: "" }).trim();
}

function addedLines(base) {
  const diff = git(
    "diff", "--unified=0", "--find-renames", "--diff-filter=AMR", "--no-color",
    "--no-ext-diff", "--no-textconv", "--src-prefix=a/", "--dst-prefix=b/", base, "HEAD",
  );
  const files = new Map();
  let lines = null;
  let inHeader = false;
  for (const row of diff.split("\n")) {
    if (row.startsWith("diff --git ")) {
      inHeader = true;
      lines = null;
    } else if (inHeader && row.startsWith("+++ b/")) {
      lines = new Set();
      files.set(row.slice(6).replace(/\t$/, ""), lines);
    } else if (row.startsWith("@@ ")) {
      inHeader = false;
      const [, start, count = "1"] = row.match(/\+(\d+)(?:,(\d+))?/);
      for (let i = 0; i < Number(count); i += 1) lines?.add(Number(start) + i);
    }
  }
  return files;
}

function findComments(path, text) {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const ranges = new Map();
  const jsxTexts = [];
  const collect = (found) => found?.forEach((range) => ranges.set(range.pos, range));
  const visit = (node) => {
    if (node.kind >= ts.SyntaxKind.FirstJSDocNode && node.kind <= ts.SyntaxKind.LastJSDocNode) return;
    if (node.kind === ts.SyntaxKind.JsxText) {
      jsxTexts.push(node);
      return;
    }
    const children = node.getChildren(source);
    if (children.length === 0) {
      collect(ts.getLeadingCommentRanges(text, node.pos));
      collect(ts.getTrailingCommentRanges(text, node.end));
    }
    children.forEach(visit);
  };
  visit(source);
  return [...ranges.values()]
    .filter(({ pos }) => !jsxTexts.some((jsx) => pos >= jsx.pos && pos < jsx.end))
    .sort((a, b) => a.pos - b.pos)
    .map(({ pos, end }) => ({
      text: text.slice(pos, end),
      first: source.getLineAndCharacterOfPosition(pos).line + 1,
      last: source.getLineAndCharacterOfPosition(end).line + 1,
    }));
}

const base = resolveBase(process.argv[2] ?? process.env.BASE_SHA);
const violations = new Map();
for (const [path, lines] of addedLines(base)) {
  if (!SOURCE_FILE.test(path) || GENERATED.some((pattern) => pattern.test(path))) continue;
  const text = git("show", `HEAD:${path}`);
  const rows = text.split("\n");
  for (const comment of findComments(path, text)) {
    if (TOOL_COMMENTS.some((pattern) => pattern.test(comment.text))) continue;
    for (let line = comment.first; line <= comment.last; line += 1) {
      if (lines.has(line)) violations.set(`${path}:${line}`, rows[line - 1].trim());
    }
  }
}

console.log(`比較範圍: ${base}..HEAD`);
for (const [location, row] of violations) console.log(`${location}: ${row}`);
if (violations.size > 0) {
  console.log(`新增的行有註解,共 ${violations.size} 行`);
  process.exit(1);
}
console.log("新增的行沒有註解");
