import { eq, ilike } from "drizzle-orm";
import { z } from "zod";
import { db } from "../../shared/db.js";
import { places } from "./schema.js";
import { weatherRuntime } from "./store.js";

const NOMINATIM_URL = "https://nominatim.openstreetmap.org/search";
const NOMINATIM_USER_AGENT = "weather-parker-api/1.0";
const SEARCH_LIMIT = 5;

export interface PlaceInput {
  osmType?: string;
  osmId?: string;
  name?: string;
  class?: string;
  type?: string;
  lat: number;
  lon: number;
  source?: string;
}

export interface PlaceResult {
  id: string;
  osmType: string | null;
  osmId: string | null;
  name: string;
  class: string | null;
  type: string | null;
  lat: number;
  lon: number;
  source: string;
}

const nominatimSchema = z.array(
  z.object({
    osm_type: z.string(),
    osm_id: z.number(),
    display_name: z.string(),
    class: z.string(),
    type: z.string(),
    lat: z.string(),
    lon: z.string(),
  }),
);

function toResult(row: typeof places.$inferSelect): PlaceResult {
  return {
    id: row.id,
    osmType: row.osmType,
    osmId: row.osmId,
    name: row.name,
    class: row.class,
    type: row.type,
    lat: row.lat,
    lon: row.lon,
    source: row.source,
  };
}

function coordinateId(lat: number, lon: number): string {
  return `coord:${lat.toFixed(4)},${lon.toFixed(4)}`;
}

export async function savePlace(input: PlaceInput): Promise<PlaceResult> {
  const isOsm = Boolean(input.osmType && input.osmId);
  const id = isOsm ? `${input.osmType}:${input.osmId}` : coordinateId(input.lat, input.lon);
  const [lat, lon] = isOsm ? [input.lat, input.lon] : [Number(input.lat.toFixed(4)), Number(input.lon.toFixed(4))];
  await db
    .insert(places)
    .values({
      id,
      osmType: isOsm ? input.osmType : null,
      osmId: isOsm ? input.osmId : null,
      name: input.name ?? `${lat}, ${lon}`,
      class: input.class ?? null,
      type: input.type ?? null,
      lat,
      lon,
      source: input.source ?? (isOsm ? "Nominatim" : "coordinates"),
    })
    .onConflictDoNothing();
  const [row] = await db.select().from(places).where(eq(places.id, id));
  return toResult(row);
}

let nominatimQueue: Promise<unknown> = Promise.resolve();

function throttleNominatim<T>(task: () => Promise<T>): Promise<T> {
  const run = nominatimQueue.then(async () => {
    try {
      return await task();
    } finally {
      await new Promise((resolve) => setTimeout(resolve, weatherRuntime.nominatimIntervalMs));
    }
  });
  nominatimQueue = run.catch(() => undefined);
  return run;
}

async function searchNominatim(query: string): Promise<PlaceInput[]> {
  const url = `${NOMINATIM_URL}?${new URLSearchParams({ q: query, format: "json", limit: String(SEARCH_LIMIT) })}`;
  const response = await throttleNominatim(() =>
    fetch(url, {
      headers: { "User-Agent": NOMINATIM_USER_AGENT, Accept: "application/json" },
      signal: AbortSignal.timeout(10000),
    }),
  );
  if (!response.ok) throw new Error(`Nominatim responded ${response.status}`);
  return nominatimSchema.parse(await response.json()).map((item) => ({
    osmType: item.osm_type,
    osmId: String(item.osm_id),
    name: item.display_name,
    class: item.class,
    type: item.type,
    lat: Number(item.lat),
    lon: Number(item.lon),
    source: "Nominatim",
  }));
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

export async function searchPlaces(
  query: string,
): Promise<{ source: "database" | "nominatim"; results: PlaceResult[] }> {
  const stored = (await db.select().from(places).where(ilike(places.name, `%${escapeLike(query)}%`)).limit(SEARCH_LIMIT)).map(
    toResult,
  );
  if (stored.length >= SEARCH_LIMIT) return { source: "database", results: stored };

  const found = await Promise.all((await searchNominatim(query)).map(savePlace));
  const known = new Set(stored.map((place) => place.id));
  return { source: "nominatim", results: [...stored, ...found.filter((place) => !known.has(place.id))] };
}
