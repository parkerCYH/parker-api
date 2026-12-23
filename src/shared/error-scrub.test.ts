import { describe, expect, it } from "vitest";
import { describeError, exceptionChain, maskQuoted, formatError } from "./error-scrub.js";

describe("maskQuoted", () => {
  it.each([
    [`bad value 'SECRET'`, `bad value '[已遮掉]'`],
    [`bad value "SECRET"`, `bad value "[已遮掉]"`],
    ["bad value `SECRET`", "bad value `[已遮掉]`"],
    [`can't read 'SECRET' here`, `can't read '[已遮掉]' here`],
    [`value 'O'SECRET' rejected`, `value '[已遮掉]' rejected`],
    [`"{"name":"SECRET"}" is not valid`, `"[已遮掉]" is not valid`],
    [`truncated "SECRET`, `truncated "[已遮掉]`],
    [`truncated 'SECRET`, `truncated '[已遮掉]`],
    [`can't connect`, `can't connect`],
  ])("%s", (input, expected) => {
    expect(maskQuoted(input)).toBe(expected);
  });
});

describe("describeError", () => {
  it("資料庫錯誤只留代碼與名稱", () => {
    const error = Object.assign(new Error("duplicate SECRET"), {
      severity: "ERROR",
      code: "23505",
      table: "cats",
      constraint: "cats_pkey",
      detail: "Key (name)=(SECRET) already exists.",
    });
    expect(describeError(error)).toBe("code=23505 table=cats constraint=cats_pkey");
  });

  it("stack 與 cause 都不帶出原訊息", () => {
    const cause = new Error(`inner 'SECRET'`);
    const error = new Error(`outer "SECRET\n    at SECRET (x:1:1)"`, { cause });
    const chain = exceptionChain(error);
    expect(chain).toHaveLength(2);
    expect(JSON.stringify(chain)).not.toContain("SECRET");
  });
});

describe("查詢錯誤的參數值", () => {
  const params = ["SECRET@example.com", "SECRET王小明", "SECRET line1\nSECRET line2", `SECRET 'single' "double"`, 4321987];
  const error = new Error(`Failed query: insert into "players" ("email", "name") values ($1, $2)\nparams: ${params}`, {
    cause: Object.assign(new Error("SECRET"), { severity: "ERROR", code: "22021", detail: "SECRET" }),
  });

  it.each([
    ["送 Sentry", () => JSON.stringify(exceptionChain(error))],
    ["印到執行紀錄", () => formatError(error)],
    ["字串訊息", () => formatError(error.message)],
    ["非 Error 的物件", () => formatError({ params })],
  ])("%s不帶出參數值", (_, render) => {
    const output = render();
    for (const leak of ["SECRET", "4321987", "params:"]) expect(output).not.toContain(leak);
  });

  it("保留錯誤代碼", () => {
    expect(formatError(error)).toContain("code=22021");
  });
});

describe("包過一層的查詢錯誤", () => {
  const error = new Error(`Failed query: insert into "players" ("email") values ($1)\nparams: SECRET@example.com`, {
    cause: Object.assign(new Error("SECRET"), { severity: "ERROR", code: "23505", table: "players", constraint: "players_email_unique" }),
  });

  it.each([
    ["送 Sentry", () => JSON.stringify(exceptionChain(error))],
    ["印到執行紀錄", () => formatError(error)],
  ])("%s保留代碼、資料表、限制條件名稱", (_, render) => {
    expect(render()).toContain("code=23505 table=players constraint=players_email_unique");
    expect(render()).not.toContain("SECRET");
  });
});
