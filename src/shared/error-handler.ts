import type { ErrorHandler } from "hono";
import { HTTPException } from "hono/http-exception";
import { reportError } from "./error-report.js";
import { formatError } from "./error-scrub.js";

export const errorHandler: ErrorHandler = (err, c) => {
  console.error(formatError(err));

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
