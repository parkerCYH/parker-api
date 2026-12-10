import { Redis } from "@upstash/redis";
import { env } from "../../shared/env.js";

export interface WeatherStore {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown, ttlSeconds: number): Promise<void>;
  increment(key: string, ttlSeconds: number): Promise<number>;
}

export function createMemoryStore(): WeatherStore {
  const entries = new Map<string, { value: unknown; expiresAt: number }>();

  function read(key: string) {
    const entry = entries.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= Date.now()) {
      entries.delete(key);
      return undefined;
    }
    return entry;
  }

  return {
    async get(key) {
      return read(key)?.value ?? null;
    },
    async set(key, value, ttlSeconds) {
      entries.set(key, { value, expiresAt: Date.now() + ttlSeconds * 1000 });
    },
    async increment(key, ttlSeconds) {
      const current = read(key);
      const next = (typeof current?.value === "number" ? current.value : 0) + 1;
      entries.set(key, { value: next, expiresAt: current?.expiresAt ?? Date.now() + ttlSeconds * 1000 });
      return next;
    },
  };
}

export function createUpstashStore(redis: Redis): WeatherStore {
  return {
    async get(key) {
      return redis.get(key);
    },
    async set(key, value, ttlSeconds) {
      await redis.set(key, value, { ex: ttlSeconds });
    },
    async increment(key, ttlSeconds) {
      const count = await redis.incr(key);
      if (count === 1) await redis.expire(key, ttlSeconds);
      return count;
    },
  };
}

function createDefaultStore(): WeatherStore {
  if (env.KV_REST_API_URL && env.KV_REST_API_TOKEN) {
    return createUpstashStore(new Redis({ url: env.KV_REST_API_URL, token: env.KV_REST_API_TOKEN }));
  }
  return createMemoryStore();
}

export const weatherRuntime = {
  store: createDefaultStore(),
  nominatimIntervalMs: 1000,
  retryDelayMs: 1000,
};
