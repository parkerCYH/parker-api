import { z } from "zod";
import { weatherRuntime } from "./store.js";

const OPEN_METEO_URL = "https://api.open-meteo.com/v1/forecast";
const FORECAST_TTL_SECONDS = 3600;
const FETCH_ATTEMPTS = 3;

const numbers = z.array(z.number());
const strings = z.array(z.string());

const openMeteoSchema = z.object({
  latitude: z.number(),
  longitude: z.number(),
  elevation: z.number(),
  timezone: z.string(),
  timezone_abbreviation: z.string(),
  utc_offset_seconds: z.number(),
  generationtime_ms: z.number(),
  current: z.object({
    temperature_2m: z.number(),
    wind_speed_10m: z.number(),
    wind_direction_10m: z.number(),
    weather_code: z.number(),
    is_day: z.number(),
  }),
  hourly: z.object({
    time: strings,
    temperature_2m: numbers,
    relative_humidity_2m: numbers,
    dewpoint_2m: numbers,
    apparent_temperature: numbers,
    precipitation_probability: numbers,
    precipitation: numbers,
    rain: numbers,
    showers: numbers,
    snowfall: numbers,
    snow_depth: numbers,
    is_day: numbers,
    uv_index: numbers,
    uv_index_clear_sky: numbers,
  }),
  hourly_units: z.record(z.string()),
  daily: z.object({
    time: strings,
    weather_code: numbers,
    temperature_2m_max: numbers,
    temperature_2m_min: numbers,
    apparent_temperature_max: numbers,
    apparent_temperature_min: numbers,
    sunrise: strings,
    sunset: strings,
    uv_index_max: numbers,
    uv_index_clear_sky_max: numbers,
  }),
  daily_units: z.record(z.string()),
});

type OpenMeteoResponse = z.infer<typeof openMeteoSchema>;

export const weatherDataSchema = z.object({
  latitude: z.number(),
  longitude: z.number(),
  elevation: z.number(),
  timezone: z.string(),
  timezone_abbreviation: z.string(),
  utc_offset_seconds: z.number(),
  generationtime_ms: z.number(),
  current_weather: z.object({
    temperature: z.number(),
    windspeed: z.number(),
    winddirection: z.number(),
    weathercode: z.number(),
    is_day: z.number(),
    time: z.number(),
  }),
  daily: z.object({
    time: numbers,
    weathercode: numbers,
    temperature_2m_max: numbers,
    temperature_2m_min: numbers,
    apparent_temperature_max: numbers,
    apparent_temperature_min: numbers,
    sunrise: numbers,
    sunset: numbers,
    uv_index_max: numbers,
    uv_index_clear_sky_max: numbers,
  }),
  daily_units: z.record(z.string()),
  hourly: z.object({
    time: numbers,
    temperature_2m: numbers,
    relativehumidity_2m: numbers,
    dewpoint_2m: numbers,
    apparent_temperature: numbers,
    precipitation_probability: numbers,
    precipitation: numbers,
    rain: numbers,
    showers: numbers,
    snowfall: numbers,
    snow_depth: numbers,
    is_day: numbers,
    uv_index: numbers,
    uv_index_clear_sky: numbers,
  }),
  hourly_units: z.record(z.string()),
});

export type WeatherData = z.infer<typeof weatherDataSchema>;

const toUnix = (value: string) => Math.floor(new Date(value).getTime() / 1000);

function transform(data: OpenMeteoResponse): WeatherData {
  const { hourly, daily } = data;
  return {
    latitude: data.latitude,
    longitude: data.longitude,
    elevation: data.elevation,
    timezone: data.timezone,
    timezone_abbreviation: data.timezone_abbreviation,
    utc_offset_seconds: data.utc_offset_seconds,
    generationtime_ms: data.generationtime_ms,
    current_weather: {
      temperature: data.current.temperature_2m,
      windspeed: data.current.wind_speed_10m,
      winddirection: data.current.wind_direction_10m,
      weathercode: data.current.weather_code,
      is_day: data.current.is_day,
      time: Math.floor(Date.now() / 1000),
    },
    daily: {
      time: daily.time.map(toUnix),
      weathercode: daily.weather_code,
      temperature_2m_max: daily.temperature_2m_max,
      temperature_2m_min: daily.temperature_2m_min,
      apparent_temperature_max: daily.apparent_temperature_max,
      apparent_temperature_min: daily.apparent_temperature_min,
      sunrise: daily.sunrise.map(toUnix),
      sunset: daily.sunset.map(toUnix),
      uv_index_max: daily.uv_index_max,
      uv_index_clear_sky_max: daily.uv_index_clear_sky_max,
    },
    daily_units: {
      ...data.daily_units,
      time: "unixtime",
      weathercode: "wmo code",
      sunrise: "unixtime",
      sunset: "unixtime",
    },
    hourly: {
      time: hourly.time.map(toUnix),
      temperature_2m: hourly.temperature_2m,
      relativehumidity_2m: hourly.relative_humidity_2m,
      dewpoint_2m: hourly.dewpoint_2m,
      apparent_temperature: hourly.apparent_temperature,
      precipitation_probability: hourly.precipitation_probability,
      precipitation: hourly.precipitation,
      rain: hourly.rain,
      showers: hourly.showers,
      snowfall: hourly.snowfall,
      snow_depth: hourly.snow_depth,
      is_day: hourly.is_day,
      uv_index: hourly.uv_index,
      uv_index_clear_sky: hourly.uv_index_clear_sky,
    },
    hourly_units: {
      ...data.hourly_units,
      time: "unixtime",
      relativehumidity_2m: data.hourly_units.relative_humidity_2m ?? "",
      is_day: "",
    },
  };
}

function buildUrl(latitude: number, longitude: number): string {
  const params = new URLSearchParams({
    latitude: String(latitude),
    longitude: String(longitude),
    current: "temperature_2m,wind_speed_10m,wind_direction_10m,weather_code,is_day",
    hourly:
      "temperature_2m,relative_humidity_2m,dewpoint_2m,apparent_temperature,precipitation_probability,precipitation,rain,showers,snowfall,snow_depth,is_day,uv_index,uv_index_clear_sky",
    daily:
      "weather_code,temperature_2m_max,temperature_2m_min,apparent_temperature_max,apparent_temperature_min,sunrise,sunset,uv_index_max,uv_index_clear_sky_max",
    timezone: "auto",
  });
  return `${OPEN_METEO_URL}?${params}`;
}

async function fetchOpenMeteo(url: string): Promise<OpenMeteoResponse> {
  const response = await fetch(url, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) throw new Error(`Open-Meteo responded ${response.status}`);
  return openMeteoSchema.parse(await response.json());
}

async function fetchWithRetry(url: string): Promise<OpenMeteoResponse> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fetchOpenMeteo(url);
    } catch (error) {
      if (attempt === FETCH_ATTEMPTS) throw error;
      await new Promise((resolve) => setTimeout(resolve, weatherRuntime.retryDelayMs * attempt));
    }
  }
}

export async function getForecast(latitude: number, longitude: number): Promise<WeatherData & { cached: boolean }> {
  const key = `weather:forecast:${latitude}:${longitude}`;
  const cached = weatherDataSchema.safeParse(await weatherRuntime.store.get(key));
  if (cached.success) return { ...cached.data, cached: true };

  const fresh = weatherDataSchema.parse(transform(await fetchWithRetry(buildUrl(latitude, longitude))));
  await weatherRuntime.store.set(key, fresh, FORECAST_TTL_SECONDS);
  return { ...fresh, cached: false };
}
