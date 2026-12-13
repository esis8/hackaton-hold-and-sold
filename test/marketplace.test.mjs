import { strict as assert } from "node:assert";
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unlinkSync } from "node:fs";
import { test } from "node:test";
import * as protocol from "../off-chain/dist/marketplace.js";
import { encodeOfferFragment, offerPayloadHex } from "../off-chain/dist/offer.js";
import { offerPreview } from "../frontend/share/preview.mjs";
import { marketplace } from "../frontend/server/marketplace.mjs";
import { localStore } from "../frontend/server/marketplaceLocal.mjs";
import { redisStore } from "../frontend/server/marketplaceRedis.mjs";
import { dependencies } from "../scripts/marketplace-dependencies.mjs";
import { digestPattern, privateBlobImages, validatePhoto } from "../frontend/server/marketplaceImages.mjs";
import { productionCatalog } from "../frontend/server/marketplaceRedis.mjs";
import { consentPayload, fingerprint, readCapability, photoReference } from "../frontend/server/marketplaceMessage.mjs";

import {
  PUBLIC_VALIDITY_MS, DEFAULT_UNLISTED_MINUTES, MAX_UNLISTED_MINUTES, UNLISTED_MINUTES, listingExpiry, missingOfferExpiry,
} from "../frontend/server/marketplaceValidity.mjs";

const require = createRequire(new URL("../off-chain/package.json", import.meta.url));
const { MeshWallet } = require("@meshsdk/core");
const origin = "https://market.example";
const path = origin + "/api/marketplace";
const policyId = "ab".repeat(28);
const image = { mime: "image/webp", bytes: Buffer.from("UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAwA0JaQAA3AA/vuUAAA=", "base64") };
const profile = {
  username: "river.bikes", displayName: "River", area: "West End", bio: "Secondhand bikes",
  showListings: true,
};
const status = async offers => ({ now: Date.now(), results: offers.map(() => ({ status: "available" })) });

function fixture(t) {
  const file = join(tmpdir(), "hs-market-" + randomBytes(12).toString("hex") + ".sqlite");
  const open = () => localStore(file, policyId);
  t.after(() => { try { unlinkSync(file); } catch (error) { if (error.code !== "ENOENT") throw error; } });
  const objects = new Map();
  const images = {
    validate: (bytes, mime, avatar) => validatePhoto(dependencies.sharp, bytes, mime, avatar),
    async put(key, bytes) { assert.ok(digestPattern.test(key)); objects.set(key, bytes); },
    async get(key) { return objects.get(key); },
  };
  return { protocol, settings: { policyId }, status, store: open(), open, images, objects };
}

async function actor(scope = policyId) {
  const wallet = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words: MeshWallet.brew() } });
  const address = await wallet.getChangeAddress();
  const sign = payload => wallet.signData(payload, address);
  async function command(input, revision = 0, issuedAtMs = Date.now(), file = typeof input === "string" ? image : undefined, previousOfferId, completed = false) {
    const fragment = typeof input === "string" ? input : undefined;
    const action = completed ? "sold" : fragment ? (revision ? "publish" : "unlisted") : revision ? "edit" : "create";
    const signed = fragment && await protocol.verifySignedOffer(fragment, { network: "preprod", settingsPolicyId: scope }).catch(() => null);
    const data = fragment ? { accessHash: await fingerprint(await readCapability(fragment)), offerId: signed?.offerId ?? "ee".repeat(32) } : { ...input };
    if (action === "publish") data.validFromMs = signed ? signed.terms.expiresAtMs - PUBLIC_VALIDITY_MS : issuedAtMs;
    if (previousOfferId) data.previousOfferId = previousOfferId;
    if (file) data.photoRef = await photoReference(file);
    const value = { action, data, sellerAddress: address, revision, issuedAtMs };
    const proof = await sign(await consentPayload(value, origin, scope));
    return { ...value, proof, fragment, file: file && { mime: file.mime, data: file.bytes.toString("base64") } };
  }
  async function offer(changes = {}) {
    const payload = offerPayloadHex({
      title: "Blue bicycle", network: "preprod", settingsPolicyId: policyId, sellerAddress: address,
      feeLovelace: 5_000_000n, principalLovelace: 30_000_000n, platformKeyHash: "03".repeat(28),
      expiresAtMs: listingExpiry(Date.now() - 1000, true), reserveDurationMs: 900_000,
      nonce: randomBytes(16).toString("hex"), imageSha256: protocol.imageHash(image), ...changes,
    });
    return encodeOfferFragment(await sign(payload), image);
  }
  async function authorize(value) {
    return { ...value, proof: await sign(await consentPayload(value, origin, scope)) };
  }
  const expired = revision => authorize({ action: "expired", sellerAddress: address, revision, issuedAtMs: Date.now(), data: {} });
  async function renew(prior, revision, changes = {}) {
    const fragment = await offer({ settingsPolicyId: scope, ...changes });
    const publication = await command(fragment, revision, Date.now(), image, prior.data.offerId);
    return authorize({ ...publication, action: "renew", previousFragment: prior.fragment, file: undefined });
  }
  async function saveLink(fragment) {
    const { offerId } = await protocol.verifySignedOffer(fragment, { network: "preprod", settingsPolicyId: scope });
    const data = { offerId, accessHash: await fingerprint(await readCapability(fragment)) };
    const consent = await authorize({ action: "save-link", revision: 0, sellerAddress: address, issuedAtMs: Date.now(), data });
    return { ...consent, fragment };
  }
  const syncLinks = (issuedAtMs = Date.now()) => authorize({
    action: "sync-links", sellerAddress: address, revision: 0, issuedAtMs, data: {},
  });
  return { address, command, offer, authorize, expired, renew, saveLink, syncLinks };
}

const write = (config, command, headers = {}) => marketplace(new Request(path, {
  method: "POST", headers: { origin, "Content-Type": "application/json", ...headers }, body: JSON.stringify(command),
}), config);
const get = (config, query = "") => marketplace(new Request(path + query), config);
async function read(config, query) {
  const response = await get(config, query);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  return response.json();
}

test("two readers share a signed listing, profile edits and visibility across database opens", async t => {
  const config = fixture(t);
  const visitor = { ...config, store: config.open() };
  const seller = await actor();
  const initial = await read(config, "?seller=" + seller.address);
  assert.equal(initial.revision, 0);
  assert.deepEqual(await read(visitor, "?username=river.bikes"), { available: true });
  const saved = await write(config, await seller.command(profile, 0, initial.issuedAtMs));
  assert.equal(saved.status, 201);
  const first = await saved.json();
  assert.deepEqual(first, { ...profile, sellerAddress: seller.address, createdAtMs: first.createdAtMs });
  assert.deepEqual(await read(visitor, "?username=river.bikes"), { available: false });
  const fragment = await seller.offer();
  assert.deepEqual((await read(visitor)).listings, []);
  const publication = await seller.command(fragment, 1);
  assert.equal((await write(config, publication)).status, 201);
  assert.equal((await write(config, publication)).status, 409);
  assert.equal((await write(config, await seller.command(fragment, 2))).status, 409);
  const { listings: [item] } = await read(visitor);
  assert.equal(item.fragment, fragment);
  assert.equal(item.status, "available");
  const verified = await protocol.verifySignedOffer(item.fragment, { network: "preprod", settingsPolicyId: policyId });
  assert.equal(verified.terms.principalLovelace - verified.terms.feeLovelace, 25_000_000n);
  const edit = await seller.command({ ...profile, showListings: false, username: "river.shop" }, 2);
  assert.equal((await write(config, edit)).status, 201);
  const hidden = await read(visitor);
  assert.equal(hidden.profiles[0].createdAtMs, first.createdAtMs);
  assert.equal(hidden.profiles[0].username, "river.shop");
  assert.deepEqual(hidden.listings, []);
  assert.ok(!JSON.stringify(hidden).includes(fragment));
  assert.equal((await write(config, await seller.command(await seller.offer(), 3))).status, 409);
  assert.equal((await write(config, await seller.command(profile, 3))).status, 201);
  assert.equal((await read(visitor)).listings.length, 1);
});

