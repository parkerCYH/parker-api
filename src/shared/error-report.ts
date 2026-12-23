import * as Sentry from "@sentry/node";
import { waitUntil } from "@vercel/functions";
import type { Context } from "hono";
import { matchedRoutes } from "hono/route";
import { env } from "./env.js";
import { describeError, exceptionChain, formatError, MASK } from "./error-scrub.js";

const FLUSH_TIMEOUT_MS = 2000;

export type EveFeature = "bloodwork_recognition" | "health_advice" | "cat_care_chat" | "weather_summary";

declare module "hono" {
  interface ContextVariableMap {
    accountId: string | undefined;
  }
}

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

function routePattern(c: Context) {
  const endpoint = matchedRoutes(c).find((matched) => !matched.path.includes("*"));
  const path = endpoint?.path ?? c.req.routePath;
  return path.replace(/:(\w+)(\{[^}]*\})?\??/g, "{$1}");
}

function send(c: Context, status: number, event: Sentry.Event, tags: Record<string, string> = {}) {
  if (!env.SENTRY_DSN) return;

  try {
    initialize(env.SENTRY_DSN);
    const route = routePattern(c);
    const accountId = c.get("accountId");
    Sentry.captureEvent({
      ...event,
      level: "error",
      transaction: `${c.req.method} ${route}`,
      tags: { method: c.req.method, route, status_code: String(status), ...tags },
      user: accountId ? { id: accountId } : undefined,
    });
    waitUntil(Sentry.flush(FLUSH_TIMEOUT_MS));
  } catch {
    return;
  }
}

export function reportError(c: Context, error: Error, status: number) {
  send(c, status, { exception: { values: exceptionChain(error) } });
}

export function respondEveUnreachable(c: Context, feature: EveFeature, eveStatus: number) {
  const status = 502;
  const failure = eveStatus === 0 ? "unreachable" : "error_response";
  const message = `eve ${failure}: ${feature}`;
  send(c, status, { message }, { feature, eve_failure: failure, eve_status: String(eveStatus) });
  return c.json({ error: "eve_unreachable" as const }, status);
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
        console.error(formatError(error));
        if (error instanceof Error) reportError(c, error, 200);
        controller.error(new Error(error instanceof Error ? describeError(error) : MASK));
      }
    },
    cancel: (reason) => reader.cancel(reason),
  });
}
