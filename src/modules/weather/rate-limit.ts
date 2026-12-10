import type { MiddlewareHandler } from "hono";
import { weatherRuntime } from "./store.js";

export const HOURLY_REQUEST_LIMIT = 500;
export const WINDOW_SECONDS = 3600;

function clientIp(headers: Headers): string {
  const forwarded = headers.get("x-forwarded-for")?.split(",").at(-1)?.trim();
  return forwarded || headers.get("x-real-ip") || "unknown";
}

export function rateLimitKey(ip: string): string {
  const window = Math.floor(Date.now() / (WINDOW_SECONDS * 1000));
  return `weather:ratelimit:${ip}:${window}`;
}

export const weatherRateLimit: MiddlewareHandler = async (c, next) => {
  const count = await weatherRuntime.store.increment(rateLimitKey(clientIp(c.req.raw.headers)), WINDOW_SECONDS);
  if (count > HOURLY_REQUEST_LIMIT) return c.json({ error: "rate_limited" }, 429);
  await next();
};