test("a copied Unlisted offer or another wallet's consent cannot publish an item", async t => {
  const config = fixture(t);
  const [seller, other] = await Promise.all([actor(), actor()]);
  assert.equal((await write(config, await other.command(profile))).status, 201);
  const unlistedLink = await seller.offer();
  assert.equal((await write(config, { fragment: unlistedLink })).status, 400);
  const attempt = await other.command(unlistedLink, 1);
  assert.equal((await write(config, attempt)).status, 403);
  assert.equal((await write(config, { ...attempt, sellerAddress: seller.address })).status, 403);
  assert.equal((await write(config, { ...attempt, fragment: await other.offer() })).status, 403);
  const forged = await other.command(unlistedLink.slice(0, -4) + "AAAA", 1);
  assert.equal((await write(config, forged)).status, 400);
  assert.deepEqual((await read(config)).listings, []);
});

test("signed profiles reject altered data, invalid fields, wrong origins and stale requests", async t => {
  const config = fixture(t);
  const seller = await actor();
  const create = await seller.command(profile);
  for (const changes of [{ username: "other" }, { displayName: "Other" }, { showListings: false }, { photoRef: "00".repeat(32) + ".jpg" }]) {
    assert.equal((await write(config, { ...create, data: { ...profile, ...changes } })).status, 403);
  }
  for (const changes of [{ username: "NOT-NORMALIZED" }, { bio: "b".repeat(161) }, { area: "x".repeat(81) },
    { photo: { mime: "image/webp", data: "AAAA" } }, { showListings: "false" }, { unknown: true }]) {
    assert.equal((await write(config, await seller.command({ ...profile, ...changes }))).status, 400);
  }
  assert.equal((await write(config, create, { origin: "https://elsewhere.example" })).status, 403);
  assert.equal((await write(config, await seller.command(profile, 0, Date.now() - 301_000))).status, 409);
  assert.equal((await write(config, create)).status, 201);
  assert.equal((await write(config, create)).status, 409);
  const raw = await config.store.read();
  config.store = { read: () => raw.replace("River", "Other") };
  assert.equal((await get(config)).status, 503);
});

test("concurrent sellers cannot claim the same handle, and stale snapshots cannot win", async t => {
  const config = fixture(t);
  const attempts = await Promise.all([actor(), actor()].map(async a => (await a).command(profile)));
  const outcomes = await Promise.all(attempts.map(body => write(config, body)));
  assert.deepEqual(outcomes.map(r => r.status).sort(), [201, 409]);
  assert.equal(config.open().commit(null, "invalid"), false);
  assert.equal((await read(config)).profiles.length, 1);
  assert.equal((await write(config, attempts[outcomes.findIndex(r => r.status === 409)])).status, 409);
});

test("expiry, network, policy, duration and availability are checked before persistence", async t => {
  const config = fixture(t);
  const seller = await actor();
  await write(config, await seller.command(profile));
  for (const changes of [{ expiresAtMs: Date.now() - 1 }, { expiresAtMs: Date.now() + 7_200_000 },
    { network: "yaci" }, { reserveDurationMs: 10 }, { settingsPolicyId: "44".repeat(28) }]) {
    assert.equal((await write(config, await seller.command(await seller.offer(changes), 1))).status, 400);
  }
  const publication = await seller.command(await seller.offer(), 1);
  for (const state of ["sold", "reserved", "expired", "unknown"]) {
    config.status = async () => ({ now: Date.now(), results: [{ status: state }] });
    assert.equal((await write(config, publication)).status, state === "unknown" ? 503 : 409);
  }
  assert.deepEqual((await read(config)).listings, []);
});

test("public status is recomputed and discloses no buyer, balance, receipt or proof", async t => {
  const config = fixture(t);
  const seller = await actor();
  await write(config, await seller.command(profile));
  await write(config, await seller.command(await seller.offer(), 1));
  for (const state of ["reserved", "sold", "expired", "unknown"]) {
    config.status = async () => {
      if (state === "unknown") throw new Error("Provider unavailable");
      return { results: [{ status: state, reservedUntilMs: 1234, buyer: "private", closingTxHash: "private" }] };
    };
    const snapshot = await read(config);
    if (state === "expired") { assert.deepEqual(snapshot.listings, []); continue; }
    const [row] = snapshot.listings;
    assert.equal(row.status, state);
    assert.ok(!("reservedUntilMs" in row));
    assert.doesNotMatch(JSON.stringify(snapshot), /private|closingTxHash|proof|balance|buyer/);
  }
});

test("the API limits request size, content type, methods, origin and storage errors", async t => {
  const config = fixture(t);
  assert.equal((await write(config, "x".repeat(300000))).status, 413);
  assert.equal((await write(config, {}, { "content-type": "text/plain" })).status, 415);
  assert.equal((await marketplace(new Request(path, { method: "DELETE" }), config)).status, 405);
  assert.equal((await get(config, "?username=one&username=two")).status, 400);
  assert.equal((await write(config, {}, { "sec-fetch-site": "cross-site" })).status, 403);
  assert.equal((await get({ ...config, store: undefined })).status, 503);
  config.store = { read: () => { throw new Error("private provider error"); } };
  const result = await get(config);
  assert.equal(result.status, 503);
  assert.doesNotMatch(await result.text(), /private provider error/);
});

test("the REST adapter uses server authorization and an atomic compare-and-set", async () => {
  const calls = [];
  const store = redisStore("https://example.upstash.io", "test-only", "sample", async (url, init) => {
    assert.equal(url, "https://example.upstash.io");
    assert.equal(init.headers.Authorization, "Bearer test-only");
    const args = JSON.parse(init.body);
    calls.push(args);
    return Response.json({ result: [null, 1, 0][calls.length - 1] });
  });
  assert.equal(await store.read(), null);
  assert.equal(await store.commit(null, "one"), true);
  assert.equal(await store.commit(null, "two"), false);
  assert.equal(calls[1][0], "EVAL");
  assert.deepEqual(calls[1].slice(2), [1, calls[0][1], "", "one"]);
  assert.equal(redisStore("", "", "sample"), undefined);
  assert.equal(redisStore("http://example.upstash.io", "test-only", "sample"), undefined);
});

