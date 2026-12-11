export function publicSettings(env: Record<string, string | undefined>) {
  return {
    policyId: /^[a-f0-9]{56}$/.test(env.PREPROD_SETTINGS_POLICY_ID ?? "") ? env.PREPROD_SETTINGS_POLICY_ID : "",
    tokenName: /^(?:[a-f0-9]{2}){1,32}$/.test(env.PREPROD_SETTINGS_TOKEN_NAME ?? "")
      ? env.PREPROD_SETTINGS_TOKEN_NAME : "73657474696e6773",
    address: /^addr_test1[a-z0-9]{20,150}$/.test(env.PREPROD_SETTINGS_ADDRESS ?? "") ? env.PREPROD_SETTINGS_ADDRESS : "",
  };
}
