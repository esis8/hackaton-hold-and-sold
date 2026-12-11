import { resolveScriptHash } from "@meshsdk/core";
import {
  SETTINGS_TOKEN_NAME, settingsScriptAddress, settingsTypedScript, type SettingsParams,
} from "@contracts-library/meshjs";
import type { ReservationRef } from "./protocol-types.js";

export type SettingsDeployment = Readonly<{
  seedUtxo: ReservationRef;
  authKeyHash: string;
  applyDelay: number;
}>;

function parameters(deployment: SettingsDeployment): SettingsParams {
  const auth = { kind: "key", hash: deployment.authKeyHash } as const;
  return {
    seedUtxo: deployment.seedUtxo,
    proposeAuth: auth,
    applyAuth: auth,
    applyDelay: deployment.applyDelay,
    settingsTokenName: SETTINGS_TOKEN_NAME,
  };
}

export function settingsScriptFor(deployment: SettingsDeployment) {
  return settingsTypedScript(parameters(deployment));
}

export function settingsRefFor(deployment: SettingsDeployment, networkId: 0) {
  const script = settingsScriptFor(deployment);
  return {
    policyId: resolveScriptHash(script.code, script.version),
    tokenName: SETTINGS_TOKEN_NAME,
    address: settingsScriptAddress(script, networkId),
  };
}