test("the bundled Vercel function verifies signatures and Settings with simulated Redis and Preprod", async t => {
  const { parseEnv } = await import("node:util");
  const { readFileSync } = await import("node:fs");
  const { default: api } = await import("../api/marketplace.mjs");
  const { mConStr0, mConStr1, serializeData } = require("@meshsdk/core");
  const defaults = parseEnv(readFileSync(new URL("../.env.example", import.meta.url), "utf8"));
  const settings = {
    policyId: defaults.PREPROD_SETTINGS_POLICY_ID, address: defaults.PREPROD_SETTINGS_ADDRESS,
    tokenName: defaults.PREPROD_SETTINGS_TOKEN_NAME,
  };
  const seller = await actor(settings.policyId);
  const saved = process.env;
  process.env = { VERCEL_ENV: "production", DEMETER_API_KEY: "simulated" };
  t.after(() => { process.env = saved; });
  const call = body => api.fetch(new Request(path, body && {
    method: "POST", body: JSON.stringify(body), headers: { origin, "content-type": "application/json" },
  }));
  assert.equal((await call()).status, 503);
  process.env.KV_REST_API_URL = "https://example.upstash.io";
  process.env.KV_REST_API_TOKEN = "simulated-store";
  process.env.BLOB_STORE_ID = "simulated-store-id";
  process.env.VERCEL_OIDC_TOKEN = "simulated-identity";
  const blobs = new Map();
  let reads = 0;
  let writes = 0;
  t.mock.method(dependencies, "put", async (key, bytes, options) => {
    assert.equal(options.access, "private");
    assert.equal(options.storeId, "simulated-store-id");
    assert.equal(options.oidcToken, "simulated-identity");
    assert.equal(options.token, undefined);
    writes++;
    blobs.set(key, bytes);
  });
  t.mock.method(dependencies, "get", async (key, options) => {
    reads++;
    assert.equal(options.access, "private");
    const body = blobs.get(key);
    assert.ok(body.length < 6145);
    return { statusCode: 200, blob: { size: body.length }, stream: new Response(body).body };
  });
  let snapshot = null;
  let offline = false;
  let history = [];
  const movements = new Map();
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url === process.env.KV_REST_API_URL) {
      assert.equal(init.headers.Authorization, "Bearer simulated-store");
      const [action, , , , before, after] = JSON.parse(init.body);
      if (action === "GET") return Response.json({ result: snapshot });
      assert.equal(action, "EVAL");
      assert.equal(before, snapshot ?? "");
      snapshot = after;
      return Response.json({ result: 1 });
    }
    assert.equal(init.headers.project_id, "simulated");
    if (offline) return new Response(null, { status: 503 });
    const route = String(url).split("/api/v0/")[1];
    if (route === "genesis") return Response.json({ network_magic: 1 });
    if (route === "blocks/latest") return Response.json({ time: Math.floor(Date.now() / 1000) });
    if (route.startsWith("addresses/" + settings.address + "/utxos/")) {
      const terms = mConStr0([mConStr0([5_000_000n, "03".repeat(28)])]);
      return Response.json([{
        address: settings.address, tx_hash: "ce".repeat(32), output_index: 0,
        amount: [{ unit: "lovelace", quantity: "2000000" }, { unit: settings.policyId + settings.tokenName, quantity: "1" }],
        inline_datum: serializeData(mConStr0([terms, mConStr1([]), mConStr1([])])),
      }]);
    }
    if (route.includes("/transactions?")) return Response.json(history);
    if (route.includes("/utxos?")) return Response.json([]);
    const [, hash, detail] = route.split("/");
    if (movements.has(hash)) return Response.json(detail ? movements.get(hash) :
      { hash, block: "ff".repeat(32), valid_contract: true });
    throw new Error("Unexpected request.");
  });
  assert.equal((await call(await seller.command(profile))).status, 201);
  const fragment = await seller.offer({ settingsPolicyId: settings.policyId });
  const publish = await seller.command(fragment, 1);
  const unsupported = await seller.command(await seller.offer({ settingsPolicyId: settings.policyId }),
    1, Date.now(), image, "aa".repeat(32));
  assert.equal((await call(unsupported)).status, 409);
  assert.equal(writes, 0);
  assert.equal((await call(publish)).status, 201);
  const data = await (await call()).json();
  assert.equal(data.listings[0].fragment, fragment);
  assert.equal(data.listings[0].status, "available");
  assert.doesNotMatch(JSON.stringify(data), /simulated-store|project_id|Authorization/);
  assert.doesNotMatch(snapshot, /#hs1=|UklGRiQAA/);
  assert.equal(writes, 2);
  assert.equal(reads, 1);
  assert.equal((await call()).status, 200);
  assert.equal(reads, 1);

  // The original offer was never published. Only a validated refund authorizes its replacement.
  const { HoldAndSold } = await import("../off-chain/dist/reservation.js");
  const { markerName, reservationDatum, taggedPayout } = await import("../off-chain/dist/reservation-codec.js");
  const contract = new HoldAndSold({ network: "preprod", clock: "preprod", settings, provider: {} });
  const ref = { txHash: "d1".repeat(32), outputIndex: 0 };
  const closing = "d2".repeat(32);
  const seedRef = { txHash: "d3".repeat(32), outputIndex: 1 };
  const buyer = (await actor()).address;
  const start = Math.floor(Date.now() / 1000) - 31 * 86_400;
  const datum = {
    seller: seller.address, buyer, offerId: unsupported.data.previousOfferId, seedRef,
    principalLovelace: 50_000_000n, feeLovelace: 5_000_000n, platformKeyHash: "03".repeat(28),
    deadlineMs: (start + 300) * 1000,
  };
  history = [{ tx_hash: ref.txHash, block_time: start }, { tx_hash: closing, block_time: start + 301 }];
  const principal = { unit: "lovelace", quantity: "50000000" };
  movements.set(ref.txHash, { inputs: [], outputs: [{
    address: contract.address, output_index: 0, inline_datum: serializeData(reservationDatum(datum)),
    amount: [principal, { unit: contract.policyId + markerName(seedRef), quantity: "1" }],
  }] });
  const refund = { address: seller.address, output_index: 0, inline_datum: serializeData(taggedPayout(ref, 2)), amount: [principal] };
  movements.set(closing, { inputs: [{ tx_hash: ref.txHash, output_index: 0 }], outputs: [refund] });
  const relist = await seller.command(unsupported.fragment, 2, Date.now(), image, datum.offerId);
  assert.equal((await call(relist)).status, 409);
  assert.equal(writes, 2);
  refund.address = buyer;
  assert.equal((await call(relist)).status, 201);
  assert.equal((await call(relist)).status, 409);
  const visible = await (await call()).json();
  assert.equal(visible.listings.length, 2);
  assert.equal(visible.listings[0].fragment, relist.fragment);
  for (const hidden of [buyer, datum.offerId, closing, ref.txHash]) assert.ok(!JSON.stringify(visible).includes(hidden));
  assert.equal(reads, 2);
  offline = true;
  assert.equal((await (await call()).json()).listings[0].status, "unknown");
  assert.equal(reads, 2);
  // The replacement was sold via a signed link without any catalog record.
  offline = false;
  const completed = await seller.offer({
    settingsPolicyId: settings.policyId, principalLovelace: datum.principalLovelace, expiresAtMs: Date.now() - 300_000,
  });
  const consent = await seller.command(completed, 3, Date.now(), image, undefined, true);
  const saleDatum = { ...datum, offerId: consent.data.offerId };
  movements.get(ref.txHash).outputs[0].inline_datum = serializeData(reservationDatum(saleDatum));
  assert.equal((await call(consent)).status, 409);
  const { serializeAddressObj, pubKeyAddress } = require("@meshsdk/core");
  const platform = serializeAddressObj(pubKeyAddress(datum.platformKeyHash), 0);
  const payout = (address, role, quantity) => ({
    address, output_index: role, inline_datum: serializeData(taggedPayout(ref, role)),
    amount: [{ unit: "lovelace", quantity }],
  });
  history[1].block_time = start + 299;
  movements.get(closing).outputs = [payout(seller.address, 0, "45000000"), payout(platform, 1, "5000000")];
  assert.equal((await call(consent)).status, 201);
  assert.equal((await call(consent)).status, 409);
  const sales = await (await call()).json();
  assert.equal(sales.listings[0].fragment, completed);
  assert.equal(sales.listings[0].status, "sold");
  for (const hidden of [buyer, closing, ref.txHash]) assert.ok(!JSON.stringify(sales).includes(hidden));
  const id = consent.data.offerId.slice(0, 32);
  for (const url of [origin + "/o/" + id + "/card.jpg", path + "?card=" + id]) {
    const preview = await api.fetch(new Request(url));
    assert.equal(preview.status, 200);
    assert.equal(preview.headers.get("content-type"), "image/jpeg");
    assert.ok((await preview.arrayBuffer()).byteLength > 1000);
  }
  // Advance the ledger and the server independently of the five-minute preview cache.
  const nextPeriod = Date.now() + PUBLIC_VALIDITY_MS;
  t.mock.method(Date, "now", () => nextPeriod);
  const archived = snapshot;
  const expired = await call(await seller.expired(4));
  assert.equal(expired.status, 200);
  assert.equal(snapshot, archived);
  assert.deepEqual((await expired.json()).listings.map(row => row.fragment).sort(), [fragment, relist.fragment].sort());
  const before = writes;
  const renewal = await seller.renew(publish, 4);
  assert.equal((await call(renewal)).status, 201);
  assert.equal((await call(renewal)).status, 409);
  assert.equal(writes, before + 1);
  assert.deepEqual((await (await call()).json()).listings.map(row => row.status), ["available", "sold"]);
  const prior = await api.fetch(new Request(path + "?offer=" + publish.data.offerId.slice(0, 32)));
  assert.equal(prior.status, 200);
  assert.deepEqual((await prior.json()).listing, { ...data.listings[0], status: "expired" });

  const savedOffer = await seller.offer({ settingsPolicyId: settings.policyId, expiresAtMs: Date.now() + 3600_000 });
  const save = await seller.saveLink(savedOffer);
  const writesBeforeSave = writes;
  assert.equal((await call(save)).status, 201);
  assert.equal((await call(save)).status, 201);
  assert.equal(writes, writesBeforeSave + 1);
  assert.ok(!snapshot.includes(savedOffer));
  assert.ok(!(await (await call()).text()).includes(savedOffer));
  const readsBeforeSync = reads;
  const synced = await call(await seller.syncLinks());
  assert.equal(synced.status, 200);
  assert.equal(synced.headers.get("cache-control"), "private, no-store");
  assert.deepEqual((await synced.json()).links, [{ fragment: savedOffer, savedAtMs: save.issuedAtMs }]);
  assert.equal(reads, readsBeforeSync + 1);
  assert.equal((await call(await seller.syncLinks())).status, 200);
  assert.equal(reads, readsBeforeSync + 1);
  assert.equal(writes, writesBeforeSave + 1);
  process.env.VERCEL_ENV = "preview";
  assert.equal((await call()).status, 503);
  assert.equal((await api.fetch(new Request(path + "?share=" + id))).status, 503);
});

