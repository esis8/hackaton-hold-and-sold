import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// The project root is two levels above this script.
const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const envPath = resolve(projectRoot, ".env");

const clear = process.argv.includes("--clear");

// Standard local Yaci DevKit endpoints.
// INDEXER_URL / INDEXER_PORT are the contract's connection keys; YACI_ADMIN_URL
// is an extra key Yaci adds for its faucet/topup admin API.
const SET = {
  INDEXER_URL: "http://localhost:8080/api/v1/",
  INDEXER_PORT: "8080",
  YACI_ADMIN_URL: "http://localhost:10000",
};

// On clear: blank the contract keys; drop the Yaci-specific admin key entirely.
const updates = clear
  ? { INDEXER_URL: "", INDEXER_PORT: "" }
  : SET;
const removeKeys = clear ? new Set(["YACI_ADMIN_URL"]) : new Set();

const original = existsSync(envPath) ? readFileSync(envPath, "utf-8") : "";
const lines = original.length > 0 ? original.split("\n") : [];

const pending = new Set(Object.keys(updates));
const out = [];
for (const line of lines) {
  const match = /^([A-Za-z_][A-Za-z0-9_]*)=/.exec(line);
  const key = match?.[1];
  if (key && removeKeys.has(key)) continue; // drop this line
  if (key && pending.has(key)) {
    out.push(`${key}=${updates[key]}`);
    pending.delete(key);
  } else {
    out.push(line);
  }
}
// Append any keys that weren't already present.
for (const key of pending) out.push(`${key}=${updates[key]}`);

// Normalize to a single trailing newline (LF).
let text = out.join("\n").replace(/\n+$/, "");
if (text.length > 0) text += "\n";
writeFileSync(envPath, text);

if (clear) {
  console.log(`Cleared Yaci connection details from ${envPath}`);
} else {
  console.log(`Wrote Yaci connection details to ${envPath}:`);
  for (const [k, v] of Object.entries(SET)) console.log(`  ${k}=${v}`);
}
