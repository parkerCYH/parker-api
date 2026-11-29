import { env } from "./env.js";

interface GateInput {
  flag: string;
  vercelEnv: string;
  nodeEnv: string;
}

export function evaluateHousePlayerGate({ flag, vercelEnv, nodeEnv }: GateInput): boolean {
  if (flag !== "true") return false;
  if (vercelEnv === "production") return false;
  if (nodeEnv === "production") return vercelEnv === "preview";
  return true;
}

export function isHousePlayerEnabled(): boolean {
  return evaluateHousePlayerGate({
    flag: env.HOUSE_PLAYER_ENABLED,
    vercelEnv: env.VERCEL_ENV,
    nodeEnv: env.NODE_ENV,
  });
}

interface EveDoubleGateInput extends GateInput {
  doubleFlag: string;
}

export function evaluateEveDoubleGate({ doubleFlag, ...houseInput }: EveDoubleGateInput): boolean {
  return doubleFlag === "true" && evaluateHousePlayerGate(houseInput);
}

export function isEveDoubleEnabled(): boolean {
  return evaluateEveDoubleGate({
    flag: env.HOUSE_PLAYER_ENABLED,
    doubleFlag: env.EVE_DOUBLE_ENABLED,
    vercelEnv: env.VERCEL_ENV,
    nodeEnv: env.NODE_ENV,
  });
}
