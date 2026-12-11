import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { createRequire } from "node:module";
import { build } from "esbuild";

const require = createRequire(import.meta.url);
const standardLibrary = require("node-stdlib-browser");
const polyfill = require("node-stdlib-browser/helpers/esbuild/plugin") as (modules: typeof standardLibrary) => import("esbuild").Plugin;

// The artifact must contain only the current package, including on rebuilds.
rmSync(new URL("../dist", import.meta.url), { recursive: true, force: true });
execFileSync(process.execPath, [require.resolve("typescript/bin/tsc")], { stdio: "inherit" });

await build({
  entryPoints: ["dist/index.js"],
  outfile: "dist/browser.js",
  bundle: true,
  platform: "browser",
  format: "esm",
  target: "es2022",
  inject: [require.resolve("node-stdlib-browser/helpers/esbuild/shim")],
  define: { global: "global", process: "process", Buffer: "Buffer" },
  plugins: [polyfill(standardLibrary)],
});