const photoRequest = (config, input) => marketplace(new Request(path + "?image=1", {
  method: "POST", body: JSON.stringify(input), headers: { origin, "content-type": "application/json" },
}), config);

test("listing deadlines are independent of reservation durations and the API signature clock", () => {
  const start = Date.parse("2027-01-01T00:00:00Z");
  assert.equal(listingExpiry(start, true), start + 30 * 86_400_000);
  assert.equal(DEFAULT_UNLISTED_MINUTES, 60);
  assert.equal(listingExpiry(start, false), start + 3_600_000);
  for (const minutes of [1, 17, ...UNLISTED_MINUTES, MAX_UNLISTED_MINUTES]) {
    assert.equal(listingExpiry(start, false, minutes), start + minutes * 60_000);
  }
  for (const invalid of [-1, 0, NaN, 0.5, "60", MAX_UNLISTED_MINUTES + 1]) {
    assert.throws(() => listingExpiry(start, false, invalid));
  }
  for (const invalid of [null, -1, 0, Number.MAX_SAFE_INTEGER]) assert.throws(() => listingExpiry(invalid, true));
  const cutoff = Date.parse("2026-12-13T13:49:42Z");
  assert.equal(missingOfferExpiry(cutoff - 1), cutoff - 1 + 3_600_000);
  assert.equal(missingOfferExpiry(cutoff), cutoff + PUBLIC_VALIDITY_MS);
});

test("Unlisted uploads accept custom deadlines without exposing listings or granting renewal", async t => {
  const config = fixture(t);
  const seller = await actor();
  const now = Date.now();
  t.mock.method(Date, "now", () => now);
  await write(config, await seller.command(profile));
  for (const minutes of [1, 60, 117, MAX_UNLISTED_MINUTES]) {
    const fragment = await seller.offer({ expiresAtMs: listingExpiry(now, false, minutes), reserveDurationMs: 300_000 });
    const unlisted = await seller.command(fragment);
    assert.equal((await write(config, unlisted)).status, 201);
    assert.equal((await get(config, "?offer=" + unlisted.data.offerId.slice(0, 32))).status, 404);
    assert.equal((await write(config, await seller.renew(unlisted, 1))).status, 403);
    assert.equal((await photoRequest(config, { capability: await readCapability(fragment) })).status, 200);
  }
  assert.deepEqual((await read(config)).listings, []);
  for (const expiresAtMs of [now, now + PUBLIC_VALIDITY_MS + 1]) {
    assert.equal((await write(config, await seller.command(await seller.offer({ expiresAtMs })))).status, 400);
  }
  const publicOffer = await seller.command(await seller.offer(), 1);
  const altered = { ...publicOffer, data: { ...publicOffer.data, validFromMs: now } };
  assert.equal((await write(config, altered)).status, 403);
  assert.equal((await write(config, await seller.authorize(altered))).status, 400);
  config.status = async offers => ({ ...await status(offers), now: now - 2000 });
  assert.equal((await write(config, publicOffer)).status, 409);
  config.status = status;
  assert.equal((await write(config, publicOffer)).status, 201);
});

