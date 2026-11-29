import { describe, expect, it } from "vitest";
import { assertLocalParkerApiDatabase, DatabaseGuardError } from "./local-database-guard.js";

describe("assertLocalParkerApiDatabase", () => {
  it("allows the local parker_api database", () => {
    expect(() =>
      assertLocalParkerApiDatabase("postgres://parker:parker@localhost:5433/parker_api"),
    ).not.toThrow();
    expect(() =>
      assertLocalParkerApiDatabase("postgres://parker:parker@127.0.0.1:5432/parker_api"),
    ).not.toThrow();
  });

  it("rejects a remote host", () => {
    expect(() =>
      assertLocalParkerApiDatabase("postgres://u:p@ep-example.neon.tech/parker_api"),
    ).toThrow(DatabaseGuardError);
    expect(() =>
      assertLocalParkerApiDatabase("postgres://u:p@postgres:5432/parker_api"),
    ).toThrow(DatabaseGuardError);
  });

  it("rejects a remote host given through url parameters", () => {
    expect(() =>
      assertLocalParkerApiDatabase(
        "postgres://parker:parker@localhost:5433/parker_api?host=remote.example.invalid",
      ),
    ).toThrow(DatabaseGuardError);
    expect(() =>
      assertLocalParkerApiDatabase("postgres://parker:parker@localhost:5433/parker_api?host=/tmp"),
    ).toThrow(DatabaseGuardError);
    expect(() =>
      assertLocalParkerApiDatabase("postgres://parker:parker@localhost:5433/parker_api?dbname=x"),
    ).not.toThrow();
  });

  it("rejects another database name on localhost", () => {
    expect(() =>
      assertLocalParkerApiDatabase("postgres://parker:parker@localhost:5433/parker_api_other"),
    ).toThrow(DatabaseGuardError);
    expect(() =>
      assertLocalParkerApiDatabase("postgres://parker:parker@localhost:5433/postgres"),
    ).toThrow(DatabaseGuardError);
  });

  it("rejects a missing or malformed url", () => {
    expect(() => assertLocalParkerApiDatabase(undefined)).toThrow(DatabaseGuardError);
    expect(() => assertLocalParkerApiDatabase("not a url")).toThrow(DatabaseGuardError);
  });
});
