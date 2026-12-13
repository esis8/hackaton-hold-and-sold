import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { publicSettings } from "../frontend/server/config.ts";

const { build } = createRequire(new URL("../off-chain/package.json", import.meta.url))("esbuild");
const settings = publicSettings(process.env);
if (!settings.policyId || !settings.address || !settings.tokenName) throw new Error("Missing public Preprod Settings.");

await build({
  absWorkingDir: fileURLToPath(new URL("../", import.meta.url)),
  entryPoints: ["frontend/server/marketplaceProduction.mjs"],
  outfile: "frontend/server/dist/marketplace.cjs",
  define: { __MARKETPLACE_SETTINGS__: JSON.stringify(settings) },
  platform: "node", target: "node22", format: "cjs", bundle: true,
});
