import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import { getForecast, savePlace, searchPlaces } from "./service.js";
import { weatherDataSchema } from "./open-meteo-client.js";
import { weatherRateLimit } from "./rate-limit.js";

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
  summary: "存一個 Place:OSM 地點以類型加 id 為唯一鍵,只有座標的以座標為唯一鍵(guest 可用)",
  request: {
    body: {
      required: true,
      content: {
        "application/json": {
          schema: z.object({
            osmType: z.string().min(1).max(50).optional(),
            osmId: z.string().min(1).max(50).optional(),
            name: z.string().min(1).max(200).optional(),
            class: z.string().max(50).optional(),
            type: z.string().max(50).optional(),
            lat: z.number().min(-90).max(90),
            lon: z.number().min(-180).max(180),
          }),
        },
      },
    },
  },
  responses: {
    200: { description: "Place", content: { "application/json": { schema: placeSchema } } },
    429: rateLimited,
  },
});

weatherRoutes.openapi(savePlaceRoute, async (c) => {
  return c.json(await savePlace(c.req.valid("json")), 200);
});
