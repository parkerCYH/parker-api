import { eq, like } from "drizzle-orm";
import { db } from "../../shared/db.js";
import { places } from "./schema.js";
import { HOURLY_REQUEST_LIMIT, WINDOW_SECONDS, rateLimitKey } from "./rate-limit.js";
import { createMemoryStore, weatherRuntime } from "./store.js";

export function resetWeatherRuntimeForTest() {
  weatherRuntime.store = createMemoryStore();
  weatherRuntime.nominatimIntervalMs = 0;
  weatherRuntime.retryDelayMs = 0;
}

export async function deletePlacesNamedLike(pattern: string) {
  await db.delete(places).where(like(places.name, pattern));
}

export async function deletePlaceById(id: string) {
  await db.delete(places).where(eq(places.id, id));
}

export async function findPlaceRowsById(id: string) {
  return db.select().from(places).where(eq(places.id, id));
}

export async function useUpAllButLastRateLimitSlot(ip: string) {
  for (let i = 0; i < HOURLY_REQUEST_LIMIT - 1; i++) {
    await weatherRuntime.store.increment(rateLimitKey(ip), WINDOW_SECONDS);
  }
}

export const openMeteoBody = {
  latitude: 25.03,
  longitude: 121.56,
  elevation: 10,
  timezone: "Asia/Taipei",
  timezone_abbreviation: "CST",
  utc_offset_seconds: 28800,
  generationtime_ms: 0.5,
  current: { temperature_2m: 24.5, wind_speed_10m: 7, wind_direction_10m: 90, weather_code: 3, is_day: 1 },
  hourly_units: { time: "iso8601", temperature_2m: "°C", relative_humidity_2m: "%" },
  hourly: {
    time: ["2026-12-10T00:00", "2026-12-10T01:00"],
    temperature_2m: [20, 21],
    relative_humidity_2m: [70, 71],
    dewpoint_2m: [15, 15],
    apparent_temperature: [19, 20],
    precipitation_probability: [10, 20],
    precipitation: [0, 0],
    rain: [0, 0],
    showers: [0, 0],
    snowfall: [0, 0],
    snow_depth: [0, 0],
    is_day: [0, 0],
    uv_index: [0, 0],
    uv_index_clear_sky: [0, 0],
  },
  daily_units: { time: "iso8601", temperature_2m_max: "°C" },
  daily: {
    time: ["2026-12-10"],
    weather_code: [3],
    temperature_2m_max: [26],
    temperature_2m_min: [18],
    apparent_temperature_max: [27],
    apparent_temperature_min: [17],
    sunrise: ["2026-12-10T06:30"],
    sunset: ["2026-12-10T17:00"],
    uv_index_max: [5],
    uv_index_clear_sky_max: [6],
  },
};

export { weatherRuntime };
