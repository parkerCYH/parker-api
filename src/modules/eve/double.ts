import { activeDatabaseUrl } from "../../shared/db.js";
import { env } from "../../shared/env.js";
import { assertLocalParkerApiDatabase } from "../../shared/local-database-guard.js";
import type { BloodworkValues, HealthAdviceContent } from "../cat-care/schema.js";

export { isEveDoubleEnabled } from "../../shared/house-player-gate.js";

const LOCAL_CALLBACK_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);

export class EveDoubleConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EveDoubleConfigError";
  }
}

export const DOUBLE_CHAT_CHUNKS = ["[eve double] ", "fixed chat reply ", "for local testing."];

export const DOUBLE_HEALTH_ADVICE: HealthAdviceContent = {
  abnormalFindings: ["[eve double] fixed abnormal finding"],
  possibleCauses: ["[eve double] fixed possible cause"],
  recommendedActions: ["[eve double] fixed recommended action"],
};

export const DOUBLE_BLOODWORK_VALUES: BloodworkValues = { glu: 105, crea: 1.4, bun: 30 };

export function assertEveDoubleDatabase(): void {
  assertLocalParkerApiDatabase(activeDatabaseUrl());
}

export function assertLocalCallbackUrl(callbackUrl: string): URL {
  let url: URL;
  try {
    url = new URL(callbackUrl);
  } catch {
    throw new EveDoubleConfigError("eve double: callback URL is not a valid URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new EveDoubleConfigError("eve double: callback URL must be http or https");
  }
  if (!LOCAL_CALLBACK_HOSTNAMES.has(url.hostname)) {
    throw new EveDoubleConfigError(
      `eve double: callback host "${url.hostname}" is not local; set PARKER_API_BASE_URL to this local parker-api`,
    );
  }
  return url;
}

export function assertEveDoubleRecognitionReady(callbackUrl: string): void {
  if (!env.EVE_TO_PARKER_KEY) {
    throw new EveDoubleConfigError(
      "eve double: EVE_TO_PARKER_KEY is not set, so the recognition callback would be rejected",
    );
  }
  assertLocalCallbackUrl(callbackUrl);
}

export function chatReplyStream(): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let index = 0;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (index >= DOUBLE_CHAT_CHUNKS.length) {
        controller.close();
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 5));
      controller.enqueue(encoder.encode(DOUBLE_CHAT_CHUNKS[index]));
      index += 1;
    },
  });
}

export function scheduleRecognitionCallback(callbackUrl: string): void {
  setTimeout(() => {
    void deliverRecognitionCallback(callbackUrl);
  }, 50);
}

export async function deliverRecognitionCallback(callbackUrl: string): Promise<void> {
  try {
    const url = assertLocalCallbackUrl(callbackUrl);
    const res = await fetch(url, {
      method: "POST",
      redirect: "manual",
      headers: { "content-type": "application/json", "x-eve-to-parker-key": env.EVE_TO_PARKER_KEY },
      body: JSON.stringify({ status: "success", data: DOUBLE_BLOODWORK_VALUES }),
    });
    if (!res.ok) console.error(`[eve double] recognition callback answered ${res.status}`);
  } catch (error) {
    console.error("[eve double] recognition callback failed", error);
  }
}