test("a seller can renew an expired public listing without a deposit once, preserving the prior short link", async t => {
  const config = fixture(t);
  const seller = await actor();
  const other = await actor();
  let clock = Date.parse("2027-01-15T12:00:00Z");
  t.mock.method(Date, "now", () => clock);
  const autoStatus = async offers => ({
    now: clock, results: offers.map(offer => ({ status: offer.terms.expiresAtMs <= clock ? "expired" : "available" })),
  });
  config.status = autoStatus;
  assert.equal((await write(config, await seller.command(profile))).status, 201);
  await write(config, await other.command({ ...profile, username: "other.shop" }));
  const first = await seller.command(await seller.offer(), 1);
  assert.equal((await write(config, first)).status, 201);
  const query = "?offer=" + first.data.offerId.slice(0, 32);
  assert.equal((await read(config, query)).listing.status, "available");
  const deadline = first.data.validFromMs + PUBLIC_VALIDITY_MS;
  clock = deadline - 1;
  assert.equal((await read(config)).listings[0].status, "available");
  assert.deepEqual((await (await write(config, await seller.expired(2))).json()).listings, []);
  assert.equal((await write(config, await seller.renew(first, 2))).status, 409);
  clock = deadline;
  assert.deepEqual((await read(config)).listings, []);
  assert.equal((await read(config, query)).listing.status, "expired");
  const original = await config.store.read();
  const authorized = await seller.expired(2);
  assert.equal((await write(config, { ...await other.expired(1), sellerAddress: seller.address })).status, 403);
  assert.equal((await write(config, { ...authorized, action: "renew" })).status, 400);
  assert.deepEqual((await (await write(config, await other.expired(1))).json()).listings, []);
  const result = await write(config, authorized);
  assert.equal(result.status, 200);
  const body = await result.json();
  assert.equal(body.listings.length, 1);
  assert.equal(body.listings[0].fragment, first.fragment);
  assert.equal(body.listings[0].photoRef, first.data.photoRef);
  assert.equal(body.listings[0].status, "expired");
  assert.equal(await config.store.read(), original);
  clock += 300_000;
  assert.equal((await write(config, authorized)).status, 409);
  const renewal = await seller.renew(first, 2);
  assert.equal((await write(config, { ...renewal, action: "publish" })).status, 403);
  assert.equal((await write(config, { ...renewal, previousFragment: renewal.fragment })).status, 403);
  assert.equal((await write(config, { ...renewal, file: first.file })).status, 403);
  const changed = await seller.authorize({ ...renewal, data: { ...renewal.data, photoRef: "fa".repeat(32) + ".jpg" } });
  assert.equal((await write(config, changed)).status, 403);
  for (const changes of [{ title: "New item" }, { principalLovelace: 31_000_000n }, { reserveDurationMs: 300_000 }]) {
    assert.equal((await write(config, await seller.renew(first, 2, changes))).status, 400);
  }
  for (const state of ["reserved", "sold", "available", "unknown"]) {
    config.status = async offers => ({
      now: clock, results: offers.map(o => ({ status: o.offerId === first.data.offerId ? state : "available" })),
    });
    assert.equal((await write(config, renewal)).status, state === "unknown" ? 503 : 409);
    const response = await write(config, await seller.expired(2));
    if (state === "unknown") assert.equal(response.status, 503);
    else assert.deepEqual((await response.json()).listings, []);
  }
  config.status = autoStatus;
  assert.equal(await config.store.read(), original);
  const second = await seller.renew(first, 2);
  const saves = await Promise.all([write(config, renewal), write(config, second)]);
  assert.deepEqual(saves.map(res => res.status).sort(), [201, 409]);
  const winner = saves[0].status === 201 ? renewal : second;
  assert.equal((await write(config, winner)).status, 409);
  assert.equal((await write(config, await seller.renew(first, 3))).status, 409);
  config.store = config.open();
  assert.deepEqual((await (await write(config, await seller.expired(3))).json()).listings, []);
  const visible = await read(config);
  assert.equal(visible.listings.length, 1);
  assert.equal(visible.listings[0].fragment, winner.fragment);
  assert.notEqual(winner.data.offerId, first.data.offerId);
  assert.equal((await read(config, query)).listing.fragment, first.fragment);
  assert.equal((await read(config, query)).listing.status, "expired");
  assert.deepEqual(JSON.parse(await config.store.read()).listings[1], JSON.parse(original).listings[0]);
  for (const link of [first.fragment, winner.fragment]) {
    const photo = await photoRequest(config, { capability: await readCapability(link) });
    assert.equal(photo.status, 200);
    assert.deepEqual(Buffer.from(await photo.arrayBuffer()), image.bytes);
  }
  clock += PUBLIC_VALIDITY_MS;
  const next = await seller.renew(winner, 3);
  const put = t.mock.method(config.images, "put");
  assert.equal((await write(config, next)).status, 201);
  assert.equal(put.mock.callCount(), 1);
  assert.equal(put.mock.calls[0].arguments[1].toString(), next.fragment);
  assert.equal((await write(config, await seller.command({ ...profile, showListings: false }, 4))).status, 201);
  assert.deepEqual((await read(config)).listings, []);
  assert.equal((await get(config, query)).status, 404);
  assert.equal((await photoRequest(config, { capability: await readCapability(next.fragment) })).status, 404);
  clock += PUBLIC_VALIDITY_MS;
  assert.equal((await write(config, await seller.renew(next, 5))).status, 409);
});

test("legacy public consent preserves its exact one-hour expiry and cannot authorize a new publication", async t => {
  const config = fixture(t);
  const seller = await actor();
  let now = Date.parse("2026-12-01T12:00:00Z");
  t.mock.method(Date, "now", () => now);
  await write(config, await seller.command(profile));
  const fragment = await seller.offer({ expiresAtMs: now + 3_600_000 });
  const old = await seller.command(fragment, 1);
  delete old.data.validFromMs;
  const { file, fragment: signed, ...command } = await seller.authorize(old);
  assert.equal((await write(config, { ...command, fragment: signed, file })).status, 400);
  const raw = await config.store.read();
  const db = JSON.parse(raw);
  db.profiles[0].revision++;
  db.listings.push({ command, origin, publishedAtMs: now });
  await config.images.put(await fingerprint("offer/" + command.data.accessHash), Buffer.from(signed));
  assert.equal(await config.store.commit(raw, JSON.stringify(db)), true);
  const query = "?offer=" + command.data.offerId.slice(0, 32);
  now += 3_599_999;
  assert.equal((await read(config, query)).listing.status, "available");
  now++;
  assert.deepEqual((await read(config)).listings, []);
  assert.equal((await read(config, query)).listing.status, "expired");
  config.status = async offers => ({ now, results: offers.map(item => ({
    status: item.terms.expiresAtMs <= now ? "expired" : "available",
  })) });
  const renewal = await seller.renew(old, 2);
  now += 1000;
  assert.equal((await write(config, renewal)).status, 409);
  assert.equal((await write(config, await seller.renew(old, 2))).status, 201);
  assert.equal((await read(config, query)).listing.fragment, fragment);
  assert.equal((await read(config)).listings.length, 1);
});

