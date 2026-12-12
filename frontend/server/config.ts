export function publicSettings(env: Record<string, string | undefined>) {
  const policyId = env.PREPROD_SETTINGS_POLICY_ID ?? "";
  const address = env.PREPROD_SETTINGS_ADDRESS ?? "";
  const tokenName = env.PREPROD_SETTINGS_TOKEN_NAME || "73657474696e6773";
  return {
    policyId: /^[a-f0-9]{56}$/.test(policyId) ? policyId : "",
    tokenName: /^(?:[a-f0-9]{2}){1,32}$/.test(tokenName) ? tokenName : "",
    address: /^addr_test1[a-z0-9]{20,150}$/.test(address) ? address : "",
  };
}
