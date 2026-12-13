import { strict as assert } from "node:assert";
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unlinkSync } from "node:fs";
import { test } from "node:test";
import * as protocol from "../off-chain/dist/marketplace.js";
import { encodeOfferFragment, offerPayloadHex } from "../off-chain/dist/offer.js";
import { marketplace } from "../frontend/server/marketplace.mjs";
import { localStore } from "../frontend/server/marketplaceLocal.mjs";
import { redisStore } from "../frontend/server/marketplaceRedis.mjs";
import { dependencies } from "../scripts/marketplace-dependencies.mjs";
import { digestPattern, privateBlobImages, validatePhoto } from "../frontend/server/marketplaceImages.mjs";
import { productionCatalog } from "../frontend/server/marketplaceRedis.mjs";
import { consentPayload, fingerprint, readCapability, photoReference } from "../frontend/server/marketplaceMessage.mjs";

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
  async function command(input, revision = 0, issuedAtMs = Date.now(), file = typeof input === "string" ? image : undefined) {
    const fragment = typeof input === "string" ? input : undefined;
    const action = fragment ? (revision ? "publish" : "unlisted") : revision ? "edit" : "create";
    const signed = fragment && await protocol.verifySignedOffer(fragment, { network: "preprod", settingsPolicyId: scope }).catch(() => null);
    const data = fragment ? { accessHash: await fingerprint(await readCapability(fragment)), offerId: signed?.offerId ?? "ee".repeat(32) } : { ...input };
    if (file) data.photoRef = await photoReference(file);
    const value = { action, data, sellerAddress: address, revision, issuedAtMs };
    const proof = await sign(await consentPayload(value, origin, scope));
    return { ...value, proof, fragment, file: file && { mime: file.mime, data: file.bytes.toString("base64") } };
  }
  async function offer(changes = {}) {
    const payload = offerPayloadHex({
      title: "Blue bicycle", network: "preprod", settingsPolicyId: policyId, sellerAddress: address,
      feeLovelace: 5_000_000n, principalLovelace: 30_000_000n, platformKeyHash: "03".repeat(28),
      expiresAtMs: Date.now() + 3_599_000, reserveDurationMs: 900_000,
      nonce: randomBytes(16).toString("hex"), imageSha256: protocol.imageHash(image), ...changes,
    });
    return encodeOfferFragment(await sign(payload), image);
  }
  return { address, command, offer };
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
    const [row] = snapshot.listings;
    assert.equal(row.status, state);
    assert.equal(row.reservedUntilMs, state === "reserved" ? 1234 : undefined);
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
    if (route.includes("/transactions?") || route.includes("/utxos?")) return Response.json([]);
    throw new Error("Unexpected request.");
  });
  assert.equal((await call(await seller.command(profile))).status, 201);
  const fragment = await seller.offer({ settingsPolicyId: settings.policyId });
  const publish = await seller.command(fragment, 1);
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
  offline = true;
  assert.equal((await (await call()).json()).listings[0].status, "unknown");
  assert.equal(reads, 1);
  process.env.VERCEL_ENV = "preview";
  assert.equal((await call()).status, 503);
});

const photoRequest = (config, input) => marketplace(new Request(path + "?image=1", {
  method: "POST", body: JSON.stringify(input), headers: { origin, "content-type": "application/json" },
}), config);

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
