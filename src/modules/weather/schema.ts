import { doublePrecision, pgSchema, text, timestamp } from "drizzle-orm/pg-core";

export const weatherSchema = pgSchema("weather");

export const places = weatherSchema.table("places", {
  id: text("id").primaryKey(),
  osmType: text("osm_type"),
  osmId: text("osm_id"),
  name: text("name").notNull(),
  class: text("class"),
  type: text("type"),
  lat: doublePrecision("lat").notNull(),
  lon: doublePrecision("lon").notNull(),
  source: text("source").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
