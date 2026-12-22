import { z } from "@hono/zod-openapi";

const taipeiDateFormat = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Taipei",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export const nonFutureDateSchema = z.string().date().refine(
  (value) => value <= taipeiDateFormat.format(new Date()),
  { message: "birthdate must not be in the future" },
);
