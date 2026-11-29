import type { ErrorHandler } from "hono";
import { EveDoubleConfigError } from "../modules/eve/double.js";
import { DatabaseGuardError } from "./local-database-guard.js";

/**
 * README「錯誤訊息隔離」:任何非預期錯誤只寫進 log,回應一律是模糊安全的 JSON,
 * 避免 SQL / 資料庫結構等內部細節外洩。
 */
export const errorHandler: ErrorHandler = (err, c) => {
  if (err instanceof DatabaseGuardError) {
    return c.json({ error: "database_not_local", message: err.message }, 403);
  }
  if (err instanceof EveDoubleConfigError) {
    return c.json({ error: "eve_double_misconfigured", message: err.message }, 503);
  }

  console.error(err);

  return c.json(
    {
      error: "internal_server_error",
      message: "An unexpected error occurred",
    },
    500,
  );
};
