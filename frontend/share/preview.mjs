import { listingStatus, readPublicListing } from "../server/marketplace.mjs";
import { readPhoto } from "../server/marketplaceImages.mjs";
import { drawCard } from "./card.mjs";

const headers = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex, noarchive",
  "X-Content-Type-Options": "nosniff",
};

function escape(value) {
  return value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function metadata(template, url, title) {
  const label = escape(title);
  const link = escape(url);
  const tags = [
    '<title>' + label + ' · Hold &amp; Sold</title>',
    '<meta property="og:type" content="website">',
    '<meta property="og:site_name" content="Hold &amp; Sold">',
    '<meta property="og:title" content="' + label + '">',
    '<meta property="og:description" content="View the signed offer and check availability on Cardano Preprod.">',
    '<meta property="og:url" content="' + link + '">',
    '<meta property="og:image" content="' + link + '/card.jpg">',
    '<meta property="og:image:width" content="960">',
    '<meta property="og:image:height" content="960">',
    '<meta property="og:image:type" content="image/jpeg">',
    '<meta property="og:image:alt" content="' + label + '">',
  ];
  return template.replace(/<meta property="og:[^>]*>/g, "")
    .replace(/<title>[^<]*<\/title>/, () => tags.join("\n"));
}

export async function offerPreview(request, id, card, config) {
  const reply = (body, status, type) => new Response(request.method === "HEAD" ? null : body, {
    status, headers: { ...headers, "Content-Type": type },
  });
  const missing = () => reply("Listing unavailable.", 404, "text/plain; charset=utf-8");
  if (!["GET", "HEAD"].includes(request.method)) return reply(null, 405, "text/plain");
  if (!id || !/^[a-f0-9]{32}$/.test(id)) return missing();
  try {
    if (!config.store || !config.images) throw new Error("Storage unavailable.");
    const item = await readPublicListing(id, config);
    if (!item) return missing();
    if (!card) {
      const url = new URL(request.url).origin + "/o/" + id;
      return reply(metadata(await config.template(), url, item.offer.terms.title), 200, "text/html; charset=utf-8");
    }
    if (request.method === "HEAD") return reply(null, 200, "image/jpeg");
    const state = await config.status([item.offer]).catch(() => undefined);
    const status = listingStatus(item.command, item.offer, state?.results[0]);
    const photo = await readPhoto(item.command, config.images)
      .then(async response => Buffer.from(await response.arrayBuffer()))
      .catch(() => Buffer.from(item.offer.image.bytes));
    const image = await drawCard(config.sharp, photo, item.offer.terms, status);
    return reply(image, 200, "image/jpeg");
  } catch {
    return reply("Preview unavailable. Try again later.", 503, "text/plain; charset=utf-8");
  }
}
