import { consentPayload, fingerprint, readCapability } from "./marketplaceMessage.mjs";
import {
  digestPattern, photoRefPattern, readFragment, readPhoto, storageError, validateUpload, writePhotos,
} from "./marketplaceImages.mjs";

const maxRequest = 288 * 1024;
const maxSnapshot = 2 * 1024 * 1024;
const hour = 3_600_000;
const username = /^[a-z0-9][a-z0-9._-]{1,28}[a-z0-9]$/;
const controls = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u;
const unavailable = "Marketplace is unavailable. You can still share a signed offer link.";

class Invalid extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function requireValue(ok, message = "Invalid marketplace request.", status = 400) {
  if (!ok) throw new Invalid(status, message);
}

function shape(value, names) {
  requireValue(value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).every(name => names.includes(name)));
}

function text(value, limit, multiline = false) {
  return typeof value === "string" && value.length > 0 && value.length <= limit &&
    value.trim().normalize("NFC") === value && !controls.test(value) && (multiline || !value.includes("\n")) &&
    Buffer.from(value).toString() === value;
}

function validateProfile(profile) {
  shape(profile, ["displayName", "username", "area", "bio", "photoRef", "showListings"]);
  requireValue(typeof profile.username === "string" && username.test(profile.username),
    "Use 3–30 letters, digits, dots, underscores or hyphens. Start and end with a letter or digit.");
  requireValue(text(profile.displayName, 60) && (profile.area === undefined || text(profile.area, 80)) &&
    (profile.bio === undefined || text(profile.bio, 160, true)) && typeof profile.showListings === "boolean",
    "Check your display name, area, biography and visibility.");
  requireValue(profile.photoRef === undefined || (typeof profile.photoRef === "string" && photoRefPattern.test(profile.photoRef)));
}

function validateAddress(protocol, address) {
  try {
    requireValue(typeof address === "string" && address.length <= 120);
    protocol.paymentAddress(address);
  } catch {
    throw new Invalid(400, "Use a Preprod wallet payment address.");
  }
}

async function verify(command, origin, { protocol, settings }) {
  shape(command, ["action", "sellerAddress", "revision", "issuedAtMs", "data", "proof"]);
  const { action, sellerAddress, revision, issuedAtMs, data, proof } = command;
  requireValue(["create", "edit", "publish", "unlisted", "sold"].includes(action) && Number.isSafeInteger(revision) &&
    revision >= 0 && Number.isSafeInteger(issuedAtMs) && issuedAtMs > 0 &&
    (action === "create" || action === "unlisted") === (revision === 0), "Invalid action or profile revision.");
  validateAddress(protocol, sellerAddress);
  if (action === "publish" || action === "unlisted" || action === "sold") {
    requireValue(action !== "sold" || data?.previousOfferId === undefined);
    shape(data, ["offerId", "accessHash", "photoRef", "previousOfferId"]);
    requireValue(data.previousOfferId === undefined || (typeof data.previousOfferId === "string" &&
      digestPattern.test(data.previousOfferId) && data.previousOfferId !== data.offerId));
    requireValue([data.offerId, data.accessHash].every(hash => typeof hash === "string" && digestPattern.test(hash)) &&
      typeof data.photoRef === "string" && photoRefPattern.test(data.photoRef));
  } else validateProfile(data);
  shape(proof, ["signature", "key"]);
  requireValue(typeof proof.signature === "string" && proof.signature.length <= 4096 &&
    typeof proof.key === "string" && proof.key.length <= 1024);
  const payload = await consentPayload(command, origin, settings.policyId);
  try { await protocol.verifyPaymentSignature(sellerAddress, payload, proof); }
  catch { throw new Invalid(403, "The wallet signature does not authorize this action."); }
}

async function verifyListing(command, fragment, { protocol, settings }) {
  const { data, sellerAddress, issuedAtMs } = command;
  requireValue(typeof fragment === "string" && fragment.length <= 6144 &&
    await fingerprint(await readCapability(fragment)) === data.accessHash, "The link does not match the signed consent.", 403);
  let offer;
  try { offer = await protocol.verifySignedOffer(fragment, { network: "preprod", settingsPolicyId: settings.policyId }); }
  catch { throw new Invalid(400, "Check the signed offer, image and Preprod Settings."); }
  const terms = offer.terms;
  requireValue(terms.sellerAddress === sellerAddress && offer.offerId === data.offerId, "Only the seller can publish this offer.", 403);
  requireValue(text(terms.title, 120) && [300_000, 900_000].includes(terms.reserveDurationMs) &&
    terms.expiresAtMs <= issuedAtMs + hour && (command.action === "sold" || terms.expiresAtMs > issuedAtMs),
    "Use an unexpired one-hour offer with a 5 or 15 minute reservation.");
  return offer;
}

