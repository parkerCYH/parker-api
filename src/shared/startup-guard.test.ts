import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const serve = vi.hoisted(() => vi.fn());

vi.mock("@hono/node-server", () => ({ serve }));

const vercelEntryPath: string = fileURLToPath(
  new URL("../../api/index.ts", import.meta.url),
);

const REMOTE_HOST = "remote-host.example.invalid";
const SECRET_USER = "secret-user-name";
const SECRET_PASSWORD = "secret-password-value";
const LOCAL_URL = `postgres://${SECRET_USER}:${SECRET_PASSWORD}@localhost:5433/parker_api`;

interface Setup {
  databaseUrl: string;
  houseFlag?: string;
  vercelEnv?: string;
  nodeEnv?: string;
  doubleFlag?: string;
}

function configure({
  databaseUrl,
  houseFlag = "true",
  vercelEnv = "",
  nodeEnv = "test",
  doubleFlag = "",
}: Setup) {
  vi.stubEnv("EVE_DOUBLE_ENABLED", doubleFlag);
  vi.stubEnv("DATABASE_URL", databaseUrl);
  vi.stubEnv("HOUSE_PLAYER_ENABLED", houseFlag);
  vi.stubEnv("VERCEL_ENV", vercelEnv);
  vi.stubEnv("NODE_ENV", nodeEnv);
}

async function startNodeEntry() {
  vi.resetModules();
  await import("../index.js");
}

async function loadVercelEntry() {
  vi.resetModules();
  return import(vercelEntryPath);
}

const entries = [
  ["src/index.ts", startNodeEntry],
  ["api/index.ts", loadVercelEntry],
] as const;

const refusedUrls: Array<[string, string]> = [
  [
    "remote host",
    `postgres://${SECRET_USER}:${SECRET_PASSWORD}@${REMOTE_HOST}:5432/parker_api`,
  ],
  [
    "other local database",
    `postgres://${SECRET_USER}:${SECRET_PASSWORD}@localhost:5433/postgres`,
  ],
  ["host parameter pointing remote", `${LOCAL_URL}?host=${REMOTE_HOST}`],
];

let logged: string[] = [];

beforeEach(() => {
  serve.mockReset();
  logged = [];
  vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
    throw new Error(`process.exit(${code})`);
  }) as never);
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    logged.push(args.map(String).join(" "));
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.resetModules();
});

const doubleModes = [
  ["eve double on", "true"],
  ["eve double off", ""],
] as const;

describe.each(entries)("%s", (_name, load) => {
  describe.each(doubleModes)("%s", (_mode, doubleFlag) => {
    describe("House Player enabled", () => {
      it.each(refusedUrls)(
        "refuses to start on %s, without leaking credentials",
        async (_label, databaseUrl) => {
          configure({ databaseUrl, doubleFlag });
          let failure: unknown;
          try {
            await load();
          } catch (error) {
            failure = error;
          }
          expect(failure).toBeInstanceOf(Error);
          const text = [String((failure as Error).message), ...logged].join(
            "\n",
          );
          expect(text).toContain("Refusing");
          expect(text).not.toContain(SECRET_USER);
          expect(text).not.toContain(SECRET_PASSWORD);
          expect(serve).not.toHaveBeenCalled();
        },
      );

      it("refuses to start in preview", async () => {
        configure({
          databaseUrl: refusedUrls[0]![1],
          vercelEnv: "preview",
          nodeEnv: "production",
          doubleFlag,
        });
        await expect(load()).rejects.toThrow();
        expect(serve).not.toHaveBeenCalled();
      });

      it("starts on the local parker_api database", async () => {
        configure({ databaseUrl: LOCAL_URL, doubleFlag });
        await load();
        expect(process.exit).not.toHaveBeenCalled();
      });
    });

    describe("House Player not enabled", () => {
      const remote = refusedUrls[0]![1];

      it.each([
        ["flag off", { houseFlag: "" }],
        ["VERCEL_ENV=production", { vercelEnv: "production" }],
        ["NODE_ENV=production outside preview", { nodeEnv: "production" }],
      ])(
        "loads on a remote database without checking: %s",
        async (_label, overrides) => {
          configure({ databaseUrl: remote, doubleFlag, ...overrides });
          await load();
          expect(process.exit).not.toHaveBeenCalled();
        },
      );
    });
  });
});

describe.each(doubleModes)("src/index.ts serve, %s", (_mode, doubleFlag) => {
  it("does not open the port when refused", async () => {
    configure({ databaseUrl: refusedUrls[0]![1], doubleFlag });
    await expect(startNodeEntry()).rejects.toThrow("process.exit(1)");
    expect(serve).not.toHaveBeenCalled();
  });

  it("opens the port on the local parker_api database", async () => {
    configure({ databaseUrl: LOCAL_URL, doubleFlag });
    await startNodeEntry();
    expect(serve).toHaveBeenCalledTimes(1);
  });

  it("opens the port without checking when House Player is off", async () => {
    configure({ databaseUrl: refusedUrls[0]![1], houseFlag: "", doubleFlag });
    await startNodeEntry();
    expect(serve).toHaveBeenCalledTimes(1);
  });
});
