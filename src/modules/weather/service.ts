import { searchNominatim } from "./nominatim-client.js";
import { fetchWeather, type WeatherData, weatherDataSchema } from "./open-meteo-client.js";
import { findPlacesByName, insertPlaceIfAbsent, type PlaceRow } from "./repository.js";
import { weatherRuntime } from "./store.js";

const SEARCH_LIMIT = 5;
const FORECAST_TTL_SECONDS = 3600;
const FORECAST_DECIMALS = 2;
const PLACE_COORDINATE_DECIMALS = 4;

export interface PlaceInput {
  osmType?: string;
  osmId?: string;
  name?: string;
  class?: string;
  type?: string;
  lat: number;
  lon: number;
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

function toResult(row: PlaceRow): PlaceResult {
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

function round(value: number, decimals: number): number {
  return Number(value.toFixed(decimals));
}

export async function savePlace(input: PlaceInput): Promise<PlaceResult> {
  const isOsm = Boolean(input.osmType && input.osmId);
  const lat = isOsm ? input.lat : round(input.lat, PLACE_COORDINATE_DECIMALS);
  const lon = isOsm ? input.lon : round(input.lon, PLACE_COORDINATE_DECIMALS);
  const id = isOsm
    ? `${input.osmType}:${input.osmId}`
    : `coord:${lat.toFixed(PLACE_COORDINATE_DECIMALS)},${lon.toFixed(PLACE_COORDINATE_DECIMALS)}`;
  const row = await insertPlaceIfAbsent({
    id,
    osmType: isOsm ? input.osmType : null,
    osmId: isOsm ? input.osmId : null,
    name: input.name ?? `${lat}, ${lon}`,
    class: input.class ?? null,
    type: input.type ?? null,
    lat,
    lon,
    source: isOsm ? "Nominatim" : "coordinates",
  });
  return toResult(row);
}

export async function searchPlaces(
  query: string,
): Promise<{ source: "database" | "nominatim"; results: PlaceResult[] }> {
  const stored = (await findPlacesByName(query, SEARCH_LIMIT)).map(toResult);
  if (stored.length >= SEARCH_LIMIT) return { source: "database", results: stored };

  const found = await Promise.all((await searchNominatim(query, SEARCH_LIMIT)).map(savePlace));
  const known = new Set(stored.map((place) => place.id));
  return { source: "nominatim", results: [...stored, ...found.filter((place) => !known.has(place.id))] };
}

export async function getForecast(latitude: number, longitude: number): Promise<WeatherData & { cached: boolean }> {
  const lat = round(latitude, FORECAST_DECIMALS);
  const lon = round(longitude, FORECAST_DECIMALS);
  const key = `weather:forecast:${lat}:${lon}`;
  const cached = weatherDataSchema.safeParse(await weatherRuntime.store.get(key));
  if (cached.success) return { ...cached.data, cached: true };

  const fresh = await fetchWeather(lat, lon);
  await weatherRuntime.store.set(key, fresh, FORECAST_TTL_SECONDS);
  return { ...fresh, cached: false };
}