// Preserve the original relist consent when a link-only listing becomes a public sale.
function predecessor(row) {
  return (row.source?.command ?? row.command).data.previousOfferId;
}

async function parseSnapshot(raw, config) {
  if (raw === null) return { profiles: [], listings: [] };
  if (typeof raw !== "string" || Buffer.byteLength(raw) > maxSnapshot) throw new Error("Invalid snapshot.");
  const db = JSON.parse(raw);
  if (!Array.isArray(db.profiles) || !Array.isArray(db.listings)) throw new Error("Invalid snapshot.");
  const owners = new Set();
  const handles = new Set();
  const ids = new Set();
  const relisted = new Set();
  for (const { command, origin, createdAtMs, revision } of db.profiles) {
    const { sellerAddress, data } = command;
    await verify(command, origin, config);
    if (!["create", "edit"].includes(command.action) || owners.has(sellerAddress) || handles.has(data.username) ||
      !Number.isSafeInteger(createdAtMs) || !Number.isSafeInteger(revision) || revision <= command.revision) {
      throw new Error("Invalid stored profile.");
    }
    owners.add(sellerAddress);
    handles.add(data.username);
  }
  for (const row of db.listings) {
    const { command, origin, publishedAtMs, source } = row;
    await verify(command, origin, config);
    if ((command.action !== "unlisted" && (!["publish", "sold"].includes(command.action) || !owners.has(command.sellerAddress))) ||
      ids.has(command.data.offerId) || !Number.isSafeInteger(publishedAtMs)) throw new Error("Invalid stored listing.");
    ids.add(command.data.offerId);
    if (source) {
      await verify(source.command, source.origin, config);
      if (command.action !== "sold" || source.command.action !== "unlisted" ||
          source.command.sellerAddress !== command.sellerAddress ||
          source.command.data.offerId !== command.data.offerId ||
          source.command.data.accessHash !== command.data.accessHash) throw new Error("Invalid sale source.");
    }
    if (predecessor(row)) {
      const key = command.sellerAddress + "/" + predecessor(row);
      if (relisted.has(key)) throw new Error("Duplicate relist.");
      relisted.add(key);
    }
  }
  return db;
}

function publicProfile({ command, createdAtMs }) {
  return { ...command.data, sellerAddress: command.sellerAddress, createdAtMs };
}

function visible(db, command) {
  return (command.action === "publish" || command.action === "sold") && db.profiles.some(row =>
    row.command.sellerAddress === command.sellerAddress && row.command.data.showListings);
}

export async function readPublicListing(id, config) {
  if (!/^[a-f0-9]{32}$/.test(id)) return;
  const db = await parseSnapshot(await config.store.read(), config);
  const matches = db.listings.filter(({ command }) =>
    command.data.offerId.startsWith(id) && visible(db, command));
  if (matches.length !== 1) return;
  const { command } = matches[0];
  const fragment = await readFragment(command, config.images);
  return { command, offer: await verifyListing(command, fragment, config) };
}

export function listingStatus(command, offer, result) {
  const status = result?.status ?? "unknown";
  if (command.action === "sold" && status !== "sold") return "unknown";
  return status === "available" && offer.terms.expiresAtMs <= Date.now() ? "expired" : status;
}

async function overview(db, config) {
  const profiles = db.profiles.map(publicProfile);
  const rows = db.listings.filter(row => visible(db, row.command));
  if (!rows.length) return { profiles, listings: [] };
  // Resolve only visible v1 envelopes. Full photographs are fetched separately on demand.
  const verified = [];
  for (let i = 0; i < rows.length; i += 6) {
    verified.push(...await Promise.all(rows.slice(i, i + 6).map(async row => {
      const fragment = await readFragment(row.command, config.images);
      const offer = await verifyListing(row.command, fragment, config);
      return { ...row, offer, fragment };
    })));
  }
  let results;
  try { ({ results } = await config.status(verified.map(row => row.offer))); }
  catch { results = []; }
  const listings = verified.map(({ command, publishedAtMs, offer, fragment }, i) => {
    return {
      sellerAddress: command.sellerAddress, fragment, publishedAtMs,
      status: listingStatus(command, offer, results[i]),
    };
  });
  return { profiles, listings };
}

