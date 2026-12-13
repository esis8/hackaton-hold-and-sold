import { createRequire } from "node:module";
import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build, type Plugin } from "esbuild";
import { loadEnv } from "vite";
import { publicSettings } from "../server/config.ts";

const require = createRequire(import.meta.url);
const builtins: Record<string, string> = require("node-stdlib-browser");
const polyfill = require("node-stdlib-browser/helpers/esbuild/plugin") as (modules: typeof builtins) => Plugin;
const root = fileURLToPath(new URL("../", import.meta.url));
const dist = new URL("../dist/", import.meta.url);

await mkdir(dist, { recursive: true });
await cp(new URL("../public/", import.meta.url), dist, { recursive: true });
const result = await build({
  absWorkingDir: root,
  entryPoints: ["src/main.tsx"],
  outdir: "dist/assets",
  loader: { ".woff2": "file" },
  entryNames: "[name]-[hash]",
  target: "es2022",
  jsx: "automatic",
  bundle: true,
  minify: true,
  platform: "browser",
  format: "esm",
  metafile: true,
  inject: [require.resolve("node-stdlib-browser/helpers/esbuild/shim")],
  plugins: [polyfill(builtins)],
  define: {
    global: "global",
    process: "process",
    Buffer: "Buffer",
    "process.env.NODE_ENV": '"production"',
    __FIXTURE_MODE__: "false",
    __PREPROD_SETTINGS__: JSON.stringify(publicSettings(loadEnv("preprod", root, ["PREPROD_"]))),
  },
});

const outputs = Object.keys(result.metafile.outputs);
const script = outputs.find((name) => name.endsWith(".js"));
const css = outputs.find((name) => name.endsWith(".css"));
if (!script || !css) throw new Error("Missing frontend assets.");

const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
await writeFile(new URL("index.html", dist), html
  .replace("</head>", '<link rel="stylesheet" href="/' + css.slice(5) + '">\n  </head>')
  .replace('/src/main.tsx', "/" + script.slice(5)));
