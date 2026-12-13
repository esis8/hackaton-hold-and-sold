import * as protocol from "../../off-chain/dist/marketplace.js";
import { shareResponse } from "../share/production.mjs";
import { marketplace } from "./marketplace.mjs";
import { productionCatalog } from "./marketplaceRedis.mjs";
import { privateBlobImages } from "./marketplaceImages.mjs";

const settings = __MARKETPLACE_SETTINGS__;
// Keep only immutable v1 previews in this warm instance. Visibility is rechecked before every read.
const previews = new Map();

export function handle(request, dependencies) {
  const env = process.env;
  const store = productionCatalog(env, settings.policyId + ":" + settings.tokenName);
  const images = privateBlobImages(env, dependencies);
  if (images) {
    images.preview = async key => {
      const cached = previews.get(key);
      if (cached && cached.until > Date.now()) return cached.fragment;
      const fragment = (await images.get(key, 6144)).toString("utf8");
      if (previews.size >= 128) previews.delete(previews.keys().next().value);
      previews.set(key, { fragment, until: Date.now() + 300_000 });
      return fragment;
    };
  }
  const config = {
    protocol, store, images, settings,
    status: (offers, previous) => protocol.readMarketStatus(offers, settings, env.DEMETER_API_KEY?.trim(), fetch, previous),
  };
  return shareResponse(request, config, dependencies.sharp) ?? marketplace(request, config);
}
