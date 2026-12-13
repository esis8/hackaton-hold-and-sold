const encoder = new TextEncoder();
const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");

export async function fingerprint(value) {
  const bytes = typeof value === "string" ? encoder.encode(value) : new Uint8Array(value);
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
}

export async function photoReference(photo) {
  return await fingerprint(photo.bytes) + (photo.mime === "image/webp" ? ".webp" : ".jpg");
}

// The link stays in the URL fragment. Neither the link nor the read capability belongs in a query string.
export function readCapability(fragment) {
  return fingerprint("hold-and-sold/read/v1/" + fragment);
}

export async function consentPayload(command, origin, policyId) {
  const { action, sellerAddress, revision, issuedAtMs, data } = command;
  const fields = action === "expired" || action === "sync-links" ? [] :
    action === "save-link" ? [data.offerId, data.accessHash] : action === "publish" || action === "unlisted" || action === "sold" || action === "renew"
    ? [data.offerId, data.accessHash, data.photoRef]
    : [data.displayName, data.username, data.area ?? null, data.bio ?? null, data.showListings, data.photoRef ?? null];
  // Preserve existing v2 consents while binding a relist to its predecessor.
  if ((action === "publish" || action === "unlisted" || action === "renew") && data.previousOfferId !== undefined) {
    fields.push(data.previousOfferId);
  }
  if ((action === "publish" || action === "renew") && data.validFromMs !== undefined) {
    fields.push(["public-start-ms", data.validFromMs]);
  }
  const purpose = {
    "save-link": "Save my Unlisted offer link and signed thumbnail for access on my devices",
    "sync-links": "Read my saved Unlisted offer links and signed thumbnails",
    expired: "Read my expired public listings", renew: "Renew this public listing and reuse its photo",
    sold: "Show completed sale and signed offer with photo in Marketplace",
    publish: "Publish signed offer and photo", unlisted: "Upload unlisted photo for link holders",
    create: "Create public profile", edit: "Edit public profile",
  }[action];
  return hex(encoder.encode(JSON.stringify([
    "hold-and-sold/marketplace/v2", purpose, origin, "preprod", policyId,
    sellerAddress, revision, issuedAtMs, await fingerprint(JSON.stringify(fields)),
  ])));
}
