import type { MiddlewareHandler } from "hono";

export const DISABLABLE_APPS = ["cat-care", "weather"] as const;

export type DisablableApp = (typeof DISABLABLE_APPS)[number];

const EVE_CALLBACK_PATH = /^\/api\/v1\/cat-care\/eve-callback\/bloodwork-recognition\/[^/]+$/;

export function parseDisabledApps(value: string): DisablableApp[] {
  const names = value
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean);
  const unknown = names.filter((name) => !(DISABLABLE_APPS as readonly string[]).includes(name));
  if (unknown.length > 0) {
    throw new Error(
      `DISABLED_APPS has unknown app name: ${unknown.join(", ")} (allowed: ${DISABLABLE_APPS.join(", ")})`,
    );
  }
  return names as DisablableApp[];
}

export const rejectDisabledApp: MiddlewareHandler = async (c, next) => {
  if (c.req.method === "POST" && EVE_CALLBACK_PATH.test(c.req.path)) return next();
  return c.json({ error: "app_disabled", message: "This app is temporarily unavailable" }, 503);
};
