// Vercel hosts the compiled app. Its browser uses the same read paths as the local Vite server.
const upstream = "https://cardano-preprod.blockfrost-m1.dmtr.host/api/v0/";
const historyAddress = "addr_test1wzty6ajwa5xk5jdpr84y2x6ljpqjsp5gv76g96jac75pa0qyq4nex";
const prefix = "/api/cardano/preprod/";
const reads = [
  /^(genesis|blocks\/latest|epochs\/(?:latest|\d+)\/parameters)$/,
  /^blocks\/(?:[a-f0-9]{64}|\d+)$/,
  /^txs\/[a-f0-9]{64}(?:\/utxos)?$/,
  /^addresses\/addr_test1[a-z0-9]{20,150}\/utxos(?:\/[a-f0-9]{56,120})?$/,
];
const pages = new Map([
  ["count", /^(?:[1-9]\d?|100)$/],
  ["page", /^[1-9]\d{0,5}$/],
  ["order", /^(?:asc|desc)$/],
]);

function reply(status, message) {
  return Response.json({ status_code: status, message }, {
    status, headers: { "Cache-Control": "no-store" },
  });
}

export default {
  async fetch(request) {
    if (request.method !== "GET") return reply(405, "Only reads are available.");
    const url = new URL(request.url);
    const origin = request.headers.get("origin");
    if (request.headers.get("sec-fetch-site") !== "same-origin" || (origin && origin !== url.origin)) {
      return reply(403, "Open Hold & Sold to check Preprod.");
    }

    // Rewrites can expose the original path or pass the named capture as a query parameter.
    const params = url.searchParams;
    const original = url.pathname.startsWith(prefix) ? url.pathname.slice(prefix.length) : "";
    const captures = params.getAll("resource");
    if (captures.length > 1 || (original && captures.length && original !== captures[0])) {
      return reply(400, "Ambiguous resource.");
    }
    const path = original || captures[0] || "";
    params.delete("resource");
    if (path !== "addresses/" + historyAddress + "/transactions" && !reads.some(pattern => pattern.test(path))) {
      return reply(404, "Resource not available.");
    }
    for (const [key, value] of params) {
      if (!path.startsWith("addresses/") || !pages.get(key)?.test(value) || params.getAll(key).length !== 1) {
        return reply(400, "Invalid page parameters.");
      }
    }

    const apiKey = process.env.DEMETER_API_KEY?.trim();
    if (!apiKey) return reply(503, "The Preprod provider is not configured.");
    try {
      const response = await fetch(upstream + path + (params.size ? "?" + params : ""), {
        headers: { project_id: apiKey, accept: "application/json" },
        redirect: "error", signal: AbortSignal.timeout(20_000),
      });
      if (response.status === 404) return reply(404, "Not found on Preprod.");
      if (!response.ok) return reply(503, "The Preprod provider is unavailable.");
      const body = JSON.stringify(await response.json());
      if (body.includes(apiKey)) return reply(502, "Invalid provider response.");
      return new Response(body, {
        headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
      });
    } catch {
      return reply(503, "Could not reach Preprod.");
    }
  },
};

