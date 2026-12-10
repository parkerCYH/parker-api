import { eq, ilike } from "drizzle-orm";
import { db } from "../../shared/db.js";
import { places } from "./schema.js";

export type PlaceRow = typeof places.$inferSelect;

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

export async function insertPlaceIfAbsent(values: typeof places.$inferInsert): Promise<PlaceRow> {
  await db.insert(places).values(values).onConflictDoNothing();
  const [row] = await db.select().from(places).where(eq(places.id, values.id));
  return row;
}

export async function findPlacesByName(query: string, limit: number): Promise<PlaceRow[]> {
  return db.select().from(places).where(ilike(places.name, `%${escapeLike(query)}%`)).limit(limit);
}
