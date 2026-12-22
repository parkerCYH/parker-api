import { requestWeatherSummary } from "../eve/index.js";
import { lookupNominatim, searchNominatim } from "./nominatim-client.js";
import { fetchWeather, type WeatherData, weatherDataSchema } from "./open-meteo-client.js";
import {
  addFavoriteWithPlace,
  countFavorites,
  deleteFavorite,
  FavoriteLimitReached,
  findPlaceById,
  findPlacesByName,
  insertPlaceIfAbsent,
  isFavorite,
  listFavoritePlaces,
  type PlaceRow,
} from "./repository.js";
import type { places } from "./schema.js";
import { weatherRuntime } from "./store.js";

const SEARCH_LIMIT = 5;
const FORECAST_TTL_SECONDS = 3600;
const SUMMARY_TTL_SECONDS = 3600;
const FORECAST_DECIMALS = 2;
const PLACE_COORDINATE_DECIMALS = 4;
export const FAVORITE_LIMIT = 10;

export class PlaceRejected extends Error {}

export class SummaryUnavailable extends Error {
  constructor(readonly eveStatus: number) {
    super("weather summary unavailable");
  }
}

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

function isOsmInput(input: PlaceInput): input is PlaceInput & { osmType: string; osmId: string } {
  return Boolean(input.osmType && input.osmId);
}

function coordinatePlaceId(lat: number, lon: number): string {
  return `coord:${lat.toFixed(PLACE_COORDINATE_DECIMALS)},${lon.toFixed(PLACE_COORDINATE_DECIMALS)}`;
}

function placeIdOf(input: PlaceInput): string {
  if (isOsmInput(input)) return `${input.osmType}:${input.osmId}`;
  return coordinatePlaceId(round(input.lat, PLACE_COORDINATE_DECIMALS), round(input.lon, PLACE_COORDINATE_DECIMALS));
}

async function resolvePlace(input: PlaceInput): Promise<typeof places.$inferInsert> {
  if (!isOsmInput(input)) {
    const lat = round(input.lat, PLACE_COORDINATE_DECIMALS);
    const lon = round(input.lon, PLACE_COORDINATE_DECIMALS);
    return {
      id: coordinatePlaceId(lat, lon),
      osmType: null,
      osmId: null,
      name: input.name ?? `${lat}, ${lon}`,
      class: input.class ?? null,
      type: input.type ?? null,
      lat,
      lon,
      source: "coordinates",
    };
  }
  const id = placeIdOf(input);
  const stored = await findPlaceById(id);
  if (stored && stored.source === "Nominatim" && (input.name === undefined || input.name === stored.name)) {
    return stored;
  }
  const found = await lookupNominatim(input.osmType, input.osmId);
  if (!found || (input.name !== undefined && input.name !== found.name)) throw new PlaceRejected();
  return {
    id,
    osmType: found.osmType,
    osmId: found.osmId,
    name: found.name,
    class: found.class,
    type: found.type,
    lat: found.lat,
    lon: found.lon,
    source: "Nominatim",
  };
}

export async function savePlace(input: PlaceInput): Promise<PlaceResult> {
  return toResult(await insertPlaceIfAbsent(await resolvePlace(input)));
}

export { FavoriteLimitReached };

export async function listFavorites(playerId: string): Promise<PlaceResult[]> {
  return (await listFavoritePlaces(playerId)).map(toResult);
}

export async function addFavorite(
  playerId: string,
  input: PlaceInput,
): Promise<{ place: PlaceResult; created: boolean }> {
  const id = placeIdOf(input);
  const existing = await isFavorite(playerId, id);
  if (!existing && (await countFavorites(playerId)) >= FAVORITE_LIMIT) throw new FavoriteLimitReached();
  const place = await resolvePlace(input);
  return { place: toResult(await addFavoriteWithPlace(playerId, place, FAVORITE_LIMIT)), created: !existing };
}

export async function removeFavorite(playerId: string, placeId: string): Promise<boolean> {
  return deleteFavorite(playerId, placeId);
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

export async function getWeatherSummary(latitude: number, longitude: number): Promise<{ summary: string; cached: boolean }> {
  const lat = round(latitude, FORECAST_DECIMALS);
  const lon = round(longitude, FORECAST_DECIMALS);
  const hour = Math.floor(Date.now() / (SUMMARY_TTL_SECONDS * 1000));
  const key = `weather:summary:${lat}:${lon}:${hour}`;
  const cached = await weatherRuntime.store.get(key);
  if (typeof cached === "string" && cached !== "") return { summary: cached, cached: true };

  const result = await requestWeatherSummary(await getForecast(lat, lon));
  if (result.kind !== "ok") throw new SummaryUnavailable(result.status);
  await weatherRuntime.store.set(key, result.summary, SUMMARY_TTL_SECONDS);
  return { summary: result.summary, cached: false };
}
