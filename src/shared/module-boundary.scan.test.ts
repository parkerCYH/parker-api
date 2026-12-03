import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC_DIR = fileURLToPath(new URL("..", import.meta.url));
const MODULES_DIR = join(SRC_DIR, "modules");

const SPECIFIER_PATTERNS = [
  /\b(?:import|export)\s+(?:type\s+)?(?:[^"'`;]*?\sfrom\s+)?["']([^"']+)["']/g,
  /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
  /\bvi\.(?:mock|doMock|importActual)\s*\(\s*["']([^"']+)["']/g,
];

function collectTsFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const fullPath = join(dir, entry);
    if (statSync(fullPath).isDirectory()) return collectTsFiles(fullPath);
    return entry.endsWith(".ts") ? [fullPath] : [];
  });
}

function moduleOf(file: string): string | null {
  const [first, name] = relative(SRC_DIR, file).split(sep);
  return first === "modules" && name ? name : null;
}

export function findBoundaryViolations(files: string[]): string[] {
  const violations: string[] = [];

  for (const file of files) {
    const content = readFileSync(file, "utf8");
    const ownModule = moduleOf(file);

    for (const pattern of SPECIFIER_PATTERNS) {
      for (const match of content.matchAll(pattern)) {
        const specifier = match[1] ?? "";
        if (!specifier.startsWith(".")) continue;
        const target = resolve(dirname(file), specifier);
        const targetModule = moduleOf(target.replace(/\.js$/, ".ts"));
        if (!targetModule || targetModule === ownModule) continue;
        if (target === join(MODULES_DIR, targetModule, "index.js")) continue;
        const line = content.slice(0, match.index).split("\n").length;
        violations.push(`${relative(SRC_DIR, file)}:${line} 引用 ${specifier}(只能引用 ${targetModule}/index.js)`);
      }
    }
  }

  return violations;
}

export function findTestDataAccessViolations(files: string[]): string[] {
  const violations: string[] = [];
  for (const file of files) {
    if (!file.endsWith(".test.ts") || file.endsWith(".scan.test.ts")) continue;
    const content = readFileSync(file, "utf8");
    for (const pattern of SPECIFIER_PATTERNS) {
      for (const match of content.matchAll(pattern)) {
        const specifier = match[1] ?? "";
        const forbidden = specifier === "drizzle-orm" || /(^|\/)shared\/db\.js$/.test(specifier) || /(^|\/)schema\.js$/.test(specifier);
        if (!forbidden) continue;
        const line = content.slice(0, match.index).split("\n").length;
        violations.push(`${relative(SRC_DIR, file)}:${line} 測試不能引用 ${specifier}(資料操作改呼叫模組 index.ts 匯出的函式)`);
      }
    }
  }
  return violations;
}

describe("模組邊界(ADR parker-api-0004)", () => {
  it("模組之間、shared 與測試只引用其他模組的 index.ts", () => {
    expect(findBoundaryViolations(collectTsFiles(SRC_DIR))).toEqual([]);
  });

  it("測試檔不直接用資料庫與資料表", () => {
    expect(findTestDataAccessViolations(collectTsFiles(SRC_DIR))).toEqual([]);
  });
});
