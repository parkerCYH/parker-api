import { and, asc, count, eq, ilike, sql } from "drizzle-orm";
import { db } from "../../shared/db.js";
import { favorites, places } from "./schema.js";

export type PlaceRow = typeof places.$inferSelect;

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

export class FavoriteLimitReached extends Error {}

export async function findPlaceById(id: string): Promise<PlaceRow | undefined> {
  const [row] = await db.select().from(places).where(eq(places.id, id));
  return row;
}

export async function listFavoritePlaces(playerId: string): Promise<PlaceRow[]> {
  const rows = await db
    .select({ place: places })
    .from(favorites)
    .innerJoin(places, eq(favorites.placeId, places.id))
    .where(eq(favorites.playerId, playerId))
    .orderBy(asc(favorites.createdAt), asc(favorites.placeId));
  return rows.map((row) => row.place);
}

export async function isFavorite(playerId: string, placeId: string): Promise<boolean> {
  const [row] = await db
    .select({ placeId: favorites.placeId })
    .from(favorites)
    .where(and(eq(favorites.playerId, playerId), eq(favorites.placeId, placeId)));
  return Boolean(row);
}

export async function countFavorites(playerId: string): Promise<number> {
  const [row] = await db.select({ total: count() }).from(favorites).where(eq(favorites.playerId, playerId));
  return row?.total ?? 0;
}

export async function addFavoriteWithPlace(
  playerId: string,
  place: typeof places.$inferInsert,
  limit: number,
): Promise<PlaceRow> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`weather:favorites:${playerId}`}))`);
    const [current] = await tx.select({ total: count() }).from(favorites).where(eq(favorites.playerId, playerId));
    const [existing] = await tx
      .select({ placeId: favorites.placeId })
      .from(favorites)
      .where(and(eq(favorites.playerId, playerId), eq(favorites.placeId, place.id)));
    if (!existing && (current?.total ?? 0) >= limit) throw new FavoriteLimitReached();
    await tx.insert(places).values(place).onConflictDoNothing();
    await tx.insert(favorites).values({ playerId, placeId: place.id }).onConflictDoNothing();
    const [row] = await tx.select().from(places).where(eq(places.id, place.id));
    return row!;
  });
}

export async function deleteFavorite(playerId: string, placeId: string): Promise<boolean> {
  const rows = await db
    .delete(favorites)
    .where(and(eq(favorites.playerId, playerId), eq(favorites.placeId, placeId)))
    .returning({ placeId: favorites.placeId });
  return rows.length > 0;
}

export async function insertPlaceIfAbsent(values: typeof places.$inferInsert): Promise<PlaceRow> {
  await db.insert(places).values(values).onConflictDoNothing();
  const [row] = await db.select().from(places).where(eq(places.id, values.id));
  return row;
}

export async function findPlacesByName(query: string, limit: number): Promise<PlaceRow[]> {
  return db.select().from(places).where(ilike(places.name, `%${escapeLike(query)}%`)).limit(limit);
}