async function authorizeRead(db, input, images) {
  shape(input, ["capability", "sellerAddress", "photoRef"]);
  let command;
  if (typeof input.capability === "string" && digestPattern.test(input.capability)) {
    const hash = await fingerprint(input.capability);
    command = db.listings.find(row => row.command.data.accessHash === hash)?.command;
    if (command && command.action !== "unlisted" && !visible(db, command)) command = undefined;
  } else if (typeof input.photoRef === "string" && photoRefPattern.test(input.photoRef)) {
    command = db.profiles.find(row => row.command.sellerAddress === input.sellerAddress &&
      row.command.data.photoRef === input.photoRef)?.command;
  }
  requireValue(command, "Photo not available.", 404);
  requireValue(images, storageError, 503);
  return readPhoto(command, images);
}

async function saveUpload(command, file, fragment, config, reuse = false) {
  requireValue(config.images, storageError, 503);
  const avatar = fragment === undefined;
  const bytes = await validateUpload(command, file, config, avatar);
  requireValue(bytes, "Check the optimized photo, format, dimensions and signed hash.");
  try { await writePhotos(command, bytes, fragment, config.images, reuse); }
  catch { throw new Invalid(503, storageError); }
}

async function apply(db, input, origin, config) {
  requireValue(input && typeof input === "object");
  const { file, fragment, previousFragment, ...command } = input;
  await verify(command, origin, config);
  const { action, data, sellerAddress, revision, issuedAtMs } = command;
  requireValue(previousFragment === undefined || data.previousOfferId);
  const now = Date.now();
  requireValue(issuedAtMs <= now + 10_000 && now - issuedAtMs < 300_000, "This request expired. Review it again.", 409);
  const owner = db.profiles.find(row => row.command.sellerAddress === sellerAddress);
  if (action !== "unlisted") {
    requireValue(revision === (owner?.revision ?? 0), "The profile changed. Refresh it before signing again.", 409);
  }

  if (action === "create" || action === "edit") {
    requireValue(fragment === undefined);
    requireValue(!db.profiles.some(row => row !== owner && row.command.data.username === data.username),
      "That username is already taken.", 409);
    if (file !== undefined && (!data.photoRef || data.photoRef !== owner?.command.data.photoRef)) {
      await saveUpload(command, file, undefined, config);
    } else requireValue(!data.photoRef || data.photoRef === owner?.command.data.photoRef, "Choose the profile photo again.");
    const profile = { command, origin, createdAtMs: owner?.createdAtMs ?? now, revision: revision + 1 };
    if (owner) db.profiles[db.profiles.indexOf(owner)] = profile;
    else db.profiles.push(profile);
    return publicProfile(profile);
  }

  const offer = await verifyListing(command, fragment, config);
  const publishing = action !== "unlisted";
  if (publishing) requireValue(owner?.command.data.showListings, "Enable marketplace listings in your public profile.", 409);
  const existing = db.listings.find(row => row.command.data.offerId === offer.offerId);
  if (existing) {
    requireValue(action === "sold" && existing.command.action === "unlisted", "This offer was already saved.", 409);
    requireValue(existing.command.sellerAddress === sellerAddress && existing.command.data.accessHash === data.accessHash,
      "Only the original seller can show this sale.", 403);
  }
  if (action !== "sold") requireValue(offer.terms.expiresAtMs > now, "This offer has expired.", 409);
  let previous;
  let reuse = existing?.command.data.photoRef === data.photoRef;
  if (data.previousOfferId) {
    requireValue(!db.listings.some(row => row.command.sellerAddress === sellerAddress &&
      predecessor(row) === data.previousOfferId), "This item was already relisted.", 409);
    const source = db.listings.find(row => row.command.sellerAddress === sellerAddress &&
      row.command.data.offerId === data.previousOfferId)?.command;
    // The source link is transient, even when the new listing is public.
    let original;
    if (previousFragment !== undefined) {
      try {
        original = await config.protocol.verifySignedOffer(previousFragment, {
          network: "preprod", settingsPolicyId: config.settings.policyId,
        });
      } catch { throw new Invalid(400, "Check the original signed offer."); }
      requireValue(original.offerId === data.previousOfferId && original.terms.sellerAddress === sellerAddress,
        "The original offer does not match the signed consent.", 403);
      requireValue(original.terms.expiresAtMs <= now, "The original offer is still active.", 409);
    }
    previous = { offerId: data.previousOfferId, sellerAddress, original };
    reuse = source?.data.photoRef === data.photoRef;
  }
  const state = await config.status([offer], previous).catch(() => undefined);
  const status = state?.results[0]?.status;
  requireValue(status && status !== "unknown", "Could not verify Preprod. Keep your offer link and try again.", 503);
  requireValue(!previous || state.canRelist === true, "Refresh the receipt. The original offer cannot be relisted.", 409);
  if (action === "sold") requireValue(status === "sold", "A confirmed payment is required to show this sale.", 409);
  else requireValue(status === "available" && offer.terms.expiresAtMs <= state.now + hour &&
    offer.terms.expiresAtMs > Date.now(), "This offer is no longer available or has an invalid expiry.", 409);
  requireValue(config.images, storageError, 503);
  if (publishing) {
    try { await config.images.validate(offer.image.bytes, offer.image.mime, false); }
    catch { throw new Invalid(400, "The signed thumbnail could not be decoded."); }
  }
  await saveUpload(command, file, fragment, config, reuse);
  if (publishing) owner.revision++;
  const source = existing?.command.data.previousOfferId
    ? { command: existing.command, origin: existing.origin } : undefined;
  if (existing) db.listings.splice(db.listings.indexOf(existing), 1);
  db.listings.unshift({ command, origin, publishedAtMs: now, source });
  return { published: publishing };
}

