import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import type { Context } from "hono";
import { canPlayer, readBearerToken, verifySessionToken } from "../auth/index.js";
import {
  addFavorite,
  FavoriteLimitReached,
  getForecast,
  getWeatherSummary,
  listFavorites,
  PlaceRejected,
  removeFavorite,
  savePlace,
  searchPlaces,
  SummaryUnavailable,
} from "./service.js";
import { weatherDataSchema } from "./open-meteo-client.js";
import { weatherRateLimit } from "./rate-limit.js";
import { identifyAccount, reportEveFailure } from "../../shared/error-report.js";

export const weatherRoutes = new OpenAPIHono();

weatherRoutes.use("*", weatherRateLimit);

const errorSchema = z.object({ error: z.string() });

const rateLimited = {
  description: "同一個 IP 每小時超過 500 次",
  content: { "application/json": { schema: errorSchema } },
};

const placeSchema = z.object({
  id: z.string(),
  osmType: z.string().nullable(),
  osmId: z.string().nullable(),
  name: z.string(),
  class: z.string().nullable(),
  type: z.string().nullable(),
  lat: z.number(),
  lon: z.number(),
  source: z.string(),
});

const invalidPlace = {
  description: "OSM 地點在 Nominatim 查不到,或名稱與 Nominatim 不符",
  content: { "application/json": { schema: errorSchema } },
};

const placeBodySchema = z.object({
  osmType: z.string().min(1).max(50).optional(),
  osmId: z.string().min(1).max(50).optional(),
  name: z.string().min(1).max(200).optional(),
  class: z.string().max(50).optional(),
  type: z.string().max(50).optional(),
  lat: z.number().min(-90).max(90),
  lon: z.number().min(-180).max(180),
});

const forecastRoute = createRoute({
  method: "get",
  path: "/forecast",
  tags: ["weather"],
  summary: "查經緯度的目前天氣、每小時與每日預報(guest 可用,以經緯度快取 1 小時)",
  request: {
    query: z.object({
      latitude: z.coerce.number().min(-90).max(90),
      longitude: z.coerce.number().min(-180).max(180),
    }),
  },
  responses: {
    200: {
      description: "天氣",
      content: { "application/json": { schema: weatherDataSchema.extend({ cached: z.boolean() }) } },
    },
    429: rateLimited,
  },
});

weatherRoutes.openapi(forecastRoute, async (c) => {
  const { latitude, longitude } = c.req.valid("query");
  return c.json(await getForecast(latitude, longitude), 200);
});

const searchRoute = createRoute({
  method: "get",
  path: "/places/search",
  tags: ["weather"],
  summary: "搜尋 Place:先查已存的,不夠再打 Nominatim 並存下來(guest 可用)",
  request: { query: z.object({ q: z.string().trim().min(2).max(200) }) },
  responses: {
    200: {
      description: "搜尋結果",
      content: {
        "application/json": {
          schema: z.object({ source: z.enum(["database", "nominatim"]), results: z.array(placeSchema) }),
        },
      },
    },
    429: rateLimited,
  },
});

weatherRoutes.openapi(searchRoute, async (c) => {
  return c.json(await searchPlaces(c.req.valid("query").q), 200);
});

const savePlaceRoute = createRoute({
  method: "post",
  path: "/places",
  tags: ["weather"],
  summary: "存一個 Place:OSM 地點要經 Nominatim 查證,只有座標的以座標為唯一鍵(guest 可用)",
  request: {
    body: {
      required: true,
      content: {
        "application/json": {
          schema: placeBodySchema,
        },
      },
    },
  },
  responses: {
    200: { description: "Place", content: { "application/json": { schema: placeSchema } } },
    400: invalidPlace,
    429: rateLimited,
  },
});

weatherRoutes.openapi(savePlaceRoute, async (c) => {
  try {
    return c.json(await savePlace(c.req.valid("json")), 200);
  } catch (error) {
    if (error instanceof PlaceRejected) return c.json({ error: "invalid_place" }, 400);
    throw error;
  }
});

type AuthResult = { ok: true; playerId: string } | { ok: false; status: 401 | 403; error: string };

async function authenticatePlayer(c: Context): Promise<AuthResult> {
  const token = readBearerToken(c.req.header("authorization"));
  const session = token ? await verifySessionToken(token) : undefined;
  if (!session) return { ok: false, status: 401, error: "unauthorized" };
  identifyAccount(c, session.playerId);
  if (!(await canPlayer(session.playerId, "weather.access"))) return { ok: false, status: 403, error: "forbidden" };
  return { ok: true, playerId: session.playerId };
}

