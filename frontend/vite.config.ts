import { fileURLToPath } from "node:url";
import { defineConfig, loadEnv, type Plugin } from "vite";
import { nodePolyfills } from "vite-plugin-node-polyfills";
import { preprodRelay } from "./server/preprod";
import { publicSettings } from "./server/config";

const root = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, root, ["DEMETER_", "PREPROD_"]);
  const relay = preprodRelay((env.DEMETER_API_KEY ?? "").trim());
  const loopback = { host: "127.0.0.1", port: 4173, strictPort: true, cors: false };
  const preprod: Plugin = {
    name: "preprod-local",
    configureServer(server) { server.middlewares.use(relay); },
    configurePreviewServer(server) { server.middlewares.use(relay); },
  };
  return {
    root,
    envPrefix: "HOLD_SOLD_PUBLIC_",
    server: loopback,
    preview: loopback,
    esbuild: { jsx: "automatic" },
    plugins: [
      nodePolyfills({ globals: { Buffer: true, global: true, process: true } }),
      ...(mode === "fixture" ? [] : [preprod]),
    ],
    define: {
      __FIXTURE_MODE__: JSON.stringify(mode === "fixture"),
      __PREPROD_SETTINGS__: JSON.stringify(publicSettings(env)),
    },
  };
});
