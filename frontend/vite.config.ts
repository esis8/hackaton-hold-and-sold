import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig, loadEnv, type Plugin } from "vite";
import { nodePolyfills } from "vite-plugin-node-polyfills";
import { marketplaceRelay } from "./server/marketplaceAdapter.mjs";
import { preprodRelay } from "./server/preprod";
import { publicSettings } from "./server/config";

const root = fileURLToPath(new URL(".", import.meta.url));
// The local off-chain package can change without a new version in the lockfile.
const client = new URL("./node_modules/hold-and-sold-off-chain/dist/browser.js", import.meta.url);
const clientHash = createHash("sha256").update(readFileSync(client)).digest("hex").slice(0, 12);

export default defineConfig(({ mode }) => {
  const fixture = mode === "fixture" || mode === "test-fixture";
  const env = loadEnv(mode, root, ["DEMETER_", "PREPROD_"]);
  const settings = publicSettings(env);
  const relay = preprodRelay((env.DEMETER_API_KEY ?? "").trim(), fetch, settings);
  const catalog = marketplaceRelay(root, settings, (env.DEMETER_API_KEY ?? "").trim(), mode);
  const loopback = {
    host: "127.0.0.1", port: 4173, strictPort: true, cors: false,
    fs: { deny: [".env", ".env.*", "*.{crt,pem}", "**/.git/**", "**/.marketplace/**", "**/server/dist/**"] },
  };
  const preprod: Plugin = {
    name: "preprod-local",
    configureServer(server) { server.middlewares.use(relay); server.middlewares.use(catalog); },
    configurePreviewServer(server) { server.middlewares.use(relay); server.middlewares.use(catalog); },
  };
  return {
    root,
    cacheDir: "node_modules/.vite-" + mode + "-" + clientHash,
    envPrefix: "HOLD_SOLD_PUBLIC_",
    server: loopback,
    preview: loopback,
    esbuild: { jsx: "automatic" },
    plugins: [
      nodePolyfills({ globals: { Buffer: true, global: true, process: true } }),
      ...(fixture ? [] : [preprod]),
    ],
    define: {
      __FIXTURE_MODE__: JSON.stringify(fixture),
      __PREPROD_SETTINGS__: JSON.stringify(settings),
    },
  };
});
