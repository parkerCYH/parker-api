export { pingEve, requestBloodworkRecognition, requestChatReply, requestHealthAdvice } from "./client.js";
export type {
  ChatCatCareData,
  ChatMessage,
  EvePingResult,
  RequestChatReplyResult,
  RequestEveResult,
  RequestHealthAdviceResult,
} from "./client.js";
export { eveRoutes } from "./routes.js";
export { verifyEveCallback } from "./callback-auth.js";
export { EveDoubleConfigError, assertEveDoubleRecognitionReady, isEveDoubleEnabled } from "./double.js";
