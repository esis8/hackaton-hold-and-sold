import { type IncomingMessage, type ServerResponse } from "node:http";
import { Buffer } from "node:buffer";
import { createPreprodProxyProvider, HoldAndSold, type ReservationSettingsRef } from "hold-and-sold-off-chain";

const prefix = "/api/cardano/preprod";
const demeter = "https://cardano-preprod.blockfrost-m1.dmtr.host/api/v0";

const readPaths = [
  /^\/(genesis|blocks\/latest|epochs\/(?:latest|\d+)\/parameters)$/,
  /^\/blocks\/(?:[a-f0-9]{64}|\d+)$/,
  /^\/txs\/[a-f0-9]{64}(?:\/utxos)?$/,
  /^\/addresses\/addr_test1[a-z0-9]{20,150}\/utxos(?:\/[a-f0-9]{56,120})?$/,
];
const evaluatePath = /^\/utils\/txs\/evaluate(?:\/utxos)?$/;
const pageParameters = new Map([
  ["page", /^[1-9]\d{0,5}$/],
  ["count", /^(?:[1-9]\d?|100)$/],
  ["order", /^(?:asc|desc)$/],
]);

function send(res: ServerResponse, status: number, message: string) {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(JSON.stringify({ status_code: status, message }));
}

async function evaluationBody(req: IncomingMessage) {
  const parts: Buffer[] = [];
  let total = 0;
  for await (const part of req.iterator({ destroyOnReturn: false })) {
    const bytes = Buffer.from(part);
    total += bytes.length;
    if (total > 96 * 1024) throw new Error("body too large");
    parts.push(bytes);
  }
  return Buffer.concat(parts);
}

function historyPath(settings?: ReservationSettingsRef) {
  if (!settings?.policyId || !settings.address || !settings.tokenName) return;
  try {
    const protocol = new HoldAndSold({
      provider: createPreprodProxyProvider(), settings, network: "preprod", clock: "preprod",
    });
    return "/addresses/" + protocol.address + "/transactions";
  } catch {
    // Keep the rest of the relay available when the deployment is incomplete.
    return undefined;
  }
}

export function preprodRelay(apiKey: string, upstream: typeof fetch = fetch, settings?: ReservationSettingsRef) {
  const history = historyPath(settings);
  return async (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    const target = req.url ?? "";
    if (target !== prefix && !target.startsWith(prefix + "/")) return next();
    const host = req.headers.host;
    const port = req.socket.localPort;
    if (!port || (host !== "127.0.0.1:" + port && host !== "localhost:" + port) ||
      (req.headers.origin && req.headers.origin !== "http://" + host) ||
      req.headers["sec-fetch-site"] === "cross-site") {
      return send(res, 403, "Origin not allowed");
    }
    const [path, query = "", ...extra] = target.slice(prefix.length).split("?");
    const evaluate = req.method === "POST" && evaluatePath.test(path);
    if (!evaluate && (req.method !== "GET" || (path !== history && !readPaths.some((pattern) => pattern.test(path))))) {
      return send(res, 404, "Provider endpoint not available");
    }
    const search = new URLSearchParams(query);
    if (extra.length || (query && (!path.startsWith("/addresses/") ||
      [...search].some(([name, value]) => !pageParameters.get(name)?.test(value) || search.getAll(name).length !== 1)))) {
      return send(res, 400, "Invalid provider parameters");
    }
    if (!apiKey) return send(res, 503, "DEMETER_API_KEY is missing from the local server environment");
    const headers: Record<string, string> = { project_id: apiKey, accept: "application/json" };
    let body: Buffer | undefined;
    if (evaluate) {
      const type = String(req.headers["content-type"] ?? "").split(";")[0];
      if (!["application/cbor", "application/json", "application/octet-stream"].includes(type)) {
        return send(res, 415, "Invalid evaluation format");
      }
      headers["content-type"] = type;
      try {
        body = await evaluationBody(req);
      } catch {
        return send(res, 413, "Evaluation request exceeds the size limit");
      }
    }
    try {
      const response = await upstream(demeter + path + (query ? "?" + search : ""), {
        method: req.method,
        headers,
        body: body ? Uint8Array.from(body) : undefined,
        redirect: "error",
        signal: AbortSignal.timeout(20_000),
      });
      if ([401, 403, 429].includes(response.status) || response.status >= 500) {
        return send(res, 503, "The Preprod provider is unavailable");
      }
      if (response.status === 404) return send(res, 404, "The provider has not found this resource yet");
      const data: unknown = await response.json();
      const json = JSON.stringify(data);
      if (json.includes(apiKey)) return send(res, 502, "Invalid provider response");
      res.writeHead(response.status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(json);
    } catch {
      send(res, 503, "Could not reach the Preprod provider");
    }
  };
}