test("a relist requires new consent and a confirmed predecessor, and reuses only the seller's identical photo", async t => {
  const config = fixture(t);
  const seller = await actor();
  const first = await seller.command(await seller.offer({ expiresAtMs: listingExpiry(Date.now(), false) }));
  const source = first.data.offerId;
  assert.equal((await write(config, first)).status, 201);
  assert.equal((await write(config, await seller.command(profile))).status, 201);
  const later = Date.now() + 3_700_000;
  t.mock.method(Date, "now", () => later);
  const fragment = await seller.offer({ title: "Restored bicycle", principalLovelace: 51_000_000n });
  const relist = { ...await seller.command(fragment, 1, later, image, source), previousFragment: first.fragment };
  assert.notEqual(relist.data.offerId, source);
  const { previousOfferId, ...stripped } = relist.data;
  assert.equal((await write(config, { ...relist, data: stripped, previousFragment: undefined })).status, 403);
  assert.equal((await write(config, { ...relist, data: { ...stripped, previousOfferId: "ef".repeat(32) } })).status, 403);
  assert.equal((await write(config, { ...relist, previousFragment: fragment })).status, 403);
  assert.equal((await write(config, { ...relist, previousFragment: "#hs1=bad" })).status, 400);
  const other = await actor();
  const otherConsent = await other.command(await other.offer(), 0, later, image, source);
  assert.equal((await write(config, { ...otherConsent, previousFragment: first.fragment })).status, 403);
  assert.equal((await write(config, otherConsent)).status, 409);
  assert.equal((await write(config, relist)).status, 409);
  const put = t.mock.method(config.images, "put");
  const check = t.mock.fn(async (offers, previous) => {
    assert.equal(previous.offerId, source);
    assert.equal(previous.original.offerId, source);
    assert.equal(previous.sellerAddress, seller.address);
    assert.equal(offers[0].offerId, relist.data.offerId);
    return { ...await status(offers), canRelist: true };
  });
  config.status = check;
  assert.equal((await write(config, { ...relist, file: undefined })).status, 400);
  assert.equal((await write(config, { ...relist, file: { ...relist.file, data: "AA==" } })).status, 400);
  assert.equal(put.mock.callCount(), 0);
  assert.equal((await write(config, relist)).status, 201);
  assert.equal(put.mock.callCount(), 1);
  assert.equal(put.mock.calls[0].arguments[1].toString(), fragment);
  const again = await seller.command(await seller.offer(), 2, later, image, source);
  assert.equal((await write(config, again)).status, 409);
  assert.equal((await write(config, relist)).status, 409);
  assert.equal(check.mock.callCount(), 3);
  config.status = status;
  const snapshot = await read(config);
  assert.equal(snapshot.listings.length, 1);
  assert.equal(snapshot.listings[0].fragment, fragment);
  assert.ok(!JSON.stringify(snapshot).includes(first.fragment));
  assert.ok(!JSON.stringify(snapshot).includes(source));
  assert.doesNotMatch(await config.store.read(), /#hs1=|previousFragment/);
  for (const link of [first.fragment, fragment]) {
    const response = await photoRequest(config, { capability: await readCapability(link) });
    assert.equal(response.status, 200);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), image.bytes);
  }
  assert.equal((await photoRequest(config, { capability: source })).status, 404);
});

test("a link-only refund can be relisted without a profile, with one winner across concurrent saves", async t => {
  const config = fixture(t);
  const seller = await actor();
  const source = "ce".repeat(32);
  const next = () => seller.offer().then(link => seller.command(link, 0, Date.now(), image, source));
  const [a, b] = await Promise.all([next(), next()]);
  config.status = async offers => ({ ...await status(offers), canRelist: false });
  assert.equal((await write(config, a)).status, 409);
  assert.equal(config.objects.size, 0);
  config.status = async (offers, previous) => {
    assert.deepEqual(previous, { offerId: source, sellerAddress: seller.address, original: undefined, missingOfferExpiry });
    return { ...await status(offers), canRelist: true };
  };
  const attempts = await Promise.all([write(config, a), write(config, b)]);
  assert.deepEqual(attempts.map(item => item.status).sort(), [201, 409]);
  assert.equal((await write(config, await next())).status, 409);
  const [winner, loser] = attempts[0].ok ? [a, b] : [b, a];
  assert.equal((await photoRequest(config, { capability: await readCapability(winner.fragment) })).status, 200);
  assert.equal((await photoRequest(config, { capability: await readCapability(loser.fragment) })).status, 404);
  assert.deepEqual(await read(config), { profiles: [], listings: [] });
});

test("the server rejects a still-active original before checking storage or the index", async t => {
  const config = fixture(t);
  const seller = await actor();
  const prior = await seller.command(await seller.offer());
  const next = await seller.command(await seller.offer(), 0, Date.now(), image, prior.data.offerId);
  const check = t.mock.method(config, "status");
  assert.equal((await write(config, { ...next, previousFragment: prior.fragment })).status, 409);
  assert.equal((await write(config, await seller.command(prior.fragment, 0, Date.now(), image, prior.data.offerId))).status, 400);
  assert.equal(config.objects.size, 0);
  assert.equal(check.mock.callCount(), 0);
});

test("unlisted photos work without a profile only for holders of the signed link", async t => {
  const config = fixture(t);
  const owner = await actor();
  const fragment = await owner.offer();
  const capability = await readCapability(fragment);
  const command = await owner.command(fragment);
  assert.equal((await photoRequest(config, { capability })).status, 404);
  assert.equal((await write(config, command)).status, 201);
  assert.equal(config.objects.size, 1);
  assert.deepEqual(await read(config), { profiles: [], listings: [] });
  assert.equal((await read(config, "?seller=" + owner.address)).revision, 0);
  const raw = await config.store.read();
  for (const value of [fragment, capability, command.file.data]) assert.ok(!raw.includes(value));
  for (const guess of [command.data.offerId, command.data.accessHash, command.data.photoRef, "../photo.jpg", "0".repeat(64)]) {
    assert.equal((await photoRequest(config, { capability: guess })).status, 404);
  }
  assert.equal((await get(config, "?image=1")).status, 400);
  const response = await photoRequest(config, { capability });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.equal(response.headers.get("content-type"), image.mime);
  assert.equal(response.headers.get("x-photo-ref"), command.data.photoRef);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), image.bytes);
  assert.equal((await write(config, command)).status, 409);
  assert.equal((await write(config, { ...command, action: "publish", revision: 1 })).status, 403);
  config.images.get = async () => Buffer.from("changed");
  assert.equal((await photoRequest(config, { capability })).status, 503);
  assert.ok(await protocol.verifySignedOffer(fragment, { network: "preprod", settingsPolicyId: policyId }));
});

test("only current avatar references are readable and text edits preserve photos without additional uploads", async t => {
  const config = fixture(t);
  const owner = await actor();
  let uploads = 0;
  const original = config.images.put;
  config.images.put = async (...args) => { uploads++; await original(...args); };
  const command = await owner.command(profile, 0, Date.now(), image);
  const response = await write(config, command);
  assert.equal(response.status, 201);
  const { sellerAddress, photoRef } = await response.json();
  const lookup = { sellerAddress, photoRef };
  assert.equal(uploads, 1);
  assert.equal((await photoRequest(config, lookup)).status, 200);
  assert.equal((await photoRequest(config, { ...lookup, sellerAddress: (await actor()).address })).status, 404);
  assert.equal((await write(config, await owner.command({ ...profile, photoRef, bio: "Updated" }, 1))).status, 201);
  assert.equal(uploads, 1);
  assert.equal((await write(config, await owner.command({ ...profile, photoRef: "1".repeat(64) + ".jpg" }, 2))).status, 400);
  assert.equal((await write(config, await owner.command(profile, 2))).status, 201);
  assert.equal((await photoRequest(config, lookup)).status, 404);
  assert.equal(uploads, 1);
});

