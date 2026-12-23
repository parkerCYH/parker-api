export { authRoutes } from "./routes.js";
export { housePlayerRoutes } from "./house-player-routes.js";
export { assertDeletableHousePlayers, deleteHousePlayerRows } from "./house-player.js";
export { listAppOrigins } from "./app-domains.js";
export {
  canPlayer,
  createVerifiedPlayer,
  getPlayerByEmail,
  getPlayerProfile,
  grantAccess,
  listPlayersWithAccess,
  revokeAccess,
} from "./service.js";
export {
  GOOGLE_FAILED_PATH,
  isStateError,
  mapGoogleError,
  redirectWithCookies,
  startGoogleLogin,
  ADMIN_COMPLETE_PATH,
  takeSocialSession,
} from "./google-login.js";
// 給其他有 Player 路由的 module 用(見 docs/services/auth.md「其他 service 收到 request 時只
// 驗證簽章跟 exp,不查資料庫」):in-process 呼叫,不是新的 HTTP 往返,一樣不查資料庫。
export { auth, AUTH_BASE_PATH, revokeCurrentSession, verifySessionToken } from "./better-auth.js";
export type { AppDomainConfig } from "./app-domains.js";
export { createLoginExchangeCode, createSessionToken, exchangeLoginCode } from "./login-exchange.js";
export { loginExchangeCodes, players, sessions } from "./schema.js";
export { readBearerToken } from "./bearer-token.js";
export { registerOAuthClient, rotateOAuthClientSecret, setOAuthClientRedirectUris } from "./oauth-clients.js";
export { issueAdminToken, revokeOAuthAccessToken, verifyAdminToken } from "./admin-token.js";
