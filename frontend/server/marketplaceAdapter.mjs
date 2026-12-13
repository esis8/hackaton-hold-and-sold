import { Readable } from "node:stream";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { marketplace } from "./marketplace.mjs";
import { localImages, localStore } from "./marketplaceLocal.mjs";

export function marketplaceRelay(root, settings, apiKey, mode) {
  const runtime = pathToFileURL(resolve(root, "../off-chain/dist/marketplace.js")).href;
  const database = resolve(root, "../.marketplace/catalog.sqlite");
  const store = localStore(database, "v2:" + mode + ":" + settings.policyId + ":" + settings.tokenName);
  const images = localImages(resolve(root, "../.marketplace/images"), resolve(root, "../scripts/package.json"));
  return async (req, res, next) => {
    const path = req.url ?? "";
    if (path.split("?")[0] !== "/api/marketplace") return next();
    const host = req.headers.host;
    const port = req.socket.localPort;
    if (!port || !["127.0.0.1:" + port, "localhost:" + port].includes(host)) {
      res.writeHead(403).end();
      return;
    }
    try {
      const request = new Request("http://" + host + path, {
        method: req.method, headers: req.headers,
        ...(req.method === "POST" ? { body: Readable.toWeb(req), duplex: "half" } : {}),
      });
      const protocol = await import(runtime);
      const response = await marketplace(request, {
        protocol, store, images, settings, status: (offers, previous) => protocol.readMarketStatus(offers, settings, apiKey, fetch, previous),
      });
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch {
      res.writeHead(503, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify({ message: "Build the off-chain package and start Marketplace with Node.js 22.13 or later." }));
    }
  };
}