test("hiding listings revokes presentation access and does not expose blob paths or read capabilities", async t => {
  const config = fixture(t);
  const owner = await actor();
  await write(config, await owner.command(profile));
  const fragment = await owner.offer();
  const command = await owner.command(fragment, 1);
  assert.equal((await write(config, command)).status, 201);
  const capability = await readCapability(fragment);
  const publicData = JSON.stringify(await read(config));
  for (const value of [capability, command.data.accessHash, command.data.photoRef, "vercel-storage.com"]) {
    assert.ok(!publicData.includes(value));
  }
  assert.equal((await photoRequest(config, { capability })).status, 200);
  assert.equal((await write(config, await owner.command({ ...profile, showListings: false }, 2))).status, 201);
  assert.equal((await photoRequest(config, { capability })).status, 404);
  assert.deepEqual((await read(config)).listings, []);
  assert.equal((await write(config, await owner.command(profile, 3))).status, 201);
  assert.equal((await photoRequest(config, { capability })).status, 200);
  config.images.get = async () => Buffer.from("bad preview");
  assert.equal((await get(config)).status, 503);
});

test("invalid files, mismatched references and failed storage leave no publication", async t => {
  const config = fixture(t);
  const owner = await actor();
  const make = (width, height) => dependencies.sharp({ create: { width, height, channels: 3, background: "#3377aa" } });
  const jpeg = bytes => ({ mime: "image/jpeg", bytes });
  for (const input of [
    { ...image, mime: "image/jpeg" }, { ...image, bytes: Buffer.alloc(40 * 1024 + 1) },
    { ...image, bytes: image.bytes.subarray(0, 20) }, jpeg(await make(32, 16).jpeg().toBuffer()),
    jpeg(await make(385, 385).jpeg().toBuffer()), jpeg(await make(64, 64).withMetadata().jpeg().toBuffer()),
  ]) {
    assert.equal((await write(config, await owner.command(profile, 0, Date.now(), input))).status, 400);
  }
  const fragment = await owner.offer();
  for (const bytes of [Buffer.alloc(200 * 1024 + 1), await make(1281, 100).jpeg().toBuffer()]) {
    assert.equal((await write(config, await owner.command(fragment, 0, Date.now(), jpeg(bytes)))).status, 400);
  }
  const command = await owner.command(fragment);
  const tamper = { ...command.file, data: Buffer.from("invalid").toString("base64") };
  assert.equal((await write(config, { ...command, file: tamper })).status, 400);
  const changed = { ...command.data, photoRef: "ba".repeat(32) + ".jpg" };
  assert.equal((await write(config, { ...command, data: changed })).status, 403);
  assert.equal(config.objects.size, 0);
  config.images.put = async () => { throw new Error("storage detail"); };
  const failed = await write(config, command);
  assert.equal(failed.status, 503);
  assert.doesNotMatch(await failed.text(), /storage detail/);
  assert.equal(await config.store.read(), null);
  assert.equal((await write({ ...config, images: undefined }, command)).status, 503);
});

test("production uses complete credential pairs and never binds preview to shared stores", async () => {
  const url = "https://example.upstash.io";
  const remote = { VERCEL_ENV: "production", KV_REST_API_URL: url, KV_REST_API_TOKEN: "native" };
  assert.ok(productionCatalog(remote, "sample"));
  assert.ok(productionCatalog({ VERCEL_ENV: "production", MARKETPLACE_REDIS_REST_URL: url, MARKETPLACE_REDIS_REST_TOKEN: "dedicated" }, "sample"));
  assert.equal(productionCatalog({ ...remote, KV_REST_API_TOKEN: "", MARKETPLACE_REDIS_REST_TOKEN: "partial" }, "sample"), undefined);
  assert.equal(productionCatalog({ ...remote, VERCEL_ENV: "preview" }, "sample"), undefined);
  const sdk = { put: async (key, data, options) => {
    assert.equal(options.access, "private");
    assert.equal(options.token, "standard");
    assert.equal(options.storeId, undefined);
    assert.equal(options.oidcToken, undefined);
    assert.match(key, /^hold-and-sold\/v2\/[a-f0-9]{64}$/);
  } };
  assert.equal(privateBlobImages(remote, sdk), undefined);
  assert.equal(privateBlobImages({ ...remote, BLOB_STORE_ID: "incomplete" }, sdk), undefined);
  assert.equal(privateBlobImages({ ...remote, BLOB_READ_WRITE_TOKEN: "standard", VERCEL_ENV: "preview" }, sdk), undefined);
  const storage = privateBlobImages({ ...remote, BLOB_STORE_ID: "unused", BLOB_READ_WRITE_TOKEN: "standard" }, sdk);
  await storage.put("ff".repeat(32), image.bytes);
  await assert.rejects(storage.put("../file", image.bytes));
});

test("a request-scoped Vercel identity wins over static credentials without mixing them", async () => {
  const calls = [];
  const images = privateBlobImages({
    VERCEL_ENV: "production", BLOB_STORE_ID: "dedicated", BLOB_READ_WRITE_TOKEN: "unused", VERCEL_OIDC_TOKEN: "unused",
  }, {
    getVercelOidcTokenSync: () => "request-identity",
    put: async (path, body, options) => { calls.push(options); },
    get: async (path, options) => {
      calls.push(options);
      return { statusCode: 200, blob: { size: image.bytes.length }, stream: new Response(image.bytes).body };
    },
  });
  await images.put("aa".repeat(32), image.bytes);
  assert.deepEqual(await images.get("aa".repeat(32), 2048), image.bytes);
  assert.equal(calls.length, 2);
  for (const options of calls) {
    assert.equal(options.access, "private");
    assert.equal(options.storeId, "dedicated");
    assert.equal(options.oidcToken, "request-identity");
    assert.equal(options.token, undefined);
  }
});

test("a paid link-only offer needs fresh seller consent, even after its offer deadline", async t => {
  const config = fixture(t);
  const seller = await actor();
  const other = await actor();
  const fragment = await seller.offer({ expiresAtMs: Date.now() - 86_400_000 });
  const confirm = (who, rev) => who.command(fragment, rev, Date.now(), image, undefined, true);
  assert.equal((await write(config, await confirm(seller, 1))).status, 409);
  assert.equal((await write(config, await seller.command({ ...profile, showListings: false }))).status, 201);
  assert.equal((await write(config, await confirm(seller, 1))).status, 409);
  assert.equal((await write(config, await seller.command(profile, 1))).status, 201);
  assert.equal((await write(config, await other.command({ ...profile, username: "bike.shop" }))).status, 201);
  const command = await confirm(seller, 2);
  const ordinary = await seller.command(fragment, 2);
  assert.equal((await write(config, ordinary)).status, 400);
  assert.equal((await write(config, { ...ordinary, action: "sold" })).status, 400);
  const { validFromMs, ...saleData } = ordinary.data;
  assert.equal((await write(config, { ...ordinary, action: "sold", data: saleData })).status, 403);
  assert.equal((await write(config, await confirm(other, 1))).status, 403);
  assert.equal((await write(config, { ...command, fragment: await seller.offer() })).status, 403);
  assert.equal((await write(config, { ...command, data: { ...command.data, previousOfferId: "f1".repeat(32) } })).status, 400);
  for (const status of ["expired", "available", "reserved", "unknown"]) {
    config.status = async () => ({ results: [{ status }] });
    assert.equal((await write(config, command)).status, status === "unknown" ? 503 : 409);
  }
  config.status = async () => { throw new Error("Offline"); };
  assert.equal((await write(config, command)).status, 503);
  assert.deepEqual((await read(config)).listings, []);
  assert.equal(config.objects.size, 0);
  config.status = async ([offer]) => {
    assert.equal(offer.offerId, command.data.offerId);
    return { results: [{ status: "sold", buyer: other.address, closingTxHash: "cc".repeat(32) }] };
  };
  const attempts = await Promise.all([write(config, command), write(config, command)]);
  assert.deepEqual(attempts.map(result => result.status).sort(), [201, 409]);
  assert.equal((await write(config, await confirm(seller, 3))).status, 409);
  const rows = (await read(config)).listings;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, "sold");
  assert.equal(rows[0].fragment, fragment);
  assert.doesNotMatch(JSON.stringify(rows), /buyer|closingTxHash|proof|receipt/);
  config.status = status;
  assert.equal((await read(config)).listings[0].status, "unknown");
});

