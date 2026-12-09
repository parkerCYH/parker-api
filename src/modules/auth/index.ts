export { authRoutes } from "./routes.js";
export { housePlayerRoutes } from "./house-player-routes.js";
export { assertDeletableHousePlayers, deleteHousePlayerRows, upsertFixedHousePlayer } from "./house-player.js";
export { generatePassword, hashPassword, verifyPassword } from "./password.js";
export { listAppOrigins } from "./app-domains.js";
export {
  canPlayer,
  createCredentialPlayer,
  setCredentialPlayerPassword,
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
  takeSocialSession,
} from "./google-login.js";
// 給其他有 Player 路由的 module 用(見 docs/services/auth.md「其他 service 收到 request 時只
// 驗證簽章跟 exp,不查資料庫」):in-process 呼叫,不是新的 HTTP 往返,一樣不查資料庫。
export { auth, AUTH_BASE_PATH, revokeCurrentSession, verifySessionToken } from "./better-auth.js";
export type { AppDomainConfig } from "./app-domains.js";
export { createLoginExchangeCode, createSessionToken, exchangeLoginCode } from "./login-exchange.js";
export { revokeSessionToken, signInWithPassword } from "./credential-login.js";
export { loginExchangeCodes, players, sessions } from "./schema.js";
export { readBearerToken } from "./bearer-token.js";
