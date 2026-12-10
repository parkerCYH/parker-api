import { z } from "zod";
import { weatherRuntime } from "./store.js";

const NOMINATIM_URL = "https://nominatim.openstreetmap.org/search";
const NOMINATIM_LOOKUP_URL = "https://nominatim.openstreetmap.org/lookup";
const NOMINATIM_USER_AGENT = "weather-parker-api/1.0";

export interface NominatimPlace {
  osmType: string;
  osmId: string;
  name: string;
  class: string;
  type: string;
  lat: number;
  lon: number;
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

const OSM_TYPE_LETTERS: Record<string, string> = { node: "N", way: "W", relation: "R" };

function toNominatimPlaces(body: unknown): NominatimPlace[] {
  return nominatimSchema.parse(body).map((item) => ({
    osmType: item.osm_type,
    osmId: String(item.osm_id),
    name: item.display_name,
    class: item.class,
    type: item.type,
    lat: Number(item.lat),
    lon: Number(item.lon),
  }));
}

export async function lookupNominatim(osmType: string, osmId: string): Promise<NominatimPlace | undefined> {
  const letter = OSM_TYPE_LETTERS[osmType];
  if (!letter || !/^\d+$/.test(osmId)) return undefined;
  const url = `${NOMINATIM_LOOKUP_URL}?${new URLSearchParams({ osm_ids: `${letter}${osmId}`, format: "json" })}`;
  const response = await throttleNominatim(() =>
    fetch(url, {
      headers: { "User-Agent": NOMINATIM_USER_AGENT, Accept: "application/json" },
      signal: AbortSignal.timeout(10000),
    }),
  );
  if (!response.ok) throw new Error(`Nominatim responded ${response.status}`);
  return toNominatimPlaces(await response.json()).find(
    (place) => place.osmType === osmType && place.osmId === osmId,
  );
}

export async function searchNominatim(query: string, limit: number): Promise<NominatimPlace[]> {
  const url = `${NOMINATIM_URL}?${new URLSearchParams({ q: query, format: "json", limit: String(limit) })}`;
  const response = await throttleNominatim(() =>
    fetch(url, {
      headers: { "User-Agent": NOMINATIM_USER_AGENT, Accept: "application/json" },
      signal: AbortSignal.timeout(10000),
    }),
  );
  if (!response.ok) throw new Error(`Nominatim responded ${response.status}`);
  return toNominatimPlaces(await response.json());
}