test("promoting an Unlisted relist retains the original relist guard and reuses its photo", async t => {
  const config = fixture(t);
  const seller = await actor();
  const previous = "ca".repeat(32);
  const fragment = await seller.offer();
  const unlisted = await seller.command(fragment, 0, Date.now(), image, previous);
  config.status = async offers => ({ ...await status(offers), canRelist: true });
  assert.equal((await write(config, unlisted)).status, 201);
  assert.equal((await write(config, await seller.command(profile))).status, 201);
  assert.deepEqual((await read(config)).listings, []);
  const put = t.mock.method(config.images, "put");
  const sale = await seller.command(fragment, 1, Date.now(), image, undefined, true);
  config.status = async () => ({ results: [{ status: "sold" }] });
  assert.equal((await write(config, sale)).status, 201);
  assert.equal(put.mock.callCount(), 1);
  assert.equal((await read(config)).listings[0].status, "sold");
  config.status = async offers => ({ ...await status(offers), canRelist: true });
  const next = await seller.command(await seller.offer(), 2, Date.now(), image, previous);
  assert.equal((await write(config, next)).status, 409);
  assert.equal((await write(config, await seller.command({ ...profile, showListings: false }, 2))).status, 201);
  assert.deepEqual((await read(config)).listings, []);
});

test("public offer metadata and JPEGs require a visible signed listing and escape product titles", async t => {
  const config = { ...fixture(t), sharp: dependencies.sharp,
    template: async () => '<html><head><meta property="og:title" content="Default"><title>App</title></head><body>App</body></html>' };
  const seller = await actor();
  const fragment = await seller.offer({ title: 'Camera & lens "A" <sale>' });
  const photo = await config.sharp({ create: { width: 128, height: 128, channels: 3, background: "#2060b0" } }).webp({ lossless: true }).toBuffer();
  const listing = await seller.command(fragment, 1, Date.now(), { mime: "image/webp", bytes: photo });
  const id = listing.data.offerId.slice(0, 32);
  const url = origin + "/o/" + id;
  const open = (card = false, method = "GET", key = id) => offerPreview(new Request(url, { method }), key, card, config);
  assert.equal((await open()).status, 404);
  assert.equal((await open(false, "POST")).status, 405);
  assert.equal((await write(config, await seller.command(profile))).status, 201);
  const unlisted = await seller.command(await seller.offer());
  assert.equal((await write(config, unlisted)).status, 201);
  assert.equal((await open(true, "GET", unlisted.data.offerId.slice(0, 32))).status, 404);
  assert.equal((await write(config, listing)).status, 201);
  assert.equal((await open(true, "GET", id.slice(1))).status, 404);
  const lookup = t.mock.method(config, "status");
  const html = await open();
  assert.equal(html.status, 200);
  assert.equal(html.headers.get("cache-control"), "private, no-store");
  const head = await html.text();
  assert.ok(head.includes('property="og:title" content="Camera &amp; lens &quot;A&quot; &lt;sale&gt;"'));
  assert.ok(head.includes('property="og:image" content="' + url + '/card.jpg?v=2"'));
  assert.doesNotMatch(head, /#hs1=|addr_test|proof|Default|tADA|<sale>/);
  const jpeg = await open(true);
  assert.equal(jpeg.headers.get("content-type"), "image/jpeg");
  const bytes = Buffer.from(await jpeg.arrayBuffer());
  const info = await config.sharp(bytes).metadata();
  assert.deepEqual([info.format, info.width, info.height], ["jpeg", 960, 960]);
  assert.ok(bytes.length < 600_000);
  assert.equal(await (await open(true, "HEAD")).text(), "");
  // A uniform square photo must fill the whole JPEG without titles, amounts or a second panel.
  const { channels } = await config.sharp(bytes).stats();
  assert.ok(channels.every(channel => channel.max - channel.min <= 3));
  assert.ok(channels[2].mean > channels[0].mean + 100);
  assert.equal(lookup.mock.callCount(), 0);
  assert.equal((await write(config, await seller.command({ ...profile, showListings: false }, 2))).status, 201);
  assert.equal((await open()).status, 404);
  assert.equal((await open(true)).status, 404);
});

test("Unlisted links sync only with the signing seller across sessions, including expired offers", async t => {
  const config = fixture(t);
  const remote = { ...config, store: config.open() };
  const seller = await actor();
  const guest = await actor();
  const active = await seller.offer({ expiresAtMs: Date.now() + 3600_000 });
  const expired = await seller.offer({ expiresAtMs: Date.now() - 60_000 });
  const original = await seller.saveLink(active);
  const prior = await seller.saveLink(expired);
  assert.equal((await write(config, { ...original, fragment: expired })).status, 403);
  assert.equal((await write(config, { ...original, sellerAddress: guest.address })).status, 403);
  assert.equal((await write(config, original)).status, 201);
  assert.equal((await write(config, original)).status, 201);
  assert.equal((await write(config, prior)).status, 201);
  assert.equal(config.objects.size, 2);
  assert.ok(!(await config.store.read()).includes(active));
  assert.deepEqual(await read(remote), { profiles: [], listings: [] });
  assert.equal((await get(remote, "?offer=" + original.data.offerId.slice(0, 32))).status, 404);
  assert.deepEqual(await (await write(remote, await guest.syncLinks())).json(), { links: [] });
  assert.equal((await write(remote, { ...await guest.syncLinks(), sellerAddress: seller.address })).status, 403);
  assert.equal((await write(remote, await seller.syncLinks(Date.now() - 301_000))).status, 409);
  assert.equal((await write(remote, await seller.syncLinks(), { origin: "https://other.example" })).status, 403);
  const response = await write(remote, await seller.syncLinks());
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  const { links } = await response.json();
  assert.deepEqual(links.map(row => row.fragment), [expired, active]);
  assert.equal((await write(config, await seller.command(active))).status, 201);
  assert.deepEqual(await read(remote), { profiles: [], listings: [] });
  for (const [key] of config.objects) config.objects.set(key, Buffer.from("invalid"));
  assert.equal((await write(remote, await seller.syncLinks())).status, 503);
});
