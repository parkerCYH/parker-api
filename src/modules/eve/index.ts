export { pingEve, requestBloodworkRecognition, requestChatReply, requestHealthAdvice, requestWeatherSummary } from "./client.js";
export type {
  ChatCatCareData,
  ChatMessage,
  EvePingResult,
  RequestChatReplyResult,
  RequestEveResult,
  RequestHealthAdviceResult,
  RequestWeatherSummaryResult,
  WeatherSummaryInput,
} from "./client.js";
export { eveRoutes } from "./routes.js";
export { verifyEveCallback } from "./callback-auth.js";
export { EveDoubleConfigError, assertEveDoubleRecognitionReady, isEveDoubleEnabled } from "./double.js";
