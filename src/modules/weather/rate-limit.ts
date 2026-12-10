import type { MiddlewareHandler } from "hono";
import { weatherRuntime } from "./store.js";

export const HOURLY_REQUEST_LIMIT = 500;
const WINDOW_SECONDS = 3600;

function clientIp(headers: Headers): string {
  const forwarded = headers.get("x-forwarded-for")?.split(",").at(-1)?.trim();
  return forwarded || headers.get("x-real-ip") || "unknown";
}

export const weatherRateLimit: MiddlewareHandler = async (c, next) => {
  const window = Math.floor(Date.now() / (WINDOW_SECONDS * 1000));
  const count = await weatherRuntime.store.increment(
    `weather:ratelimit:${clientIp(c.req.raw.headers)}:${window}`,
    WINDOW_SECONDS,
  );
  if (count > HOURLY_REQUEST_LIMIT) return c.json({ error: "rate_limited" }, 429);
  await next();
};
