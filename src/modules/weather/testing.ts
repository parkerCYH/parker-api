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