const unauthorized = {
  description: "沒帶有效的 Bearer token(guest)",
  content: { "application/json": { schema: errorSchema } },
};

const forbidden = {
  description: "沒有 weather.access",
  content: { "application/json": { schema: errorSchema } },
};

const listFavoritesRoute = createRoute({
  method: "get",
  path: "/favorites",
  tags: ["weather"],
  summary: "列出自己的 Favorite(需要 weather.access)",
  responses: {
    200: {
      description: "Favorite 的 Place,依收藏時間排序",
      content: { "application/json": { schema: z.object({ favorites: z.array(placeSchema) }) } },
    },
    401: unauthorized,
    403: forbidden,
    429: rateLimited,
  },
});

weatherRoutes.openapi(listFavoritesRoute, async (c) => {
  const auth = await authenticatePlayer(c);
  if (!auth.ok) return c.json({ error: auth.error }, auth.status);
  return c.json({ favorites: await listFavorites(auth.playerId) }, 200);
});

const addFavoriteRoute = createRoute({
  method: "post",
  path: "/favorites",
  tags: ["weather"],
  summary: "收藏一個 Place,沒存過就一起存;最多 10 個,重複收藏回既有的(需要 weather.access)",
  request: { body: { required: true, content: { "application/json": { schema: placeBodySchema } } } },
  responses: {
    200: { description: "已經收藏過", content: { "application/json": { schema: placeSchema } } },
    201: { description: "新增成功", content: { "application/json": { schema: placeSchema } } },
    400: invalidPlace,
    401: unauthorized,
    403: forbidden,
    409: { description: "已經收藏 10 個", content: { "application/json": { schema: errorSchema } } },
    429: rateLimited,
  },
});

weatherRoutes.openapi(addFavoriteRoute, async (c) => {
  const auth = await authenticatePlayer(c);
  if (!auth.ok) return c.json({ error: auth.error }, auth.status);
  try {
    const { place, created } = await addFavorite(auth.playerId, c.req.valid("json"));
    return created ? c.json(place, 201) : c.json(place, 200);
  } catch (error) {
    if (error instanceof PlaceRejected) return c.json({ error: "invalid_place" }, 400);
    if (error instanceof FavoriteLimitReached) return c.json({ error: "favorite_limit_reached" }, 409);
    throw error;
  }
});

const deleteFavoriteRoute = createRoute({
  method: "delete",
  path: "/favorites/{placeId}",
  tags: ["weather"],
  summary: "刪除自己的一個 Favorite,Place 本身保留(需要 weather.access)",
  request: { params: z.object({ placeId: z.string().min(1).max(200) }) },
  responses: {
    204: { description: "已刪除" },
    401: unauthorized,
    403: forbidden,
    404: { description: "沒有這個 Favorite", content: { "application/json": { schema: errorSchema } } },
    429: rateLimited,
  },
});

weatherRoutes.openapi(deleteFavoriteRoute, async (c) => {
  const auth = await authenticatePlayer(c);
  if (!auth.ok) return c.json({ error: auth.error }, auth.status);
  if (!(await removeFavorite(auth.playerId, c.req.valid("param").placeId))) return c.json({ error: "not_found" }, 404);
  return c.body(null, 204);
});

const summaryRoute = createRoute({
  method: "get",
  path: "/summary",
  tags: ["weather"],
  summary: "查經緯度的 Weather Summary(繁體中文口語摘要,經 eve 產生,以 Place + 小時快取 1 小時,需要 weather.access)",
  request: {
    query: z.object({
      latitude: z.coerce.number().min(-90).max(90),
      longitude: z.coerce.number().min(-180).max(180),
    }),
  },
  responses: {
    200: {
      description: "Weather Summary",
      content: { "application/json": { schema: z.object({ summary: z.string(), cached: z.boolean() }) } },
    },
    401: unauthorized,
    403: forbidden,
    429: rateLimited,
    502: { description: "eve 連不到或回錯誤", content: { "application/json": { schema: errorSchema } } },
  },
});

weatherRoutes.openapi(summaryRoute, async (c) => {
  const auth = await authenticatePlayer(c);
  if (!auth.ok) return c.json({ error: auth.error }, auth.status);
  const { latitude, longitude } = c.req.valid("query");
  try {
    return c.json(await getWeatherSummary(latitude, longitude), 200);
  } catch (error) {
    if (error instanceof SummaryUnavailable) {
      reportEveFailure(c, "weather_summary", error.eveStatus);
      return c.json({ error: "eve_unreachable" }, 502);
    }
    throw error;
  }
});
