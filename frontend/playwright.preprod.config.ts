import { defineConfig } from "@playwright/test";
import { scriptAddress, serializeAddressObj } from "@meshsdk/core";
import fixtureConfig from "./playwright.config";

const settingsPolicyId = "55".repeat(28);
export default defineConfig({
  ...fixtureConfig,
  testMatch: "**/*.preprod.spec.ts",
  use: { ...fixtureConfig.use, baseURL: "http://127.0.0.1:4182" },
  webServer: [true, false].map((configured) => {
    const port = configured ? 4182 : 4183;
    const mode = configured ? "test-preprod" : "test-unconfigured";
    return {
      command: "node node_modules/vite/bin/vite.js --mode " + mode + " --port " + port,
      url: "http://127.0.0.1:" + port,
      reuseExistingServer: false,
      timeout: 60_000,
      env: {
        DEMETER_API_KEY: "",
        PREPROD_SETTINGS_POLICY_ID: configured ? settingsPolicyId : "",
        PREPROD_SETTINGS_ADDRESS: configured ? serializeAddressObj(scriptAddress(settingsPolicyId), 0) : "",
        PREPROD_SETTINGS_TOKEN_NAME: "73657474696e6773",
      },
    };
  }),
});
