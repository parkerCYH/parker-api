import { describe, expect, it } from "vitest";
import { readBearerToken } from "./bearer-token.js";

describe("readBearerToken", () => {
  it("取出 Bearer 後面的 token", () => {
    expect(readBearerToken("Bearer abc.def")).toBe("abc.def");
  });

  it("沒帶標頭回 undefined", () => {
    expect(readBearerToken(undefined)).toBeUndefined();
  });

  it("空字串標頭回 undefined", () => {
    expect(readBearerToken("")).toBeUndefined();
  });

  it("不是 Bearer 開頭回 undefined", () => {
    expect(readBearerToken("Basic abc")).toBeUndefined();
    expect(readBearerToken("abc")).toBeUndefined();
  });

  it("Bearer 後面 token 是空的回 undefined", () => {
    expect(readBearerToken("Bearer ")).toBeUndefined();
    expect(readBearerToken("Bearer")).toBeUndefined();
  });
});