async function readCommand(request) {
  requireValue(request.headers.get("content-type")?.split(";")[0].trim() === "application/json", "Expected JSON.", 415);
  const reader = request.body?.getReader();
  requireValue(reader);
  let size = 0;
  const chunks = [];
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > maxRequest) {
      void reader.cancel().catch(() => {});
      throw new Invalid(413, "Marketplace request too large.");
    }
    chunks.push(value);
  }
  try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))); }
  catch { throw new Invalid(400, "Invalid JSON."); }
}

function reply(value, status = 200) {
  return Response.json(value, { status, headers: { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" } });
}

export async function marketplace(request, config) {
  try {
    const { origin, searchParams } = new URL(request.url);
    const writing = request.method === "POST";
    requireValue(writing || request.method === "GET", "Unsupported marketplace method.", 405);
    const site = request.headers.get("sec-fetch-site");
    requireValue((!site || site === "same-origin") && (request.headers.get("origin") ?? (writing ? "" : origin)) === origin,
      "Open Marketplace on this site.", 403);
    requireValue(config.store, "Marketplace storage is not configured. You can still share a signed offer link.", 503);
    requireValue(/^[a-f0-9]{56}$/.test(config.settings.policyId), "Configure Preprod Settings to use Marketplace.", 503);
    const image = writing && searchParams.get("image") === "1";
    requireValue(searchParams.size <= (writing && !image ? 0 : 1));
    const command = writing ? await readCommand(request) : undefined;
    const raw = await config.store.read();
    const db = await parseSnapshot(raw, config).catch(() => { throw new Error("Invalid storage data."); });
    if (image) return await authorizeRead(db, command, config.images);
    if (writing) {
      const result = await apply(db, command, origin, config);
      const next = JSON.stringify(db);
      requireValue(Buffer.byteLength(next) <= maxSnapshot, "Marketplace storage is full. Keep your offer link.", 507);
      requireValue(await config.store.commit(raw, next), "Marketplace changed. Refresh before trying again.", 409);
      return reply(result, 201);
    }
    if (searchParams.get("clock") === "1") return reply({ revision: 0, issuedAtMs: Date.now() });
    if (searchParams.has("username")) {
      const name = searchParams.get("username");
      return reply({ available: username.test(name) && !db.profiles.some(row => row.command.data.username === name) });
    }
    if (searchParams.has("seller")) {
      const address = searchParams.get("seller");
      validateAddress(config.protocol, address);
      const profile = db.profiles.find(row => row.command.sellerAddress === address);
      return reply({ revision: profile?.revision ?? 0, issuedAtMs: Date.now() });
    }
    requireValue(!searchParams.size);
    return reply(await overview(db, config));
  } catch (error) {
    return error instanceof Invalid ? reply({ message: error.message }, error.status) : reply({ message: unavailable }, 503);
  }
}
