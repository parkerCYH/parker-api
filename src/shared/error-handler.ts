import type { ErrorHandler } from "hono";
import { HTTPException } from "hono/http-exception";
import { EveDoubleConfigError } from "../modules/eve/index.js";
import { reportError } from "./error-report.js";

/**
 * README「錯誤訊息隔離」:任何非預期錯誤只寫進 log,回應一律是模糊安全的 JSON,
 * 避免 SQL / 資料庫結構等內部細節外洩。
 */
export const errorHandler: ErrorHandler = (err, c) => {
  if (err instanceof EveDoubleConfigError) {
    return c.json({ error: "eve_double_misconfigured", message: err.message }, 503);
  }

  console.error(err);

  const status = err instanceof HTTPException && err.status >= 400 && err.status < 500 ? err.status : 500;
  if (status === 500) reportError(c, err, status);

  return c.json(
    {
      error: "internal_server_error",
      message: "An unexpected error occurred",
    },
    status,
  );
};
