import { defineConfig } from "@playwright/test";
import { scriptAddress, serializeAddressObj } from "@meshsdk/core";
import fixtureConfig from "./playwright.config";

const settingsPolicyId = "55".repeat(28);
export default defineConfig({
  ...fixtureConfig,
  testMatch: "**/*.preprod.spec.ts",
  webServer: {
    command: "npm run preprod",
    url: "http://127.0.0.1:4173",
    reuseExistingServer: false,
    timeout: 60_000,
    env: {
      DEMETER_API_KEY: "",
      PREPROD_SETTINGS_POLICY_ID: settingsPolicyId,
      PREPROD_SETTINGS_ADDRESS: serializeAddressObj(scriptAddress(settingsPolicyId), 0),
      PREPROD_SETTINGS_TOKEN_NAME: "73657474696e6773",
    },
  },
});
