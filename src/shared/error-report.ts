import * as Sentry from "@sentry/node";
import { waitUntil } from "@vercel/functions";
import type { Context } from "hono";
import { env } from "./env.js";
import { exceptionChain } from "./error-scrub.js";

const FLUSH_TIMEOUT_MS = 2000;

export type EveFeature = "bloodwork_recognition" | "health_advice" | "cat_care_chat" | "weather_summary";

let initialized = false;

function initialize(dsn: string) {
  if (initialized) return;
  Sentry.init({
    dsn,
    environment: env.VERCEL_ENV || env.NODE_ENV || "development",
    release: env.VERCEL_GIT_COMMIT_SHA || undefined,
    defaultIntegrations: false,
    integrations: [],
    includeServerName: false,
    sendClientReports: false,
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      databaseQueryData: false,
      stackFrameVariables: false,
      frameContextLines: 0,
      queues: false,
      genAI: { inputs: false, outputs: false },
    },
  });
  initialized = true;
}

export function identifyAccount(c: Context, accountId: string) {
  c.set("accountId", accountId);
}

function send(c: Context, status: number, event: Sentry.Event, tags: Record<string, string> = {}) {
  if (!env.SENTRY_DSN) return;

  try {
    initialize(env.SENTRY_DSN);
    const route = c.req.routePath.replace(/:(\w+)(\{[^}]*\})?\??/g, "{$1}");
    const accountId: string | undefined = c.get("accountId");
    Sentry.captureEvent({
      ...event,
      level: "error",
      transaction: `${c.req.method} ${route}`,
      tags: { method: c.req.method, route, status_code: String(status), ...tags },
      user: accountId ? { id: accountId } : undefined,
    });
    waitUntil(Sentry.flush(FLUSH_TIMEOUT_MS));
  } catch (failure) {
    console.error(failure);
  }
}

export function reportError(c: Context, error: Error, status: number) {
  send(c, status, { exception: { values: exceptionChain(error) } });
}

export function reportEveFailure(c: Context, feature: EveFeature, eveStatus: number) {
  const failure = eveStatus === 0 ? "unreachable" : "error_response";
  const message = `eve ${failure}: ${feature}`;
  send(c, 502, { message }, { feature, eve_failure: failure, eve_status: String(eveStatus) });
}

export function reportStreamErrors(c: Context, stream: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
  const reader = stream.getReader();

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) controller.close();
        else controller.enqueue(value);
      } catch (error) {
        console.error(error);
        if (error instanceof Error) reportError(c, error, 200);
        controller.error(error);
      }
    },
    cancel: (reason) => reader.cancel(reason),
  });
}
