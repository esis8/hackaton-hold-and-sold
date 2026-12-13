import { createHash, generateKeyPairSync, sign, verify } from "node:crypto";
import { expect, test, type Page, type Route } from "@playwright/test";
import { createPreprodProxyProvider, HoldAndSold, verifySignedOffer } from "hold-and-sold-off-chain";
import { reservationLedger } from "./reservationLedger";
import { holdAndSoldFixtureV1 } from "hold-and-sold-off-chain/fixture";
import { blake2b } from "@noble/hashes/blake2b";
import { encode } from "cborg";
import {
  core, DEFAULT_V1_COST_MODEL_LIST, DEFAULT_V2_COST_MODEL_LIST, DEFAULT_V3_COST_MODEL_LIST,
  mConStr0, mConStr1, pubKeyAddress, resolveTxHash, scriptAddress, serializeAddressObj, serializeData,
} from "@meshsdk/core";

const policyId = "55".repeat(28);
const settingsAddress = serializeAddressObj(scriptAddress(policyId), 0);
function settingsDatum(fee: number) {
  const terms = mConStr0([mConStr0([fee, "33".repeat(28)])]);
  return serializeData(mConStr0([terms, mConStr1([]), mConStr1([])]));
}
const fixtureBody: string[] = JSON.parse(Buffer.from(holdAndSoldFixtureV1.reservations[0].fragment.slice(5), "base64url").toString("utf8"));
const thumbnail = Buffer.from(fixtureBody[1], "base64url");

async function indexer(page: Page, status = 200, magic = 1, fee = 2_000_000) {
  await page.route("**/api/cardano/preprod/**", async (route) => {
    const url = new URL(route.request().url());
    if (status !== 200) {
      return route.fulfill({ status, json: { status_code: status, message: "provider unavailable" } });
    }
    if (url.pathname.endsWith("/genesis")) return route.fulfill({ json: { network_magic: magic } });
    if (url.pathname.endsWith("/blocks/latest")) return route.fulfill({ json: { time: Math.floor(Date.now() / 1_000) } });
    if (url.pathname.includes("/addresses/" + settingsAddress + "/utxos/")) {
      return route.fulfill({ json: url.searchParams.get("page") === "1" ? [{
        address: settingsAddress, tx_hash: "22".repeat(32), output_index: 0,
        inline_datum: settingsDatum(fee),
        amount: [{ unit: "lovelace", quantity: "2000000" }, { unit: policyId + "73657474696e6773", quantity: "1" }],
      }] : [] });
    }
    return route.fulfill({ status: 404, json: { status_code: 404 } });
  });
}

type WalletOptions = {
  magic?: number;
  reject?: boolean;
  rejectDataRequest?: number;
  networkId?: number;
  cip142?: boolean;
  funded?: boolean;
  submit?: (tx: string) => void;
};

async function injectWallet(page: Page, options: WalletOptions = {}, keys = generateKeyPairSync("ed25519")) {
  const { publicKey, privateKey } = keys;
  const keyBytes = publicKey.export({ format: "der", type: "spki" }).subarray(-32);
  const hash = Buffer.from(blake2b(keyBytes, { dkLen: 28 })).toString("hex");
  const addressHex = "60" + hash;
  const address = serializeAddressObj(pubKeyAddress(hash), 0);
  const utxoHash = "b1".repeat(32);
  const encodeUtxo = (index: number, amount: number) => Buffer.from(encode([
    [Buffer.from(utxoHash, "hex"), index],
    [Buffer.from(addressHex, "hex"), amount],
  ])).toString("hex");
  const funded = options.funded ?? options.cip142 !== false;
  const utxos = funded ? [encodeUtxo(0, 50_000_000)] : [];
  if (funded) {
    await page.route("**/api/cardano/preprod/addresses/" + address + "/utxos?*", (route) => route.fulfill({ json: [{
      tx_hash: utxoHash, output_index: 0, address, amount: [{ unit: "lovelace", quantity: "50000000" }],
    }] }));
  }
  await page.exposeFunction("testSignOffer", (hex: string, payloadHex: string) => {
    if (hex !== addressHex) throw new Error("Wrong payment address");
    const header = encode(new Map<string | number, number | Uint8Array>([[1, -8], ["address", Buffer.from(hex, "hex")]]));
    const payload = Buffer.from(payloadHex, "hex");
    const sig = sign(null, encode(["Signature1", header, new Uint8Array(), payload]), privateKey);
    const key = new Map<number, number | Uint8Array>([[1, 1], [3, -8], [-1, 6], [-2, keyBytes]]);
    return {
      signature: Buffer.from(encode([header, new Map(), payload, sig])).toString("hex"),
      key: Buffer.from(encode(key)).toString("hex"),
    };
  });
  const { submit, ...browserOptions } = options;
  if (submit) {
    await page.exposeFunction("testSignTx", (tx: string) => {
      const hash = Buffer.from(resolveTxHash(tx), "hex");
      return Buffer.from(encode(new Map([[0, [[keyBytes, sign(null, hash, privateKey)]]]]))).toString("hex");
    });
    await page.exposeFunction("testSubmitTx", (tx: string) => {
      const [witness] = core.deserializeTx(tx).witnessSet().vkeys()?.values() ?? [];
      if (!witness || witness.vkey() !== keyBytes.toString("hex") ||
        !verify(null, Buffer.from(resolveTxHash(tx), "hex"), publicKey, Buffer.from(witness.signature(), "hex"))) {
        throw new Error("The transaction did not preserve the wallet signature");
      }
      submit(tx);
    });
  }
  await page.addInitScript(({ addressHex, options, utxos }) => {
    const local = window as unknown as {
      cardano: unknown;
      changeAccount: boolean;
      rejectTransaction: boolean;
      signatureRequests: number;
      testSignTx(tx: string): Promise<string>;
      testSubmitTx(tx: string): Promise<void>;
      testSignOffer(hex: string, payload: string): Promise<unknown>;
    };
    local.changeAccount = false;
    local.rejectTransaction = true;
    local.signatureRequests = 0;
    local.cardano = {
      test: {
        name: "Test CIP-30 wallet",
        supportedExtensions: options.cip142 === false ? [] : [{ cip: 142 }],
        isEnabled: async () => true,
        enable: async () => ({
          getNetworkId: async () => options.networkId ?? 0,
          getChangeAddress: async () => local.changeAccount ? "60" + "34".repeat(28) : addressHex,
          getUtxos: async () => utxos,
          signTx: async (tx: string) => {
            local.signatureRequests++;
            if (local.rejectTransaction) throw { code: 2 };
            return local.testSignTx(tx);
          },
          submitTx: async (tx: string) => {
            await local.testSubmitTx(tx);
            throw { code: 2 };
          },
          cip142: options.cip142 === false ? undefined : { getNetworkMagic: async () => options.magic ?? 1 },
          signData: async (hex: string, payload: string) => {
            local.signatureRequests++;
            if (options.reject || options.rejectDataRequest === local.signatureRequests) throw { code: 3 };
            return local.testSignOffer(hex, payload);
          },
        }),
      },
    };
  }, { addressHex, options: browserOptions, utxos });
  return address;
}

async function connect(page: Page) {
  await page.getByRole("button", { name: "Connect wallet", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Test CIP-30 wallet" }).click();
}

async function completeDraft(page: Page) {
  await page.getByLabel("Title").fill("Film camera");
  await page.getByLabel("Price in tADA").fill("30");
  await page.getByLabel("Item photo").setInputFiles({ name: "mini.webp", mimeType: "image/webp", buffer: thumbnail });
  await expect(page.getByRole("img")).toBeVisible();
  await page.getByRole("button", { name: "Sign and create link" }).click();
}

async function closeUnlisted(page: Page) {
  const ready = page.getByRole("dialog", { name: "Your offer link is ready" });
  await expect(ready).toContainText("Unlisted");
  await expect(ready.getByLabel("Offer link")).toHaveValue(/\/offer#hs1=/);
  await ready.getByRole("button", { name: "Close", exact: true }).click();
}

async function changeAccount(page: Page) {
  await page.evaluate(() => {
    (window as unknown as { changeAccount: boolean }).changeAccount = true;
    window.dispatchEvent(new Event("focus"));
  });
}

async function signatureRequests(page: Page) {
  return page.evaluate(() => (window as unknown as { signatureRequests: number }).signatureRequests);
}

test("connects and detects account changes before Settings is configured", async ({ page }) => {
  test.setTimeout(60_000);
  await indexer(page);
  const address = await injectWallet(page, { cip142: false, funded: true });
  const requests: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/api/cardano/")) requests.push(request.url());
  });
  await page.goto("http://127.0.0.1:4183/sell");
  const setup = page.getByRole("alert").filter({ hasText: "Preprod Settings is not configured" });
  await expect(setup).toBeVisible();
  await page.getByRole("button", { name: "Check fee" }).click();
  await expect(setup).not.toContainText(/new (offer|link)|ask the seller/i);
  await connect(page);
  await expect(page.getByText(address, { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign and create link" })).toBeDisabled();
  await page.getByRole("checkbox", { name: /I selected Preprod/ }).check();
  expect(requests).toHaveLength(0);
  await page.getByRole("banner").getByRole("button", { name: /^Connected wallet test/ }).click();
  await page.getByRole("button", { name: "Check Preprod funds" }).click();
  const result = page.getByRole("dialog").getByRole("status");
  await expect(result).toContainText("Verified unspent output");
  await expect(result).toContainText("50 tADA");
  await page.getByRole("button", { name: "Close" }).click();
  await changeAccount(page);
  const notice = page.getByRole("region", { name: "Wallet connection" });
  await expect(notice.getByRole("alert")).toContainText(/address changed/i);
  await expect(page.getByText(address, { exact: true })).toHaveCount(0);
  await notice.getByRole("button", { name: "Reconnect" }).click();
  await expect(notice).toHaveCount(0);
  await page.getByRole("dialog").getByRole("button", { name: "Test CIP-30 wallet" }).click();
  await expect(page.getByRole("checkbox", { name: /I selected Preprod/ })).not.toBeChecked();
  expect(await signatureRequests(page)).toBe(0);
});

test("an inactive Settings instance does not tell the seller to replace a link", async ({ page }) => {
  await indexer(page);
  await page.route("**/addresses/**/utxos/**", (route) => route.fulfill({ json: [] }));
  await page.goto("/sell");
  await expect(page.getByRole("alert")).toContainText("No active Settings");
  await expect(page.getByRole("alert")).not.toContainText(/ask the seller/i);
});

test("verifies a signature offline and shows the terms only after checking availability", async ({ page, browser }) => {
  await indexer(page);
  const address = await injectWallet(page);
  await page.goto("/sell");
  await connect(page);
  await completeDraft(page);
  await closeUnlisted(page);
  const link = await page.getByLabel("Signed offer link").inputValue();
  const reader = await browser.newContext();
  await reader.route("**/api/cardano/preprod/**", (route) => route.abort());
  const offer = await reader.newPage();
  await injectWallet(offer);
  await offer.goto(link);
  await expect(offer.getByRole("heading", { name: "Availability unknown" })).toBeVisible();
  await expect(offer.getByRole("alert")).toContainText("Offer signature verified");
  await expect(offer.getByRole("button", { name: "Prepare reservation" })).toHaveCount(0);
  await indexer(offer);
  await offer.getByRole("button", { name: "Refresh availability" }).click();
  await expect(offer.locator(".offer-image .badge")).toHaveText("Available");
  await expect(offer.getByText(address, { exact: true })).toHaveCount(0);
  await expect(offer.getByText("30 tADA", { exact: true })).toHaveCount(0);
  await expect(offer.getByRole("button", { name: "Review terms" })).toHaveCount(0);
  await connect(offer);
  await offer.getByRole("button", { name: "Review terms" }).click();
  await expect(offer.getByRole("heading", { name: "Film camera" })).toBeVisible();
  await expect(offer.getByText(address, { exact: true })).toBeVisible();
  await expect(offer.getByText("30 tADA", { exact: true })).toBeVisible();
  await expect(offer.getByText("2 tADA", { exact: true })).toBeVisible();
  await expect(offer.getByText("28 tADA", { exact: true })).toBeVisible();
  await offer.getByRole("banner").getByRole("button", { name: /^Connected wallet test/ }).click();
  await offer.getByRole("button", { name: "Disconnect", exact: true }).click();
  await offer.getByRole("region", { name: "Wallet connection" }).getByRole("button", { name: "Close" }).click();
  await expect(offer).toHaveURL(new URL("/", link).href);
  await expect(offer.getByRole("heading", { name: "Marketplace", exact: true })).toBeVisible();
  await expect(offer.getByText(address, { exact: true })).toHaveCount(0);
  await offer.goto(link);
  await expect(offer.locator(".offer-image .badge")).toHaveText("Available");
  await expect(offer.getByText(address, { exact: true })).toHaveCount(0);
  await reader.close();
});

test("shows signed offers to guests and relates only published items to a seller", async ({ page, browser }) => {
  test.setTimeout(90_000);
  await indexer(page);
  const sellerAddress = await injectWallet(page);
  await page.route("**/api/marketplace*", route => route.fulfill({ json: { listings: [], profiles: [] } }));
  await page.goto("/sell");
  await connect(page);
  await completeDraft(page);
  await closeUnlisted(page);
  const input = page.getByLabel("Signed offer link");
  const link = await input.inputValue();
  await page.getByLabel("Title").fill("Second item");
  await page.getByRole("button", { name: "Sign and create link" }).click();
  await closeUnlisted(page);
  const second = await input.inputValue();
  const guest = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await indexer(guest);
    const profile = { sellerAddress, username: "seller.test", displayName: "Morgan", createdAtMs: Date.now(), showListings: true };
    let published = false;
    let photos = 0;
    await guest.route("**/api/marketplace*", route => {
      if (route.request().method() === "POST") {
        photos++;
        return route.fulfill({ status: 404 });
      }
      const listings = (published ? [link, second] : [second]).map(url => ({
        sellerAddress, fragment: new URL(url).hash, status: "available", publishedAtMs: Date.now(),
      }));
      return route.fulfill({ json: { listings, profiles: [profile] } });
    });
    await guest.goto(link);
    await expect(guest.locator(".offer-image .badge")).toHaveText("Available");
    await expect(guest.getByRole("heading", { name: "Film camera" })).toBeVisible();
    await expect(guest.locator(".offer-price")).toHaveText("30.00 tADA");
    await expect(guest.getByRole("button", { name: "Connect wallet to review" })).toBeVisible();
    await expect(guest.getByRole("button", { name: "Prepare reservation" })).toHaveCount(0);
    await expect(guest.locator(".offer-info .skeleton")).toHaveCount(0);
    await expect(guest.locator(".offer-seller, .offer-more")).toHaveCount(0);
    await expect(guest.getByText(sellerAddress, { exact: true })).toHaveCount(0);
    published = true;
    await guest.reload();
    await expect(guest.locator(".offer-seller")).toHaveAttribute("href", "/@seller.test");
    const publicOffer = await verifySignedOffer(new URL(second).hash, { network: "preprod", settingsPolicyId: policyId });
    await expect(guest.locator(".offer-more .listing-link")).toHaveAttribute("href", "/o/" + publicOffer.offerId.slice(0, 32));
    await expect(guest.getByRole("button", { name: "Share offer" })).toBeVisible();
    expect(photos).toBe(0);
    await guest.getByRole("button", { name: "Enlarge photo" }).click();
    await expect.poll(() => photos).toBe(1);
    await guest.keyboard.press("Escape");
    for (const width of [1440, 768, 390, 320]) {
      await guest.setViewportSize({ width, height: 844 });
      expect(await guest.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await expect(guest.locator(".offer-actions")).toHaveCSS("position", width < 700 ? "fixed" : "static");
    }
    await guest.getByRole("button", { name: "Refresh availability" }).click();
    await expect(guest.locator(".offer-checked")).toHaveAttribute("aria-busy", "false");
    await expect(guest.locator(".offer-image .badge")).toHaveText("Available");
    expect(photos).toBe(1);
    await guest.getByRole("button", { name: "Connect wallet to review" }).click();
    await expect(guest.getByRole("dialog", { name: "Connect your wallet" })).toBeVisible();
  } finally {
    await guest.close();
  }
});

test("carries the active 5 tADA fee from the listing preview into the signed offer", async ({ page, browser }) => {
  await indexer(page, 200, 1, 5_000_000);
  await injectWallet(page);
  await page.goto("/sell");
  await connect(page);
  await completeDraft(page);
  await closeUnlisted(page);
  const link = await page.getByLabel("Signed offer link").inputValue();
  const reader = await browser.newContext();
  try {
    const other = await reader.newPage();
    await indexer(other);
    await injectWallet(other);
    await other.goto(link);
    await connect(other);
    await other.getByRole("button", { name: "Review terms" }).click();
    await expect(other.getByText("Offer signature verified")).toBeVisible();
    for (const view of [page, other]) {
      await expect(view.getByText("Seller fee", { exact: true }).locator("..").locator("dd")).toHaveText("5 tADA");
      await expect(view.getByText("Seller receives", { exact: true }).locator("..").locator("dd")).toHaveText("25 tADA");
    }
  } finally {
    await reader.close();
  }
});

test("asks the buyer for a new offer if the signed fee changed", async ({ page }) => {
  await indexer(page);
  await injectWallet(page);
  await page.goto("/sell");
  await connect(page);
  await completeDraft(page);
  await closeUnlisted(page);
  const link = await page.getByLabel("Signed offer link").inputValue();
  await page.route("**/addresses/" + settingsAddress + "/utxos/**", (route) => route.fulfill({ json: [{
    address: settingsAddress, tx_hash: "31".repeat(32), output_index: 0,
    inline_datum: settingsDatum(3_000_000),
    amount: [{ unit: "lovelace", quantity: "2000000" }, { unit: policyId + "73657474696e6773", quantity: "1" }],
  }] }));
  await page.goto(link);
  await expect(page.getByRole("banner").getByRole("button", { name: /^Connected wallet test/ })).toBeVisible();
  await page.getByRole("button", { name: "Prepare reservation" }).click();
  await expect(page.getByRole("alert")).toContainText("ask the seller for a new link");
  expect(await signatureRequests(page)).toBe(0);
});

test("rejects a wallet output whose amount differs from the Preprod index", async ({ page }) => {
  await indexer(page);
  const address = await injectWallet(page);
  await page.route("**/addresses/" + address + "/utxos?*", (route) => route.fulfill({ json: [{
    tx_hash: "b1".repeat(32), output_index: 0, address, amount: [{ unit: "lovelace", quantity: "1" }],
  }] }));
  await page.goto("/sell");
  await connect(page);
  await completeDraft(page);
  await expect(page.getByRole("alert")).toContainText("No matching UTxOs");
  expect(await signatureRequests(page)).toBe(0);
});

test("explains why the CIP-8 signature was rejected", async ({ page }) => {
  await indexer(page);
  await injectWallet(page, { reject: true });
  await page.goto("/sell");
  await connect(page);
  await completeDraft(page);
  await expect(page.getByRole("alert")).toContainText("rejected the offer signature");
  await expect(page.getByLabel("Signed offer link")).toHaveCount(0);
});

for (const options of [{ magic: 2 }, { networkId: 1 }]) {
  test("blocks connections with network identifier " + (options.networkId ?? options.magic), async ({ page }) => {
    await indexer(page);
    await injectWallet(page, options);
    await page.goto("/sell");
    await connect(page);
    await expect(page.getByRole("dialog").getByRole("alert")).toContainText(/Preprod|testnet/);
    await expect(page.getByLabel("Signed offer link")).toHaveCount(0);
  });
}

test("detects an account change before signing", async ({ page }) => {
  await indexer(page);
  await injectWallet(page);
  await page.goto("/sell");
  await connect(page);
  await expect(page.getByText("Payment address", { exact: true })).toBeVisible();
  await page.evaluate(() => { (window as unknown as { changeAccount: boolean }).changeAccount = true; });
  await completeDraft(page);
  await expect(page.getByRole("region", { name: "Wallet connection" }).getByRole("alert")).toContainText(/changed/i);
  await page.keyboard.press("Escape");
  await expect(page.getByText(/address changed/i)).toHaveCount(0);
  await expect(page.getByLabel("Signed offer link")).toHaveCount(0);
});

test("checks the account again after the last provider call and before signData", async ({ page }) => {
  await indexer(page);
  await injectWallet(page);
  await page.route("**/api/cardano/preprod/blocks/latest", async (route) => {
    await page.evaluate(() => { (window as unknown as { changeAccount: boolean }).changeAccount = true; });
    await route.fallback();
  });
  await page.goto("/sell");
  await connect(page);
  await completeDraft(page);
  await expect(page.getByRole("region", { name: "Wallet connection" }).getByRole("alert")).toContainText(/changed/i);
  await page.keyboard.press("Escape");
  await expect(page.getByText(/address changed/i)).toHaveCount(0);
  expect(await signatureRequests(page)).toBe(0);
});

test("distinguishes a provider outage from a spent output", async ({ page }) => {
  await indexer(page, 503);
  await page.goto("/reservation#hsr1=preprod:" + "aa".repeat(32) + "%230");
  await expect(page.getByRole("alert")).toContainText("Could not verify the Preprod provider");
  await expect(page.getByText("Output spent", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Refresh status" })).toBeEnabled();
});

test("a wallet without CIP-142 requires network confirmation and an indexed output", async ({ page }) => {
  await indexer(page);
  await injectWallet(page, { cip142: false });
  await page.goto("/sell");
  await connect(page);
  await completeDraft(page);
  await expect(page.getByRole("alert").last()).toContainText("selected Preprod");
  await page.getByRole("checkbox", { name: /I selected Preprod/ }).check();
  await page.getByRole("button", { name: "Sign and create link" }).click();
  await expect(page.getByRole("alert").last()).toContainText("Fund your wallet");
  await expect(page.getByLabel("Signed offer link")).toHaveCount(0);
});


test("checks a wallet UTxO against the Preprod indexer without CIP-142", async ({ page }) => {
  await indexer(page);
  await injectWallet(page, { cip142: false, funded: true });
  await page.goto("/sell");
  await connect(page);
  await page.getByRole("checkbox", { name: /I selected Preprod/ }).check();
  await completeDraft(page);
  await closeUnlisted(page);
  await expect(page.getByLabel("Signed offer link")).toBeVisible();
});

test("distinguishes unreadable history from an empty wallet and permits a manual retry", async ({ page }) => {
  await indexer(page);
  await injectWallet(page);
  let error = true;
  await page.route("**/transactions?*", route => error
    ? route.fulfill({ status: 503, json: { status_code: 503 } })
    : route.fulfill({ json: [] }));
  await page.goto("/reservation");
  await connect(page);
  const history = page.getByRole("region", { name: "Your reservations" });
  await expect(history.getByRole("alert")).toBeVisible();
  await expect(history.getByText("No sales for this wallet.")).toHaveCount(0);
  error = false;
  await history.getByRole("button", { name: "Refresh history" }).click();
  await expect(history.getByText("No purchases for this wallet.")).toBeVisible();
  await expect(history.getByText("No sales for this wallet.")).toBeVisible();
  expect(await signatureRequests(page)).toBe(0);
});

test("the local proxy rejects external origins, submissions and arbitrary paths", async ({ request }) => {
  const prefix = "/api/cardano/preprod";
  const contract = new HoldAndSold({
    provider: createPreprodProxyProvider(), network: "preprod", clock: "preprod",
    settings: { policyId, tokenName: "73657474696e6773", address: settingsAddress },
  });
  const history = prefix + "/addresses/" + contract.address + "/transactions";
  expect((await request.get(history + "?count=100&page=1&order=asc")).status()).toBe(503);
  expect((await request.get(history + "?count=100&page=0&order=asc")).status()).toBe(400);
  expect((await request.get(history + "?page=1&page=2")).status()).toBe(400);
  expect((await request.post(history)).status()).toBe(404);
  expect((await request.get(prefix + "/addresses/" + holdAndSoldFixtureV1.wallets.seller + "/transactions")).status()).toBe(404);
  expect((await request.get(prefix + "/genesis", { headers: { origin: "https://example.org" } })).status()).toBe(403);
  expect((await request.get(prefix + "/genesis", { headers: { origin: "http://127.0.0.1:4173" } })).status()).toBe(403);
  expect((await request.post(prefix + "/tx/submit", { data: "synthetic" })).status()).toBe(404);
  expect((await request.get(prefix + "/blocks/latest?origin=other")).status()).toBe(400);
  expect((await request.get(prefix + "/genesis")).status()).toBe(503);
});


async function checkReservationReload(page: Page, receipt: boolean) {
  const selectors = receipt ? ".receipt-layout > section, footer" : ".wallet-history, .lookup:not(.wallet-history), footer";
  const positions = async () => {
    await page.evaluate(() => document.fonts.ready);
    return page.locator(selectors).evaluateAll(nodes => nodes.map(node => {
      const box = node.getBoundingClientRect();
      return [box.left, box.top + scrollY, box.width, box.height].map(Math.round);
    }));
  };
  const ready = page.getByRole("button", { name: receipt ? "Refresh status" : "Refresh history" });
  await expect(ready).toBeEnabled();
  const before = await positions();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const delay = async (route: Route) => { await gate; await route.fallback(); };
  const pattern = "**/api/cardano/preprod/**";
  await page.route(pattern, delay);
  try {
    await page.reload();
    await expect(page.locator(receipt ? ".waiting-receipt" : ".waiting-item")).toHaveCount(1);
    await expect(page.locator(".wallet-address")).toBeVisible();
    await expect(page.getByLabel("Verified receipt link")).toHaveCount(0);
    await expect(page.getByText("Film camera", { exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "View receipt" })).toHaveCount(0);
    expect(await positions()).toEqual(before);
  } finally {
    release();
    await page.unroute(pattern, delay);
  }
  await expect(ready).toBeEnabled();
  expect(await positions()).toEqual(before);
}

test("builds and signs a reservation and reconciles an uncertain submission after reload without resubmitting", async ({ page, browser }) => {
  test.setTimeout(150_000);
  await indexer(page);
  await injectWallet(page);
  await page.goto("/sell");
  await connect(page);
  await completeDraft(page);
  await closeUnlisted(page);
  const link = await page.getByLabel("Signed offer link").inputValue();

  const profile = await browser.newContext();
  const buyer = await profile.newPage();
  const submissions: string[] = [];
  let indexed = false;
  await indexer(buyer);
  await injectWallet(buyer, { funded: true, submit: (tx) => submissions.push(tx) });
  const ledger = async (route: Route) => {
    const path = new URL(route.request().url()).pathname.slice("/api/cardano/preprod/".length);
    if (path === "epochs/latest/parameters") {
      return route.fulfill({ json: { cost_models_raw: {
        PlutusV1: DEFAULT_V1_COST_MODEL_LIST,
        PlutusV2: DEFAULT_V2_COST_MODEL_LIST,
        PlutusV3: DEFAULT_V3_COST_MODEL_LIST,
      } } });
    }
    const submitted = submissions[0];
    if (indexed && submitted) {
      const hash = resolveTxHash(submitted);
      const outputs = core.getTransactionOutputs(submitted).map(({ input, output }) => ({
        tx_hash: input.txHash, output_index: input.outputIndex, address: output.address,
        amount: output.amount, inline_datum: output.plutusData, data_hash: output.dataHash,
      }));
      if (path === "txs/" + hash) {
        return route.fulfill({ json: { hash, block: "dc".repeat(32), valid_contract: true } });
      }
      if (path === "txs/" + hash + "/utxos") return route.fulfill({ json: { inputs: [], outputs } });
      if (path.endsWith("/transactions")) return route.fulfill({ json: [{
        tx_hash: hash, block_time: Math.floor(Date.now() / 1000),
      }] });
      const live = outputs.find(({ address, amount }) => address.startsWith("addr_test1w") &&
        (path === "addresses/" + address + "/utxos" ||
          amount.some(({ unit }) => path === "addresses/" + address + "/utxos/" + unit)));
      if (live) return route.fulfill({ json: [live] });
    }
    return route.fallback();
  };
  await buyer.route("**/api/cardano/preprod/**", ledger);
  await page.route("**/api/cardano/preprod/**", ledger);
  try {
    await buyer.goto(link);
    await connect(buyer);
    await buyer.getByRole("button", { name: "Review terms" }).click();
    await buyer.getByRole("button", { name: "Prepare reservation" }).click();
    await buyer.getByRole("button", { name: "Sign to reserve" }).click();
    const rejected = buyer.getByRole("dialog", { name: "Transaction issue" });
    await expect(rejected.getByRole("alert")).toContainText("rejected the transaction signature");
    await rejected.getByRole("button", { name: "Close" }).click();
    expect(submissions).toHaveLength(0);

    await buyer.evaluate(() => { (window as unknown as { rejectTransaction: boolean }).rejectTransaction = false; });
    await buyer.getByRole("button", { name: "Prepare reservation" }).click();
    await buyer.getByRole("button", { name: "Sign to reserve" }).click();
    await expect(buyer.getByText("Submission status unknown", { exact: true })).toBeVisible();
    await expect(buyer.getByText(/provider has not confirmed the transaction/i)).toBeVisible();
    expect(submissions).toHaveLength(1);
    const transaction = core.deserializeTx(submissions[0]);
    const body = transaction.toCore().body;
    expect(body.inputs).toHaveLength(1);
    expect(body.collaterals).toEqual(body.inputs);
    expect(body.totalCollateral).toBeGreaterThan(0n);
    expect(body.collateralReturn!.value.coins + body.totalCollateral!).toBe(50_000_000n);
    const redeemers = transaction.witnessSet().redeemers()?.values() ?? [];
    expect(redeemers).toHaveLength(1);
    expect(redeemers[0].exUnits().mem()).toBeGreaterThan(0n);
    expect(redeemers[0].exUnits().steps()).toBeGreaterThan(0n);

    await buyer.reload();
    await expect(buyer.getByText("Submission status unknown", { exact: true })).toBeVisible();
    await buyer.getByRole("banner").getByRole("button", { name: /^Connected wallet test/ }).click();
    await buyer.getByRole("button", { name: "Disconnect", exact: true }).click();
    await buyer.getByRole("region", { name: "Wallet connection" }).getByRole("button", { name: "Close" }).click();
    await expect(buyer.getByRole("region", { name: "Pending transaction" })).toHaveCount(0);
    await expect(buyer.getByText(resolveTxHash(submissions[0]), { exact: true })).toHaveCount(0);
    await expect(buyer.getByText(/previous submission is being checked/i)).toBeVisible();
    await connect(buyer);
    await expect(buyer.getByText("Submission status unknown", { exact: true })).toBeVisible();
    expect(submissions).toHaveLength(1);
    indexed = true;
    await buyer.getByRole("button", { name: "Check confirmation" }).click();
    await expect(buyer.getByText("Reservation confirmed", { exact: true })).toBeVisible();
    expect(submissions).toHaveLength(1);

    const receipt = await buyer.getByLabel("Verified receipt link").inputValue();
    expect(receipt).toContain(resolveTxHash(submissions[0]));
    await page.goto("/reservation");
    const sales = page.getByRole("region", { name: "Sales", exact: true });
    await expect(sales.getByText("Film camera", { exact: true })).toBeVisible();
    await expect(sales.getByText("Reservation confirmed")).toBeVisible();
    await expect(page.getByText("No purchases for this wallet.")).toBeVisible();
    await checkReservationReload(page, false);
    await sales.getByRole("button", { name: "View receipt" }).click();
    await expect(page.getByLabel("Verified receipt link")).toHaveValue(receipt);
    await checkReservationReload(page, true);
    await expect(page.getByLabel("Verified receipt link")).toHaveValue(receipt);
    await buyer.goto(new URL("/reservation", link).href);
    const purchases = buyer.getByRole("region", { name: "Purchases", exact: true });
    await expect(purchases.getByText("Film camera", { exact: true })).toBeVisible();
    await purchases.getByRole("button", { name: "View receipt" }).click();
    await expect(buyer.getByLabel("Verified receipt link")).toHaveValue(receipt);
    await changeAccount(buyer);
    await buyer.getByRole("region", { name: "Wallet connection" }).getByRole("button", { name: "Close" }).click();
    await expect(buyer.getByRole("heading", { name: "Reserved" })).toBeVisible();
    expect(await buyer.evaluate(() => Object.keys(sessionStorage).filter(key => key.endsWith("-layout")))).toEqual([]);
    await connect(buyer);
    await expect(buyer.getByText(/Only the buyer and seller/)).toBeVisible();
    await expect(buyer.getByLabel("Verified receipt link")).toHaveCount(0);
    await expect(buyer.getByText(/30 tADA/)).toHaveCount(0);
    await expect(buyer.getByRole("button", { name: /Prepare (payment release|refund)/ })).toHaveCount(0);
    await buyer.goto(link);
    await expect(buyer.locator(".offer-image .badge")).toHaveText("Reserved");
    await expect(buyer.getByRole("heading", { name: "Film camera" })).toBeVisible();
    await expect(buyer.locator(".offer-price, .offer-address, .offer-seller")).toHaveCount(0);
    await expect(buyer.locator(".offer-info")).not.toContainText(/tADA|addr_test|Seller fee/);
    await expect(buyer.getByRole("button", { name: "Review terms" })).toHaveCount(0);
    expect(await signatureRequests(buyer)).toBe(0);
    expect(submissions).toHaveLength(1);
  } finally {
    await profile.close();
  }
});

test("keeps the search controls in place and accepts input while the marketplace is loading", async ({ page }) => {
  let release!: () => void;
  const response = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/marketplace*", async route => {
    await response;
    await route.fulfill({ json: { profiles: [], listings: [] } });
  });
  await page.goto("/");
  const search = page.getByRole("searchbox");
  await expect(page.locator(".loading-cards")).toBeVisible();
  await expect(page.getByText("No listings yet")).toHaveCount(0);
  await search.fill("camera");
  await page.evaluate(() => document.fonts.ready);
  const positions = () => page.locator(".market-tools, .filter-bar, .market-results").evaluateAll(nodes =>
    nodes.map(el => el.getBoundingClientRect().top));
  const before = await positions();
  release();
  await expect(page.getByText("No listings yet")).toBeVisible();
  await expect(search).toHaveValue("camera");
  await expect(search).toBeFocused();
  expect(await positions()).toEqual(before);
});

test("keeps the search field and filters aligned across focus and long selections", async ({ page }) => {
  await page.route("**/api/marketplace*", route => route.fulfill({ json: { profiles: [], listings: [] } }));
  await page.goto("/");
  const search = page.getByRole("searchbox");
  const sort = page.getByRole("combobox", { name: "Sort by" });
  await expect(search).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  const bounds = () => page.locator(".market-tools input, .desktop-choices select").evaluateAll(controls =>
    controls.map(control => control.getBoundingClientRect().toJSON()));
  const initial = await bounds();
  await search.focus();
  await expect(search).toHaveCSS("outline-style", "none");
  await expect(search).toHaveCSS("border-color", "rgb(0, 107, 209)");
  expect(await bounds()).toEqual(initial);
  await sort.selectOption({ label: "Price: high to low" });
  await expect(sort).toHaveValue("Price: high to low");
  expect(await bounds()).toEqual(initial);
});

test("keeps the seller controls still during profile loading and repeated visibility changes", async ({ page }) => {
  await indexer(page);
  const sellerAddress = await injectWallet(page);
  const profile = { sellerAddress, username: "seller.test", displayName: "Morgan", createdAtMs: Date.now(), showListings: true };
  let release!: () => void;
  const response = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/marketplace*", async route => {
    await response;
    await route.fulfill({ json: { profiles: [profile], listings: [] } });
  });
  await page.goto("/sell");
  await connect(page);
  await expect(page.locator(".visibility .skeleton").first()).toBeVisible();
  await expect(page.getByText(sellerAddress, { exact: true })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  const positions = () => page.locator(".visibility, .payout, button[type=submit]").evaluateAll(nodes =>
    nodes.map(el => el.getBoundingClientRect().top + scrollY));
  const loading = await positions();
  release();
  const toggle = page.getByRole("switch");
  await expect(toggle).toBeVisible();
  await expect(page.locator(".wallet-avatar .avatar")).toHaveText("M");
  expect(await positions()).toEqual(loading);
  for (const width of [1280, 768, 382, 320]) {
    await page.setViewportSize({ width, height: 820 });
    const before = await positions();
    await toggle.check();
    await expect(page.getByRole("button", { name: "Sign and publish listing" })).toBeVisible();
    expect(await positions()).toEqual(before);
    await page.locator(".toggle > span").click({ clickCount: 3 });
    await expect(toggle).not.toBeChecked();
    expect(await page.evaluate(() => window.getSelection()?.toString())).toBe("");
    expect(await positions()).toEqual(before);
  }
  await page.emulateMedia({ reducedMotion: "reduce" });
  await toggle.press("Space");
  await expect(toggle).toBeChecked();
  expect(await toggle.evaluate(el => getComputedStyle(el, "::after").transitionDuration)).toBe("0s");
  expect(await signatureRequests(page)).toBe(0);
});

test("reuses one verified profile image for the connected wallet, editor and preview", async ({ page }) => {
  const sellerAddress = await injectWallet(page);
  const photoRef = createHash("sha256").update(thumbnail).digest("hex") + ".webp";
  const profile = { sellerAddress, username: "camera.store", displayName: "Kim", createdAtMs: Date.now(), showListings: true, photoRef };
  let catalog = 0;
  let images = 0;
  await page.route("**/api/marketplace*", route => {
    if (route.request().method() === "POST") {
      images++;
      expect(route.request().postDataJSON()).toEqual({ sellerAddress, photoRef });
      return route.fulfill({ body: thumbnail, contentType: "image/webp", headers: { "X-Photo-Ref": photoRef } });
    }
    catalog++;
    return route.fulfill({ json: { profiles: [profile], listings: [] } });
  });
  await page.goto("/profile");
  await connect(page);
  await expect(page.locator(".avatar img")).toHaveCount(3);
  await page.getByLabel("Display name").fill("Unsaved name");
  expect(catalog).toBe(1);
  expect(images).toBe(1);
  await changeAccount(page);
  await expect(page.locator(".wallet-avatar, .avatar img")).toHaveCount(0);
  expect(await signatureRequests(page)).toBe(0);
});

test("opens the marketplace on mobile, uses the filters and recovers from a read failure", async ({ page }) => {
  let unavailable = true;
  await page.route("**/api/marketplace*", route => unavailable
    ? route.fulfill({ status: 503, json: { message: "Try again shortly." } })
    : route.fulfill({ json: { profiles: [], listings: [] } }));
  await page.setViewportSize({ width: 320, height: 740 });
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Marketplace unavailable" })).toBeVisible();
  unavailable = false;
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByText("No listings yet")).toBeVisible();
  const open = page.getByRole("button", { name: "Filter and sort" });
  await open.focus();
  await page.keyboard.press("Enter");
  await page.getByRole("combobox", { name: "Price in tADA" }).selectOption({ label: "Under 25" });
  await page.keyboard.press("Escape");
  await expect(open).toBeFocused();
  await expect(open).toHaveAttribute("data-active", "true");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("requires explicit publication consent and retains an unlisted link if listing publication fails", async ({ page }) => {
  await indexer(page, 200, 1, 5_000_000);
  const sellerAddress = await injectWallet(page);
  const profile = { sellerAddress, username: "seller.test", displayName: "Seller", createdAtMs: Date.now(), showListings: true };
  let requests = 0;
  await page.route("**/api/marketplace*", route => {
    if (route.request().method() === "POST") {
      requests++;
      expect(route.request().postDataJSON()).toMatchObject({ sellerAddress, action: "publish", revision: 1 });
      return route.fulfill({ status: 409, json: { message: "Review the profile again." } });
    }
    if (new URL(route.request().url()).searchParams.has("seller")) {
      return route.fulfill({ json: { revision: 1, issuedAtMs: Date.now() } });
    }
    return route.fulfill({ json: { profiles: [profile], listings: [] } });
  });
  await page.goto("/sell");
  await connect(page);
  const consent = page.getByRole("switch");
  await expect(consent).not.toBeChecked();
  await completeDraft(page);
  await closeUnlisted(page);
  const field = page.getByLabel("Signed offer link");
  await expect(field).toHaveValue(/\/offer#hs1=/);
  expect(requests).toBe(0);
  expect(await signatureRequests(page)).toBe(1);
  await page.getByLabel("Title").fill("Second item");
  await consent.check();
  await page.getByRole("button", { name: "Sign and publish listing" }).click();
  const notice = page.getByRole("dialog", { name: "Marketplace" });
  await expect(notice.getByRole("alert")).toContainText("Public listing not confirmed");
  await notice.getByRole("button", { name: "Close" }).click();
  await expect(field).toHaveValue(/\/offer#hs1=/);
  expect(requests).toBe(1);
  expect(await signatureRequests(page)).toBe(3);
  await page.getByLabel("Title").fill("Third item");
  await expect(consent).not.toBeChecked();
});

test("optimizes an unlisted photo locally and asks separately before upload", async ({ page }) => {
  await indexer(page, 200, 1, 5_000_000);
  await injectWallet(page);
  const uploads: { action: string; file: { mime: string; data: string }; fragment: string }[] = [];
  await page.route("**/api/marketplace*", route => {
    if (route.request().method() === "POST") {
      if (route.request().postDataJSON().action === "save-link") return route.fulfill({ json: { saved: true } });
      uploads.push(route.request().postDataJSON());
      return route.fulfill({ status: 503, json: { message: "Photo storage unavailable." } });
    }
    if (new URL(route.request().url()).searchParams.has("clock")) {
      return route.fulfill({ json: { revision: 0, issuedAtMs: Date.now() } });
    }
    return route.fulfill({ json: { profiles: [], listings: [] } });
  });
  await page.goto("/sell");
  await connect(page);
  await page.getByLabel("Title").fill("Framed print");
  await page.getByLabel("Price in tADA").fill("30");
  const source = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 1800;
    canvas.height = 900;
    const context = canvas.getContext("2d")!;
    context.fillStyle = "#154162";
    context.fillRect(0, 0, canvas.width, canvas.height);
    return canvas.toDataURL().split(",")[1];
  });
  await page.getByLabel("Item photo").setInputFiles({ name: "print.png", mimeType: "image/png", buffer: Buffer.from(source, "base64") });
  await expect(page.getByText(/1280 × 640 px.*Local preview/)).toBeVisible();
  expect(uploads).toHaveLength(0);
  await page.getByRole("button", { name: "Sign and create link" }).click();
  await closeUnlisted(page);
  const link = page.getByLabel("Signed offer link");
  const value = await link.inputValue();
  expect(uploads).toHaveLength(0);
  expect(await signatureRequests(page)).toBe(2);
  await page.getByRole("button", { name: "Sign and upload photo" }).click();
  const notice = page.getByRole("dialog", { name: "Unlisted offer" });
  await expect(notice.getByRole("alert")).toContainText("Photo upload not confirmed");
  await notice.getByRole("button", { name: "Close" }).click();
  expect(uploads).toHaveLength(1);
  expect(uploads[0].action).toBe("unlisted");
  expect(uploads[0].fragment).toBe(new URL(value).hash);
  expect(uploads[0].file.mime).toBe("image/webp");
  expect(uploads[0].file.data).not.toBe(source);
  expect(Buffer.from(uploads[0].file.data, "base64").length).toBeLessThanOrEqual(200 * 1024);
  await expect(link).toHaveValue(value);
  expect(await signatureRequests(page)).toBe(3);
});

test("profile publication and edits open one dismissible notice linked to the saved profile", async ({ page }) => {
  await indexer(page);
  const sellerAddress = await injectWallet(page);
  let profile: { sellerAddress: string; username: string; createdAtMs: number } | undefined;
  let writes = 0;
  await page.route("**/api/marketplace*", route => {
    const query = new URL(route.request().url()).searchParams;
    if (route.request().method() === "POST") {
      const { action, data } = route.request().postDataJSON();
      expect(action).toBe(profile ? "edit" : "create");
      profile = { ...data, sellerAddress, createdAtMs: Date.now() };
      writes++;
      return route.fulfill({ status: 201, json: profile });
    }
    if (query.has("username")) return route.fulfill({ json: { available: true } });
    if (query.has("seller")) return route.fulfill({ json: { revision: writes, issuedAtMs: Date.now() } });
    return route.fulfill({ json: { profiles: profile ? [profile] : [], listings: [] } });
  });
  await page.goto("/profile");
  await connect(page);
  await page.getByLabel("Display name").fill("Test seller");
  const notice = page.getByRole("dialog", { name: "Public profile", exact: true });
  for (const [index, username] of ["test.seller", "new.seller"].entries()) {
    await page.getByLabel("Username").fill(username);
    await page.getByRole("button", { name: index ? "Sign and update profile" : "Sign and publish profile" }).click();
    await page.getByRole("button", { name: "Confirm and sign" }).click();
    await expect(notice.getByRole("status")).toHaveText("Profile published.");
    await expect(page.locator("dialog[open]")).toHaveCount(1);
    await expect(page.locator("form .alert")).toHaveCount(0);
    const view = notice.getByRole("link", { name: "View profile" });
    await expect(view).toHaveAttribute("href", "/@" + username);
    if (index === 0) {
      await notice.getByRole("button", { name: "Close" }).click();
      await expect(notice).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Sign and update profile" })).toBeDisabled();
      await page.setViewportSize({ width: 320, height: 640 });
    } else {
      await view.click();
      await expect(page).toHaveURL(/\/@new\.seller$/);
      await expect(page.getByRole("heading", { name: "Test seller" })).toBeVisible();
    }
    expect(writes).toBe(index + 1);
  }
});

const secondParty = serializeAddressObj(pubKeyAddress("47".repeat(28)), 0);
const previousId = "41".repeat(32);

test("relist a historical refund with only its price and keep the new link on reload", async ({ page }) => {
  test.setTimeout(100_000);
  await indexer(page, 200, 1, 5_000_000);
  const seller = await injectWallet(page);
  const ledger = await reservationLedger(page, seller, secondParty, previousId);
  ledger.closedAtSeconds = Date.parse("2026-12-12T22:18:00Z") / 1000;
  await page.route("**/api/marketplace*", route => route.fulfill({ json: { profiles: [], listings: [] } }));
  await page.goto("/reservation");
  await connect(page);
  await page.getByRole("button", { name: "View receipt" }).click();
  const receipt = await page.getByLabel("Verified receipt link").inputValue();
  const relist = page.getByRole("button", { name: "Relist item" });
  await relist.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Relist item" });
  await expect(dialog.getByLabel("Title")).toHaveValue("");
  await expect(dialog.getByLabel("Price in tADA")).toHaveValue("50");
  await expect(dialog.getByLabel("Reservation period")).toHaveValue("");
  await expect(dialog.locator(".summary .facts dd").last()).toHaveText("Choose a period");
  await expect(dialog.getByText("5 tADA", { exact: true })).toBeVisible();
  await dialog.getByLabel("Title").fill("Second chance");
  await dialog.getByLabel("Reservation period").selectOption("5");
  await dialog.getByLabel("Item photo").setInputFiles({ name: "photo.webp", mimeType: "image/webp", buffer: thumbnail });
  await dialog.getByRole("button", { name: "Review new offer" }).click();
  expect(await signatureRequests(page)).toBe(0);
  const sign = dialog.getByRole("button", { name: "Sign and create link" });
  await sign.evaluate((button: HTMLButtonElement) => { button.click(); button.click(); });
  await closeUnlisted(page);
  const link = dialog.getByLabel("Signed offer link");
  await expect(link).toHaveValue(/\/offer#hs1=/);
  const value = await link.inputValue();
  const next = await verifySignedOffer(new URL(value).hash, { network: "preprod", settingsPolicyId: policyId });
  expect(next.offerId).not.toBe(previousId);
  expect(next.terms).toMatchObject({ title: "Second chance", principalLovelace: 50_000_000n, feeLovelace: 5_000_000n,
    reserveDurationMs: 300_000, sellerAddress: seller });
  expect(next.terms.expiresAtMs).toBeGreaterThan(Date.now() + 3_400_000);
  expect(await signatureRequests(page)).toBe(1);
  await page.keyboard.press("Escape");
  await expect(relist).toBeFocused();
  await expect(page.getByLabel("Verified receipt link")).toHaveValue(receipt);
  await page.reload();
  await relist.click();
  await expect(dialog.getByLabel("Current offer link")).toHaveValue(value);
  await expect(dialog.getByRole("button", { name: /Sign/ })).toHaveCount(0);
  await page.keyboard.press("Escape");
  ledger.states.push("reserved");
  await relist.click();
  await expect(dialog.getByText(/another reservation/)).toBeVisible();
  await page.keyboard.press("Escape");
  ledger.states[1] = "released";
  await relist.click();
  await expect(dialog.getByText(/already sold/)).toBeVisible();
  expect(await signatureRequests(page)).toBe(0);
});

test("relist checks the seller again and stops when a second reservation appeared before signing", async ({ page }) => {
  await indexer(page);
  const seller = await injectWallet(page, { reject: true });
  const ledger = await reservationLedger(page, seller, secondParty, previousId);
  ledger.closedAtSeconds = Date.parse("2026-12-12T22:18:00Z") / 1000;
  await page.route("**/api/marketplace*", route => route.fulfill({ json: { profiles: [], listings: [] } }));
  await page.goto(ledger.receipt);
  await connect(page);
  const relist = page.getByRole("button", { name: "Relist item" });
  await relist.click();
  const dialog = page.getByRole("dialog", { name: "Relist item" });
  await dialog.getByLabel("Title").fill("Film camera");
  await dialog.getByLabel("Reservation period").selectOption("15");
  await dialog.getByLabel("Item photo").setInputFiles({ name: "camera.webp", mimeType: "image/webp", buffer: thumbnail });
  await dialog.getByRole("button", { name: "Review new offer" }).click();
  const sign = dialog.getByRole("button", { name: "Sign and create link" });
  await sign.click();
  await expect(dialog.getByRole("alert")).toContainText("rejected");
  await expect(dialog.getByLabel("Signed offer link")).toHaveCount(0);
  ledger.states.push("reserved");
  await sign.click();
  await expect(dialog.getByText(/another reservation/)).toBeVisible();
  expect(await signatureRequests(page)).toBe(1);
  await page.keyboard.press("Escape");
  ledger.states.pop();
  await relist.click();
  await expect(dialog.getByLabel("Price in tADA")).toHaveValue("50");
  await changeAccount(page);
  await expect(dialog).toHaveCount(0);
  await expect(relist).toHaveCount(0);
  await expect(page.getByLabel("Verified receipt link")).toHaveCount(0);
});

test("relist a signed item only after expiry and retry publishing the same new offer", async ({ page }) => {
  test.setTimeout(110_000);
  await indexer(page);
  const sellerAddress = await injectWallet(page);
  const profile = { sellerAddress, username: "shop.test", displayName: "Morgan", showListings: true, createdAtMs: Date.now() };
  let writingOldOffer = true;
  await page.route("**/api/cardano/preprod/blocks/latest", route => writingOldOffer
    ? route.fulfill({ json: { time: Math.floor(Date.now() / 1000) - 7200 } }) : route.fallback());
  const writes: string[] = [];
  let reads = 0;
  await page.route("**/api/marketplace*", route => {
    const query = new URL(route.request().url()).searchParams;
    if (query.has("image")) {
      reads++;
      if (reads === 1) return route.fulfill({ status: 404 });
      const photoRef = createHash("sha256").update(thumbnail).digest("hex") + ".webp";
      expect(route.request().postDataJSON()).toEqual({ capability: expect.any(String) });
      return route.fulfill({ body: thumbnail, contentType: "image/webp", headers: { "X-Photo-Ref": photoRef } });
    }
    if (query.has("seller")) return route.fulfill({ json: { revision: 1, issuedAtMs: Date.now() } });
    if (route.request().method() === "POST") {
      const body = route.request().postDataJSON();
      expect(body).toMatchObject({ sellerAddress, action: "publish", data: { previousOfferId: original.offerId } });
      writes.push(body.fragment);
      return writes.length === 1 ? route.fulfill({ status: 503, json: { message: "Try again." } })
        : route.fulfill({ json: {} });
    }
    return route.fulfill({ json: { profiles: [profile], listings: [] } });
  });
  await page.goto("/sell");
  await connect(page);
  await completeDraft(page);
  await closeUnlisted(page);
  const old = new URL(await page.getByLabel("Signed offer link").inputValue()).hash;
  writingOldOffer = false;
  const original = await verifySignedOffer(old, { network: "preprod", settingsPolicyId: policyId });
  const ledger = await reservationLedger(page, sellerAddress, secondParty, original.offerId, 30_000_000);
  await page.goto(ledger.receipt);
  await page.getByRole("button", { name: "Relist item" }).click();
  const dialog = page.getByRole("dialog", { name: "Relist item" });
  await expect(dialog.getByLabel("Title")).toHaveValue("Film camera");
  await expect(dialog.getByLabel("Reservation period")).toHaveValue("15");
  await expect(dialog.getByText(/Using the signed thumbnail/)).toBeVisible();
  await expect(dialog.getByRole("switch")).not.toBeChecked();
  expect(reads).toBe(1);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Relist item" }).click();
  await expect(dialog.getByText("Using the previous listing photo.")).toBeVisible();
  await expect(dialog.getByRole("switch")).not.toBeChecked();
  expect(writes).toHaveLength(0);
  await dialog.getByRole("switch").check();
  await dialog.getByLabel("Title").fill("Camera with case");
  await dialog.getByRole("button", { name: "Review new offer" }).click();
  await dialog.getByRole("button", { name: "Sign and publish listing" }).click();
  const notice = page.getByRole("dialog", { name: "Marketplace" });
  await expect(notice.getByRole("alert")).toContainText("Public listing not confirmed");
  await notice.getByRole("button", { name: "Close" }).click();
  const fresh = new URL(await dialog.getByLabel("Signed offer link").inputValue()).hash;
  expect(fresh).not.toBe(old);
  await dialog.getByRole("button", { name: "Sign and retry publication" }).click();
  const published = page.getByRole("dialog", { name: "Your offer link is ready" });
  await expect(published.getByText("Camera with case")).toBeVisible();
  expect(writes).toEqual([fresh, fresh]);
  await published.getByRole("button", { name: "Close" }).click();
  await expect(dialog.getByLabel("Public offer link")).toHaveValue(/\/o\/[a-f0-9]{32}$/);
  expect(reads).toBe(2);
  expect(await signatureRequests(page)).toBe(3);
  const updated = await verifySignedOffer(fresh, { network: "preprod", settingsPolicyId: policyId });
  expect(updated.terms.title).toBe("Camera with case");
  expect(updated.terms.imageSha256).toBe(original.terms.imageSha256);
  expect(updated.terms.nonce).not.toBe(original.terms.nonce);
  expect(updated.terms.expiresAtMs).toBeGreaterThan(original.terms.expiresAtMs);
});

test("reserved and sold offers show only authorized details and never invite a second purchase", async ({ page, browser }) => {
  test.setTimeout(145_000);
  await indexer(page);
  const sellerAddress = await injectWallet(page);
  await page.route("**/api/marketplace*", route => route.fulfill({ json: { profiles: [], listings: [] } }));
  await page.goto("/sell");
  await connect(page);
  await completeDraft(page);
  await closeUnlisted(page);
  const link = await page.getByLabel("Signed offer link").inputValue();
  const fragment = new URL(link).hash;
  const original = await verifySignedOffer(fragment, { network: "preprod", settingsPolicyId: policyId });
  const buyer = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await indexer(buyer);
    const buyerAddress = await injectWallet(buyer);
    const profile = { sellerAddress, username: "shop.test", displayName: "Morgan", createdAtMs: Date.now(), showListings: true };
    let published = false;
    await buyer.route("**/api/marketplace*", route => route.fulfill({ json: {
      profiles: [profile], listings: published ? [{ sellerAddress, fragment, status: "available", publishedAtMs: Date.now() }] : [],
    } }));
    const sellerHistory = await reservationLedger(page, sellerAddress, buyerAddress, original.offerId, 30_000_000);
    await page.goto(sellerHistory.receipt);
    await page.getByRole("button", { name: "Relist item" }).click();
    await expect(page.getByLabel("Current offer link")).toHaveValue(link);
    expect(await signatureRequests(page)).toBe(0);
    await page.keyboard.press("Escape");
    for (const state of ["reserved", "refundable", "unknown", "released"] as const) {
      sellerHistory.states = [state];
      await page.getByRole("button", { name: "Refresh status" }).click();
      const expected = { reserved: "Reservation confirmed", refundable: "Reservation expired",
        released: "Payment confirmed", unknown: "Output spent" };
      await expect(page.getByText(expected[state], { exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: "Relist item" })).toHaveCount(0);
    }
    await page.goto(link);
    await expect(page.getByRole("heading", { name: "You sold this item" })).toBeVisible();
    await expect(page.locator(".offer-address code")).toHaveText(sellerAddress);
    const history = await reservationLedger(buyer, sellerAddress, buyerAddress, original.offerId, 30_000_000);
    history.states = ["reserved"];
    await buyer.goto(link);
    const badge = buyer.locator(".offer-image .badge");
    await expect(badge).toHaveText("Reserved");
    await expect(buyer.getByRole("heading", { name: "Film camera" })).toBeVisible();
    await expect(buyer.locator(".offer-seller")).toHaveCount(0);
    const protectedDetails = buyer.locator(".offer-address, .offer-price, .offer-terms, .offer-page code");
    await expect(protectedDetails).toHaveCount(0);
    await expect(buyer.locator(".offer-info")).not.toContainText(/tADA|addr_test|Seller fee/);
    await connect(buyer);
    await expect(buyer.getByRole("heading", { name: "Reserved for you" })).toBeVisible();
    await expect(buyer.locator(".offer-address code")).toHaveText(sellerAddress);
    await expect(buyer.getByRole("button", { name: /reserve|prepare/i })).toHaveCount(0);
    published = true;
    history.states = ["released"];
    await buyer.getByRole("button", { name: "Refresh availability" }).click();
    await expect(badge).toHaveText("Sold");
    await expect(buyer.getByRole("heading", { name: "You bought this item" })).toBeVisible();
    await expect(buyer.locator(".offer-seller")).toHaveAttribute("href", "/@shop.test");
    await expect(buyer.getByRole("button", { name: /reserve|prepare/i })).toHaveCount(0);
    history.states = ["refunded"];
    await buyer.goto(history.receipt);
    await expect(buyer.getByText("Refund confirmed", { exact: true })).toBeVisible();
    await expect(buyer.getByRole("button", { name: "Relist item" })).toHaveCount(0);
    history.states = ["released"];
    await buyer.goto(link);
    await expect(buyer.getByRole("heading", { name: "You bought this item" })).toBeVisible();
    await changeAccount(buyer);
    await expect(protectedDetails).toHaveCount(0);
    await expect(buyer.locator(".offer-info")).not.toContainText(/tADA|addr_test|Seller fee/);
    await buyer.getByRole("region", { name: "Wallet connection" }).getByRole("button", { name: "Close" }).click();
    await connect(buyer);
    await expect(badge).toHaveText("Sold");
    await expect(protectedDetails).toHaveCount(0);
    history.states = ["refunded"];
    await buyer.goto(history.receipt);
    await expect(buyer.getByText("Reservation closed without a sale")).toBeVisible();
    await expect(buyer.getByRole("button", { name: "Relist item" })).toHaveCount(0);
  } finally {
    await buyer.close();
  }
});

test("hides expired listings and resolves public links to the exact signed replacement", async ({ page, browser }) => {
  test.setTimeout(110_000);
  await indexer(page);
  const sellerAddress = await injectWallet(page);
  const profile = { sellerAddress, username: "test.store", displayName: "Morgan", createdAtMs: Date.now(), showListings: true };
  await page.route("**/api/marketplace*", route => route.fulfill({ json: { profiles: [], listings: [] } }));
  await page.goto("/sell");
  await connect(page);
  await completeDraft(page);
  await closeUnlisted(page);
  const input = page.getByLabel("Signed offer link");
  const first = new URL(await input.inputValue()).hash;
  await page.getByLabel("Title").fill("Film camera");
  await page.getByLabel("Reservation period").selectOption("5");
  await page.getByRole("button", { name: "Sign and create link" }).click();
  await closeUnlisted(page);
  const second = new URL(await input.inputValue()).hash;
  const latest = await verifySignedOffer(second, { network: "preprod", settingsPolicyId: policyId });
  const path = "/o/" + latest.offerId.slice(0, 32);
  const guest = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await indexer(guest);
    const history = await reservationLedger(guest, sellerAddress, secondParty, latest.offerId, 30_000_000);
    history.states = ["released"];
    let visible = true;
    await guest.route("**/api/marketplace*", route => new URL(route.request().url()).searchParams.has("offer")
      ? route.fulfill({ status: 404 }) : route.fulfill({ json: {
      profiles: [profile], listings: [
        { sellerAddress, fragment: first, status: "expired", publishedAtMs: Date.now() - 7_200_000 },
        ...(visible ? [{ sellerAddress, fragment: second, status: "sold", publishedAtMs: Date.now() }] : []),
      ],
    } }));
    await guest.goto(new URL("/", page.url()).href);
    await expect(guest.locator(".listing-link")).toHaveCount(1);
    await expect(guest.getByText("Expired", { exact: true })).toHaveCount(0);
    await expect(guest.getByRole("button", { name: "All 1" })).toBeVisible();
    await guest.getByRole("button", { name: "Sold 1" }).click();
    await expect(guest.locator(".listing-link")).toHaveAttribute("href", path);
    await guest.locator(".listing-link").click();
    await expect(guest).toHaveURL(new URL(path, page.url()).href);
    await expect(guest.locator(".offer-image .badge")).toHaveText("Sold");
    await expect(guest.locator(".offer-info")).not.toContainText(/tADA|addr_test|Seller fee/);
    await guest.reload();
    await expect(guest.locator(".offer-image .badge")).toHaveText("Sold");
    await guest.locator(".offer-seller").click();
    await expect(guest.locator(".listing-link")).toHaveAttribute("href", path);
    await expect(guest.getByText("Expired", { exact: true })).toHaveCount(0);
    visible = false;
    await guest.goto(new URL(path, page.url()).href);
    await expect(guest.getByRole("heading", { name: "Listing unavailable" })).toBeVisible();
    await expect(guest.locator(".offer-page, .offer-image")).toHaveCount(0);
    await guest.goto(new URL("/", page.url()).href);
    await expect(guest.getByText("No listings yet")).toBeVisible();
    await expect(guest.locator(".listing-link")).toHaveCount(0);
  } finally {
    await guest.close();
  }
});

test("only a paid seller can review the matching signed link and consent to showing the sale once", async ({ page }) => {
  test.setTimeout(100_000);
  await indexer(page);
  const sellerAddress = await injectWallet(page);
  const profile = { sellerAddress, username: "shop.test", displayName: "Morgan", showListings: true, createdAtMs: Date.now() };
  let saved = "";
  const posts: string[] = [];
  await page.route("**/api/marketplace*", route => {
    const query = new URL(route.request().url()).searchParams;
    if (query.has("image")) return route.fulfill({ status: 404 });
    if (query.has("seller")) return route.fulfill({ json: { revision: 1, issuedAtMs: Date.now() } });
    if (route.request().method() === "POST") {
      const body = route.request().postDataJSON();
      expect(body).toMatchObject({ sellerAddress, action: "sold", revision: 1 });
      expect(body).not.toHaveProperty("receipt");
      saved = body.fragment;
      posts.push(saved);
      return route.fulfill({ json: { published: true } });
    }
    return route.fulfill({ json: { profiles: [profile], listings: saved
      ? [{ sellerAddress, fragment: saved, status: "sold", publishedAtMs: Date.now() }] : [] } });
  });
  await page.goto("/sell");
  await connect(page);
  await completeDraft(page);
  await closeUnlisted(page);
  const input = page.getByLabel("Signed offer link");
  const original = await input.inputValue();
  await page.getByLabel("Reservation period").selectOption("5");
  await page.getByRole("button", { name: "Sign and create link" }).click();
  await closeUnlisted(page);
  const replacement = await input.inputValue();
  const offer = await verifySignedOffer(new URL(replacement).hash, { network: "preprod", settingsPolicyId: policyId });
  const ledger = await reservationLedger(page, sellerAddress, secondParty, offer.offerId, 30_000_000);
  ledger.states = ["released"];
  const action = page.getByRole("button", { name: "Show in Sold", exact: true });
  await page.goto(ledger.receipt);
  await action.click();
  const dialog = page.getByRole("dialog", { name: "Show in Sold" });
  const sign = dialog.getByRole("button", { name: "Sign and show in Sold" });
  await expect(sign).toBeEnabled();
  await dialog.getByRole("button", { name: "Enlarge photo" }).click();
  const photo = page.getByRole("dialog", { name: "Item photo preview" });
  await expect(photo).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(photo).toBeHidden();
  await expect(sign).toBeEnabled();
  await page.keyboard.press("Escape");
  expect(posts).toHaveLength(0);
  expect(await signatureRequests(page)).toBe(0);
  await page.evaluate(() => {
    for (const key of Object.keys(sessionStorage)) if (key.includes("/seller-link/")) sessionStorage.removeItem(key);
    for (const key of Object.keys(localStorage)) if (key.includes("/unlisted-v1/")) localStorage.removeItem(key);
  });
  await page.setViewportSize({ width: 320, height: 700 });
  await page.reload();
  await action.click();
  await dialog.getByLabel("Signed offer link").fill(original);
  await dialog.getByRole("button", { name: "Review sale" }).click();
  await expect(dialog.getByRole("alert")).toContainText("original signed offer link");
  await expect(sign).toHaveCount(0);
  await dialog.getByLabel("Signed offer link").fill(replacement);
  await dialog.getByRole("button", { name: "Review sale" }).click();
  await expect(dialog).toContainText("Film camera · 30 tADA");
  await expect(dialog).toContainText("@shop.test");
  expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBeTruthy();
  ledger.states = ["refunded"];
  await sign.click();
  await expect(dialog.getByRole("alert")).toContainText("Could not verify");
  expect(await signatureRequests(page)).toBe(0);
  ledger.states = ["released"];
  await sign.evaluate(button => { (button as HTMLButtonElement).click(); (button as HTMLButtonElement).click(); });
  await expect(page.getByText("Your completed sale is now public in Sold.")).toBeVisible();
  expect(posts).toEqual([new URL(replacement).hash]);
  expect(await signatureRequests(page)).toBe(1);
  await expect(page.getByRole("link", { name: "View listing" })).toHaveAttribute("href", "/o/" + offer.offerId.slice(0, 32));
  await page.reload();
  await expect(page.getByText("Payment confirmed", { exact: true })).toBeVisible();
  await expect(action).toHaveCount(0);
});

test("buyer receipts have no permission to show a completed sale", async ({ page }) => {
  await indexer(page);
  const buyer = await injectWallet(page);
  const ledger = await reservationLedger(page, secondParty, buyer, "98".repeat(32));
  ledger.states = ["released"];
  await page.route("**/api/marketplace*", route => route.fulfill({ json: { profiles: [], listings: [] } }));
  await page.goto(ledger.receipt);
  await expect(page.getByRole("heading", { name: "Sold" })).toBeVisible();
  await expect(page.getByText("Show in Sold")).toHaveCount(0);
  await connect(page);
  await expect(page.getByText("Payment confirmed", { exact: true })).toBeVisible();
  await expect(page.getByText("Show in Sold")).toHaveCount(0);
});

const dayMs = 86_400_000;
const startTime = Date.parse("2027-01-03T12:00:00Z");

async function listingScenario(page: Page, options: WalletOptions = {}) {
  await indexer(page);
  const sellerAddress = await injectWallet(page, options);
  const profile = { sellerAddress, username: "shop.test", displayName: "Morgan", showListings: true, createdAtMs: startTime };
  type Row = { sellerAddress: string; fragment: string; publishedAtMs: number; status: string; photoRef: string };
  const records = new Map<string, Row>();
  const state = { now: startTime, reads: 0, uploads: 0, renewals: 0, failOnce: false, loseReply: false, photos: 0 };
  await page.clock.setFixedTime(state.now);
  await page.route("**/api/cardano/preprod/blocks/latest", route =>
    route.fulfill({ json: { time: Math.floor(state.now / 1000) } }));
  await page.route("**/api/marketplace*", async route => {
    const request = route.request();
    const query = new URL(request.url()).searchParams;
    if (query.has("image")) {
      state.photos++;
      return route.fulfill({ status: 404 });
    }
    if (query.has("seller")) return route.fulfill({ json: { revision: 1, issuedAtMs: state.now } });
    if (query.has("offer")) {
      const row = [...records].find(([key]) => key.startsWith(query.get("offer")!))?.[1];
      return row ? route.fulfill({ json: { profile, listing: row } }) : route.fulfill({ status: 404 });
    }
    if (request.method() !== "POST") {
      return route.fulfill({ json: { profiles: [profile], listings: [...records.values()].filter(r => r.status !== "expired") } });
    }
    const body = request.postDataJSON();
    expect(body.sellerAddress).toBe(sellerAddress);
    expect(body.proof.signature).toBeTruthy();
    if (body.action === "expired") {
      state.reads++;
      return route.fulfill({ json: { profile, listings: state.renewals ? [] :
        [...records.values()].filter(r => r.status === "expired") } });
    }
    const { offerId, previousOfferId, photoRef, validFromMs } = body.data;
    const offer = await verifySignedOffer(body.fragment, { network: "preprod", settingsPolicyId: policyId });
    expect(offer.offerId).toBe(offerId);
    expect(offer.terms.expiresAtMs - validFromMs).toBe(30 * dayMs);
    if (body.action === "renew") {
      expect(body.file).toBeUndefined();
      expect(body.previousFragment).toBe(records.get(previousOfferId)?.fragment);
      expect(photoRef).toBe(records.get(previousOfferId)?.photoRef);
      expect(offerId).not.toBe(previousOfferId);
      if (state.failOnce) {
        state.failOnce = false;
        return route.fulfill({ status: 503, json: { message: "Refresh and try again." } });
      }
      state.renewals++;
    } else {
      expect(body.action).toBe("publish");
      expect(body.file).toBeTruthy();
      state.uploads++;
    }
    records.set(offerId, { sellerAddress, fragment: body.fragment, publishedAtMs: state.now, status: "available", photoRef });
    if (state.loseReply && body.action === "renew") return route.abort();
    return route.fulfill({ status: 201, json: { published: true } });
  });
  await page.goto("/sell");
  await connect(page);
  await expect(page.getByRole("switch")).toBeVisible();
  const validity = page.getByLabel("Offer validity", { exact: true });
  const unit = page.getByLabel("Offer validity unit");
  const period = page.getByLabel("Reservation period");
  async function publish() {
    await page.getByLabel("Title").fill("Ceramic bowl");
    await page.getByLabel("Price in tADA").fill("30");
    await page.getByLabel("Item photo", { exact: true }).setInputFiles({ name: "bowl.webp", mimeType: "image/webp", buffer: thumbnail });
    await expect(page.getByRole("button", { name: "Change item photo" })).toBeEnabled();
    await page.getByRole("switch").check();
    await page.getByRole("button", { name: "Sign and publish listing" }).click();
    const notice = page.getByRole("dialog", { name: "Your offer link is ready" });
    await expect(notice.getByText("Ceramic bowl")).toBeVisible();
    await notice.getByRole("button", { name: "Close" }).click();
    const [id, row] = [...records][0];
    await expect(page.getByLabel("Public offer link")).toHaveValue(new RegExp("/o/" + id.slice(0, 32) + "$"));
    return { id, row };
  }
  async function advance(ms: number) {
    state.now = startTime + ms;
    await page.clock.setFixedTime(state.now);
    if (ms >= 30 * dayMs) [...records.values()][0].status = "expired";
  }
  return { profile, sellerAddress, records, state, validity, unit, period, publish, advance };
}

test("keeps listing validity separate from the signed 5 or 15 minute reservation period", async ({ page }) => {
  test.setTimeout(90_000);
  const { validity, unit, period, publish, state } = await listingScenario(page);
  await expect(validity).toHaveValue("1");
  await expect(unit).toHaveValue("Hours");
  await expect(period).toHaveValue("15");
  const read = async () => verifySignedOffer(new URL(await page.getByLabel("Signed offer link").inputValue()).hash,
    { network: "preprod", settingsPolicyId: policyId });
  await completeDraft(page);
  await closeUnlisted(page);
  expect((await read()).terms).toMatchObject({ reserveDurationMs: 900_000, expiresAtMs: startTime + 3_600_000 });
  await period.selectOption("5");
  await unit.selectOption("Minutes");
  await validity.fill("43201");
  const create = page.getByRole("button", { name: "Sign and create link" });
  await expect(create).toBeDisabled();
  await validity.fill("0");
  await expect(create).toBeDisabled();
  await validity.fill("37");
  const toggle = page.getByRole("switch");
  await toggle.check();
  await expect(validity).toHaveValue("30");
  await expect(unit).toHaveValue("Days");
  await expect(validity).toBeDisabled();
  await expect(page.locator("#offer-expiry time")).toHaveAttribute("datetime", new Date(startTime + 30 * dayMs).toISOString());
  await toggle.uncheck();
  await expect(validity).toHaveValue("37");
  await expect(unit).toHaveValue("Minutes");
  await expect(period).toHaveValue("5");
  await create.click();
  await closeUnlisted(page);
  expect((await read()).terms).toMatchObject({ reserveDurationMs: 300_000, expiresAtMs: startTime + 37 * 60_000 });
  await expect(page.locator("#offer-expiry time")).toHaveAttribute("datetime", new Date(startTime + 37 * 60_000).toISOString());
  expect(state.uploads).toBe(0);
  const { row } = await publish();
  const long = await verifySignedOffer(row.fragment, { network: "preprod", settingsPolicyId: policyId });
  expect(long.terms).toMatchObject({ reserveDurationMs: 300_000, expiresAtMs: startTime + 30 * dayMs });
  expect(state.uploads).toBe(1);
});

test("renews a public listing with no reservations from a fresh seller session and keeps both URLs distinct", async ({ page }) => {
  test.setTimeout(130_000);
  const { state, publish, advance, records, sellerAddress } = await listingScenario(page, { rejectDataRequest: 3 });
  const { id, row } = await publish();
  const originalPath = "/o/" + id.slice(0, 32);
  const ledger = await reservationLedger(page, sellerAddress, secondParty, id, 30_000_000);
  ledger.states = [];
  await advance(30 * dayMs - 1000);
  await page.goto(originalPath);
  await expect(page.locator(".offer-image .badge")).toHaveText("Available");
  await advance(30 * dayMs);
  await page.reload();
  await expect(page.getByText("Expired", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Prepare reservation" })).toHaveCount(0);
  await advance(31 * dayMs);
  await page.evaluate(() => { sessionStorage.clear(); localStorage.clear(); });
  await page.goto("/profile");
  await connect(page);
  const open = page.getByRole("button", { name: "Manage expired listings" });
  await open.click();
  expect(await signatureRequests(page)).toBe(0);
  const load = page.getByRole("button", { name: "Sign to load expired listings" });
  await load.evaluate((button: HTMLButtonElement) => { button.click(); button.click(); });
  const modal = page.getByRole("dialog");
  await expect(modal.getByText("Ceramic bowl")).toBeVisible();
  const readsBeforeReview = state.photos;
  expect(state.reads).toBe(1);
  await modal.getByRole("button", { name: "Renew listing" }).click();
  const confirm = modal.getByRole("button", { name: "Sign and renew listing" });
  await expect(confirm).toBeEnabled();
  await expect(modal.locator("time")).toHaveAttribute("datetime", new Date(startTime + 61 * dayMs).toISOString());
  await expect(modal.getByText("15 min", { exact: true })).toBeVisible();
  await confirm.click();
  await expect(modal.getByRole("alert")).toContainText("declined");
  expect(state.renewals).toBe(0);
  await expect(modal.getByLabel("New public offer link")).toHaveCount(0);
  state.failOnce = true;
  await confirm.click();
  await expect(modal.getByRole("alert")).toContainText("Refresh");
  await expect(confirm).toBeEnabled();
  await confirm.evaluate((button: HTMLButtonElement) => { button.click(); button.click(); });
  const link = modal.getByLabel("New public offer link");
  await expect(link).toHaveValue(/\/o\/[a-f0-9]{32}$/);
  expect(state.renewals).toBe(1);
  expect(state.uploads).toBe(1);
  expect(state.photos).toBe(readsBeforeReview);
  expect(await signatureRequests(page)).toBe(5);
  const [newId, renewed] = [...records][1];
  const nextOffer = await verifySignedOffer(renewed.fragment, { network: "preprod", settingsPolicyId: policyId });
  const original = await verifySignedOffer(row.fragment, { network: "preprod", settingsPolicyId: policyId });
  expect(nextOffer.terms.expiresAtMs).toBe(startTime + 61 * dayMs);
  expect(original.terms.expiresAtMs).toBe(startTime + 30 * dayMs);
  expect(nextOffer.terms.imageSha256).toBe(original.terms.imageSha256);
  expect(nextOffer.terms.reserveDurationMs).toBe(original.terms.reserveDurationMs);
  const newPath = "/o/" + newId.slice(0, 32);
  await expect(link).toHaveValue(new RegExp(newPath + "$"));
  await page.reload();
  await open.click();
  expect(await signatureRequests(page)).toBe(0);
  await load.click();
  await expect(modal.getByText(/No public listings are eligible/)).toBeVisible();
  await page.goto("/");
  await expect(page.locator(".listing-link")).toHaveCount(1);
  await expect(page.locator(".listing-link")).toHaveAttribute("href", newPath);
  await page.goto(originalPath);
  await expect(page.getByText("Expired", { exact: true })).toBeVisible();
  await page.goto("/offer" + row.fragment);
  await expect(page.getByText("Expired", { exact: true })).toBeVisible();
  await page.goto(newPath);
  await expect(page.locator(".offer-image .badge")).toHaveText("Available");
});

test("a recent refund cannot duplicate a long-lived offer when the original link is missing", async ({ page }) => {
  const { sellerAddress, state, advance, publish } = await listingScenario(page);
  const { id } = await publish();
  await advance(2 * 3_600_000);
  const ledger = await reservationLedger(page, sellerAddress, secondParty, id, 30_000_000);
  ledger.closedAtSeconds = startTime / 1000 + 1200;
  await page.goto(ledger.receipt);
  const relist = page.getByRole("button", { name: "Relist item" });
  await relist.click();
  const dialog = page.getByRole("dialog", { name: "Relist item" });
  await expect(dialog.getByLabel("Current offer link")).toHaveValue(new RegExp("/o/" + id.slice(0, 32) + "$"));
  await page.keyboard.press("Escape");
  await page.evaluate(() => sessionStorage.clear());
  await page.route("**/api/marketplace*", route => route.fulfill({ json: { profiles: [], listings: [] } }));
  await page.reload();
  await connect(page);
  await relist.click();
  await expect(dialog.getByRole("alert")).toContainText("original offer");
  await expect(dialog.getByLabel("Title")).toHaveCount(0);
  expect(await signatureRequests(page)).toBe(0);
  expect(state.uploads).toBe(1);
});

test("prevents renewal after a reservation or payment and clears the review on account change", async ({ page }) => {
  test.setTimeout(100_000);
  const { sellerAddress, publish, advance, state } = await listingScenario(page);
  const { id } = await publish();
  const ledger = await reservationLedger(page, sellerAddress, secondParty, id, 30_000_000);
  await advance(31 * dayMs);
  await page.goto("/profile");
  await page.getByRole("button", { name: "Manage expired listings" }).click();
  await page.getByRole("button", { name: "Sign to load expired listings" }).click();
  const review = page.getByRole("button", { name: "Renew listing", exact: true });
  const modal = page.getByRole("dialog");
  const sign = page.getByRole("button", { name: "Sign and renew listing" });
  for (const status of ["reserved", "refundable", "released"] as const) {
    ledger.states = [status];
    await review.click();
    await expect(modal.getByRole("alert")).toContainText("without a sale or open reservation");
    await expect(sign).toHaveCount(0);
  }
  ledger.states = [];
  await review.click();
  await expect(sign).toBeEnabled();
  ledger.states = ["reserved"];
  await sign.click();
  await expect(modal.getByRole("alert")).toContainText("without a sale or open reservation");
  expect(await signatureRequests(page)).toBe(1);
  await changeAccount(page);
  await expect(page.getByRole("heading", { name: "Review renewal" })).toHaveCount(0);
  await expect(page.getByText("Ceramic bowl")).toHaveCount(0);
  expect(state.renewals).toBe(0);
});

test("ignores another seller’s expired listing and asks for no signatures on profile load", async ({ page }) => {
  const { profile, publish, advance } = await listingScenario(page);
  const { row } = await publish();
  await advance(31 * dayMs);
  const other = { ...profile, sellerAddress: secondParty, username: "someone.else" };
  await page.route("**/api/marketplace*", route => {
    if (route.request().method() === "POST") return route.fulfill({ json: { profile: other, listings: [row] } });
    if (new URL(route.request().url()).searchParams.has("seller")) return route.fulfill({ json: { revision: 1, issuedAtMs: startTime + 31 * dayMs } });
    return route.fulfill({ json: { profiles: [profile], listings: [] } });
  });
  await page.goto("/profile#renewals");
  const modal = page.getByRole("dialog");
  await expect(modal).toBeVisible();
  expect(await signatureRequests(page)).toBe(0);
  await modal.getByRole("button", { name: "Sign to load expired listings" }).click();
  await expect(modal.getByRole("alert")).toContainText("account does not match");
  await expect(modal.getByText("Ceramic bowl")).toHaveCount(0);
  await expect(modal.getByRole("button", { name: "Renew listing" })).toHaveCount(0);
});

test("the full reservation period starts at construction even just before link expiry", async ({ page, browser }) => {
  test.setTimeout(120_000);
  const { period, validity, unit } = await listingScenario(page);
  await unit.selectOption("Minutes");
  await validity.fill("2");
  const buyer = await browser.newPage();
  const buildTime = startTime + 90_000;
  await indexer(buyer);
  await buyer.clock.setFixedTime(buildTime);
  await injectWallet(buyer);
  await buyer.route("**/api/marketplace*", route => route.fulfill({ json: { profiles: [], listings: [] } }));
  await buyer.route("**/api/cardano/preprod/blocks/latest", route => route.fulfill({ json: { time: buildTime / 1000 } }));
  await buyer.route("**/api/cardano/preprod/epochs/latest/parameters", route => route.fulfill({ json: { cost_models_raw: {
    PlutusV1: DEFAULT_V1_COST_MODEL_LIST, PlutusV2: DEFAULT_V2_COST_MODEL_LIST, PlutusV3: DEFAULT_V3_COST_MODEL_LIST,
  } } }));
  try {
    for (const minutes of [5, 15]) {
      await period.selectOption(String(minutes));
      if (minutes === 5) await completeDraft(page);
      else await page.getByRole("button", { name: "Sign and create link" }).click();
      await closeUnlisted(page);
      const url = await page.getByLabel("Signed offer link").inputValue();
      const { terms } = await verifySignedOffer(new URL(url).hash, { network: "preprod", settingsPolicyId: policyId });
      expect(terms.expiresAtMs).toBe(buildTime + 30_000);
      await buyer.goto(url);
      if (minutes === 5) await connect(buyer);
      await buyer.getByRole("button", { name: "Review terms" }).click();
      await buyer.getByRole("button", { name: "Prepare reservation" }).click();
      const deadline = buyer.getByRole("region", { name: "Review transaction" }).locator("time");
      await expect(deadline).toHaveAttribute("datetime", new Date(buildTime + minutes * 60_000).toISOString());
      expect(await signatureRequests(buyer)).toBe(0);
    }
  } finally {
    await buyer.close();
  }
});

test("reconciles a lost renewal response with the exact signed catalog entry", async ({ page }) => {
  test.setTimeout(90_000);
  const { records, publish, advance, sellerAddress, state } = await listingScenario(page);
  const { id } = await publish();
  const ledger = await reservationLedger(page, sellerAddress, secondParty, id, 30_000_000);
  ledger.states = [];
  await advance(31 * dayMs);
  await page.goto("/profile#renewals");
  await page.getByRole("button", { name: "Sign to load expired listings" }).click();
  await page.getByRole("button", { name: "Renew listing", exact: true }).click();
  state.loseReply = true;
  await page.getByRole("button", { name: "Sign and renew listing" }).click();
  await expect(page.getByRole("heading", { name: "Listing renewed" })).toBeVisible();
  const [newId] = [...records][1];
  await expect(page.getByLabel("New public offer link")).toHaveValue(new RegExp("/o/" + newId.slice(0, 32) + "$"));
  await expect(page.getByRole("button", { name: "Sign and renew listing" })).toHaveCount(0);
  expect(state.renewals).toBe(1);
  expect(await signatureRequests(page)).toBe(3);
});

async function formPositions(page: Page) {
  return page.locator("form .visibility, form .payout, form button[type=submit], .summary .photo, .summary .zoom").evaluateAll(nodes =>
    nodes.map(node => [node.getBoundingClientRect().top + scrollY, node.getBoundingClientRect().height]));
}

test("required controls show one accessible floating hint without moving the form", async ({ page }) => {
  await indexer(page);
  await injectWallet(page);
  await page.route("**/api/marketplace*", route => route.fulfill({ json: { profiles: [], listings: [] } }));
  await page.goto("/sell");
  await connect(page);
  const submit = page.getByRole("button", { name: "Sign and create link" });
  const title = page.getByLabel("Title", { exact: true });
  const price = page.getByLabel("Price in tADA");
  const hint = page.locator(".field-hint");
  await expect(submit).toBeEnabled();
  await page.evaluate(() => document.fonts.ready);
  for (const width of [1440, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 820 });
    const before = await formPositions(page);
    await submit.click();
    await expect(title).toBeFocused();
    await expect(title).toHaveAttribute("aria-invalid", "true");
    await expect(title).toHaveAccessibleDescription("Enter an item title.");
    await expect(hint).toHaveCount(1);
    expect(await title.evaluate((input: HTMLInputElement) => input.validationMessage)).toBe("");
    expect(await formPositions(page)).toEqual(before);
    const box = await hint.boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(width);
    const priceLabel = await page.locator("label[for=price]").boundingBox();
    expect(box!.y + box!.height).toBeLessThanOrEqual(priceLabel!.y);
    await page.keyboard.press("Escape");
    await expect(hint).toHaveCount(0);
    await expect(title).not.toHaveAttribute("aria-invalid", "true");
  }
  await title.fill("Ceramic bowl");
  await submit.click();
  await expect(price).toBeFocused();
  await expect(hint).toContainText("Enter a price");
  await price.fill("invalid");
  await expect(hint).toHaveCount(0);
  await submit.click();
  await expect(hint).toContainText("decimal");
  await price.fill("30");
  await submit.click();
  await expect(page.getByRole("button", { name: "Choose a photo" })).toBeFocused();
  await expect(hint).toContainText("Choose a photo");
  expect(await signatureRequests(page)).toBe(0);
  await page.goto("/reservation");
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  await expect(page.getByLabel("Reservation link or reference")).toBeFocused();
  await expect(hint).toContainText("Paste a reservation link or reference");
});

async function expectBottomNotice(page: Page) {
  const { offset, gap, clearance, width, limit, lines, overflow } = await page.locator(".form-notice").evaluate(async element => {
    await Promise.all(element.getAnimations().map(animation => animation.finished));
    const box = element.getBoundingClientRect();
    const viewport = document.querySelector(".top")!.getBoundingClientRect();
    const bar = document.querySelector(".bottom-nav")!.getBoundingClientRect();
    const message = element.querySelector("div")!;
    const clearance = ["form button[type=submit]", ".summary .zoom"].map(selector => {
      const button = document.querySelector(selector)!.getBoundingClientRect();
      return Math.max(button.top - box.bottom, box.top - button.bottom, button.left - box.right, box.left - button.right);
    });
    return {
      clearance,
      width: box.width,
      limit: Math.min(520, viewport.width - 28),
      lines: Math.round(message.getBoundingClientRect().height / parseFloat(getComputedStyle(message).lineHeight)),
      overflow: element.scrollWidth - element.clientWidth,
      offset: Math.abs(box.left + box.width / 2 - (viewport.left + viewport.width / 2)),
      gap: (bar.height ? bar.top : window.innerHeight) - box.bottom,
    };
  });
  expect(offset).toBeLessThan(1);
  expect(gap).toBeGreaterThanOrEqual(8);
  expect(Math.min(...clearance)).toBeGreaterThanOrEqual(4);
  expect(gap <= 32 || clearance.some(distance => Math.abs(distance - 12) < 1)).toBeTruthy();
  expect(overflow).toBe(0);
  expect(width).toBeLessThanOrEqual(limit);
  if (limit >= 480) expect(lines).toBe(1);
}

test("wallet progress and rejection stay bottom center without shifting the form or covering the photo control or navigation", async ({ page }) => {
  await indexer(page);
  await injectWallet(page);
  await page.route("**/api/marketplace*", route => route.fulfill({ json: { profiles: [], listings: [] } }));
  await page.goto("/sell");
  await connect(page);
  await page.getByLabel("Title").fill("Ceramic bowl");
  await page.getByLabel("Price in tADA").fill("30");
  await page.getByLabel("Item photo").setInputFiles({ name: "bowl.webp", mimeType: "image/webp", buffer: thumbnail });
  await expect(page.getByRole("button", { name: "Change item photo" })).toBeEnabled();
  await page.evaluate(() => {
    const local = window as unknown as { testSignOffer(): Promise<unknown>; decline(): void };
    local.testSignOffer = () => new Promise((_, reject) => { local.decline = () => reject({ code: 3 }); });
  });
  const submit = page.getByRole("button", { name: "Sign and create link" });
  const notice = page.locator(".form-notice");
  await page.evaluate(() => document.fonts.ready);
  const zoom = page.getByRole("button", { name: "Enlarge photo" });
  for (const [width, height] of [[1440, 950], [768, 1024], [520, 880], [390, 844], [320, 780]]) {
    await page.setViewportSize({ width, height });
    if (width === 320) {
      // Put the zoom control where the notice would normally appear.
      await zoom.evaluate(button => window.scrollBy(0, button.getBoundingClientRect().bottom - (innerHeight - 110)));
    }
    const before = await formPositions(page);
    await submit.click();
    await expect(notice).toContainText("Signature requested");
    await expectBottomNotice(page);
    await expect(submit).toBeDisabled();
    expect(await formPositions(page)).toEqual(before);
    await page.waitForFunction(() => typeof (window as unknown as { decline?: unknown }).decline === "function");
    await page.evaluate(() => {
      const local = window as unknown as { decline?: () => void };
      local.decline!();
      delete local.decline;
    });
    await expect(notice).toContainText("rejected the offer signature");
    await expectBottomNotice(page);
    await expect(submit).toBeEnabled();
    expect(await formPositions(page)).toEqual(before);
    if (width === 320) {
      await zoom.click({ timeout: 2500 });
      await expect(page.getByRole("dialog", { name: "Item photo preview" })).toBeVisible();
      await page.getByRole("button", { name: "Close photo" }).click({ timeout: 2500 });
      await expect(notice).toBeVisible();
    }
    await notice.getByRole("button", { name: "Dismiss message" }).click();
    await expect(notice).toHaveCount(0);
    expect(await formPositions(page)).toEqual(before);
  }
  expect(await signatureRequests(page)).toBe(5);
  await expect(page.getByLabel("Signed offer link")).toHaveCount(0);
});

test("the second public signature preserves the form and permits canceling the upload", async ({ page }) => {
  const { state } = await listingScenario(page);
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/marketplace?seller=*", async route => {
    await hold;
    await route.fallback();
  });
  await page.getByLabel("Title").fill("Ceramic bowl");
  await page.getByLabel("Price in tADA").fill("30");
  await page.getByLabel("Item photo").setInputFiles({ name: "bowl.webp", mimeType: "image/webp", buffer: thumbnail });
  await expect(page.getByRole("button", { name: "Change item photo" })).toBeEnabled();
  await page.getByRole("switch").check();
  const initial = await formPositions(page);
  await page.getByRole("button", { name: "Sign and publish listing" }).click();
  const cancel = page.getByRole("button", { name: "Cancel upload" });
  try {
    await expect(cancel).toBeVisible();
    expect(await formPositions(page)).toEqual(initial);
    await cancel.click();
    await expect(page.getByRole("dialog", { name: "Marketplace" })).toContainText("Upload canceled");
    expect(state.uploads).toBe(0);
    expect(await signatureRequests(page)).toBe(1);
    await page.getByRole("button", { name: "Close", exact: true }).click();
    await expect(page.getByLabel("Signed offer link")).toHaveValue(/#hs1=/);
  } finally {
    release();
  }
});

test("my listings separates disconnected, empty and unavailable states", async ({ page }) => {
  await injectWallet(page);
  let outage = false;
  await page.route("**/api/marketplace*", route => outage
    ? route.fulfill({ status: 503, json: { message: "Try later." } })
    : route.fulfill({ json: { profiles: [], listings: [] } }));
  await page.goto("/sell?view=listings");
  const main = page.getByRole("main");
  await expect(main.getByText("Connect your wallet to see your listings")).toBeVisible();
  await expect(main.locator(".owner-card, .listing-filters")).toHaveCount(0);
  await main.getByRole("button", { name: "Connect wallet" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Test CIP-30 wallet" }).click();
  await expect(main.getByText("You haven’t listed any items yet.")).toBeVisible();
  await expect(main.getByRole("link", { name: "List an item" })).toHaveAttribute("href", "/sell");
  outage = true;
  await page.reload();
  await expect(main.getByRole("alert")).toContainText("Marketplace unavailable");
  await expect(main.getByText("You haven’t listed any items yet.")).toHaveCount(0);
  outage = false;
  await main.getByRole("button", { name: "Try again" }).click();
  await expect(main.getByText("You haven’t listed any items yet.")).toBeVisible();
  expect(await signatureRequests(page)).toBe(0);
});

test("published offers share the exact public URL and stay discoverable after reload", async ({ page }) => {
  test.setTimeout(100_000);
  const { state, records } = await listingScenario(page);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async (url: string) => { document.body.dataset.copied = url; } } });
  });
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async (url: string) => { document.body.dataset.copied = url; } } });
    Object.defineProperty(navigator, "share", { value: async ({ url }: { url: string }) => { document.body.dataset.shared = url; } });
  });
  await page.getByRole("switch").check();
  await page.getByLabel("Title").fill("Vintage film camera");
  await page.getByLabel("Price in tADA").fill("30");
  await page.getByLabel("Item photo", { exact: true }).setInputFiles({ name: "photo.webp", mimeType: "image/webp", buffer: thumbnail });
  await expect(page.getByRole("button", { name: "Change item photo" })).toBeEnabled();
  await page.getByRole("button", { name: "Sign and publish listing" }).click();
  const dialog = page.getByRole("dialog", { name: "Your offer link is ready" });
  await expect(dialog).toBeVisible();
  const [id] = records.keys();
  const url = new URL("/o/" + id.slice(0, 32), page.url()).href;
  await expect(dialog.getByLabel("Offer link")).toHaveValue(url);
  await expect(dialog.getByRole("link", { name: "View on storefront" })).toHaveAttribute("href", "/@shop.test");
  await expect(dialog.getByRole("link", { name: "List another item" })).toHaveAttribute("href", "/sell");
  for (const [name, param] of [["WhatsApp", "text"], ["Telegram", "url"], ["Email", "body"]]) {
    const href = await dialog.getByRole("link", { name }).getAttribute("href");
    expect(new URL(href!).searchParams.get(param)).toBe(url);
  }
  for (const width of [1440, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 800 });
    expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth)).toBe(true);
  }
  await dialog.getByRole("button", { name: "Copy link" }).click();
  await expect(dialog.getByRole("button", { name: "Link copied" })).toBeVisible();
  await expect(page.locator("body")).toHaveAttribute("data-copied", url);
  await dialog.getByRole("button", { name: "More…" }).click();
  await expect(page.locator("body")).toHaveAttribute("data-shared", url);
  await page.keyboard.press("Escape");
  await page.getByRole("main").getByRole("link", { name: "My listings" }).click();
  const card = page.locator("li.owner-card");
  await expect(card).toHaveCount(1);
  await expect(card).toContainText("Vintage film camera");
  await page.evaluate(() => { sessionStorage.clear(); localStorage.clear(); });
  await page.reload();
  await page.getByRole("main").getByRole("button", { name: "Connect wallet" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Test CIP-30 wallet" }).click();
  await expect(card).toHaveCount(1);
  await card.getByRole("button", { name: "Copy link" }).click();
  await expect(page.locator("body")).toHaveAttribute("data-copied", url);
  await card.getByRole("button", { name: "Share", exact: true }).click();
  await expect(page.getByRole("dialog").getByLabel("Offer link")).toHaveValue(url);
  await changeAccount(page);
  await expect(page.locator(".offer-share, .owner-card")).toHaveCount(0);
  await expect(page.getByText("Vintage film camera")).toHaveCount(0);
  expect(state.uploads).toBe(1);
  expect(state.photos).toBe(0);
  expect(await signatureRequests(page)).toBe(0);
});

test("my listings verifies saved Unlisted links and preserves the signed fragment without public consent", async ({ page }) => {
  const { state } = await listingScenario(page);
  await completeDraft(page);
  await closeUnlisted(page);
  const link = await page.getByLabel("Signed offer link").inputValue();
  await page.route("**/api/cardano/preprod/addresses/*/transactions?*", route => route.fulfill({ json: [] }));
  await page.route("**/api/cardano/preprod/addresses/*/utxos?*", route => route.fulfill({ json: [] }));
  await page.goto("/sell?view=listings");
  const card = page.locator("li.owner-card");
  await expect(card).toContainText("Film camera");
  await expect(card.getByLabel("Offer link")).toHaveValue(link);
  await expect(card.getByRole("link", { name: "Film camera" })).toHaveAttribute("href", link);
  await expect(card.locator(".listing-visibility")).toContainText("Unlisted");
  await card.getByRole("button", { name: "Share", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByLabel("Offer link")).toHaveValue(link);
  await expect(dialog.getByRole("link", { name: "View on storefront" })).toHaveCount(0);
  const target = await dialog.getByRole("link", { name: "WhatsApp" }).getAttribute("href");
  expect(new URL(target!).searchParams.get("text")).toBe(link);
  await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { value: undefined }));
  await dialog.getByRole("button", { name: "Copy link" }).click();
  await expect(dialog.getByLabel("Offer link")).toBeFocused();
  await expect(dialog.getByRole("status")).toContainText("copy command");
  await page.keyboard.press("Escape");
  await page.evaluate(() => {
    for (const key of Object.keys(sessionStorage)) {
      if (sessionStorage.getItem(key)?.startsWith("#hs1=")) sessionStorage.setItem(key, "#hs1=invalid");
    }
    for (const key of Object.keys(localStorage)) {
      if (key.includes("/unlisted-v1/")) localStorage.setItem(key, JSON.stringify({ fragment: "#hs1=invalid" }));
    }
  });
  await page.reload();
  await expect(page.getByText("You haven’t listed any items yet.")).toBeVisible();
  expect(state.uploads).toBe(0);
  expect(await signatureRequests(page)).toBe(0);
});
test("my listings filters seller offers by status and never treats a sale as a fresh listing", async ({ page }) => {
  const { publish, state } = await listingScenario(page);
  const { row } = await publish();
  row.status = "reserved";
  await page.goto("/sell?view=listings");
  const filters = page.getByRole("group", { name: "Listing status" });
  const card = page.locator("li.owner-card");
  await filters.getByRole("button", { name: "Reserved 1" }).click();
  await expect(card.getByRole("button", { name: "View reservation" })).toBeVisible();
  await expect(card.getByRole("button", { name: "Copy link" })).toHaveCount(0);
  await filters.getByRole("button", { name: "Available 0" }).click();
  await expect(page.getByText("No listings match this filter.")).toBeVisible();
  row.status = "sold";
  await page.reload();
  await filters.getByRole("button", { name: "Sold 1" }).click();
  await expect(card.getByRole("button", { name: "View receipt" })).toBeVisible();
  await expect(card).toContainText("you received 28.00 tADA");
  await expect(card.getByRole("button", { name: "Sign a new link" })).toHaveCount(0);
  expect(state.uploads).toBe(1);
  expect(await signatureRequests(page)).toBe(0);
});

function privateLinks() {
  const saved = new Map<string, { fragment: string; savedAtMs: number }>();
  const actions: string[] = [];
  const clock = { now: startTime };
  async function prepare(page: Page, keys: ReturnType<typeof testKeys>, options: WalletOptions = {}) {
    await indexer(page);
    const address = await injectWallet(page, options, keys);
    await page.clock.setFixedTime(clock.now);
    await page.route("**/api/cardano/preprod/blocks/latest", route =>
      route.fulfill({ json: { time: Math.floor(clock.now / 1000) } }));
    await page.route("**/api/cardano/preprod/addresses/*/transactions?*", route => route.fulfill({ json: [] }));
    await page.route("**/api/cardano/preprod/addresses/*/utxos?*", route => route.request().url().includes(address)
      ? route.fallback() : route.fulfill({ json: [] }));
    await page.route("**/api/marketplace*", async route => {
      const request = route.request();
      if (request.method() !== "POST") return route.fulfill({ json: new URL(request.url()).searchParams.has("clock")
        ? { revision: 0, issuedAtMs: clock.now } : { profiles: [], listings: [] } });
      const body = request.postDataJSON();
      expect(body.sellerAddress).toBe(address);
      expect(body.proof.signature).toBeTruthy();
      expect(body.file).toBeUndefined();
      actions.push(body.action);
      if (body.action === "sync-links") {
        expect(body.fragment).toBeUndefined();
        return route.fulfill({ json: { links: [...saved.values()] } });
      }
      expect(body.action).toBe("save-link");
      const offer = await verifySignedOffer(body.fragment, { network: "preprod", settingsPolicyId: policyId });
      expect(offer.terms.sellerAddress).toBe(address);
      expect(offer.offerId).toBe(body.data.offerId);
      saved.set(offer.offerId, { fragment: body.fragment, savedAtMs: clock.now });
      return route.fulfill({ status: 201, json: { saved: true } });
    });
  }
  return { prepare, actions, clock };
}

const testKeys = () => generateKeyPairSync("ed25519");

async function syncSavedLinks(page: Page) {
  await page.getByRole("button", { name: "Sync Unlisted" }).click();
  const sign = page.getByRole("button", { name: "Sign to sync" });
  await sign.evaluate((button: HTMLButtonElement) => { button.click(); button.click(); });
  await page.getByRole("dialog", { name: "Unlisted offers synced" }).getByRole("button", { name: "Close" }).click();
}

test("Unlisted links survive disconnect, sync to a second device and keep their signed expiry", async ({ page, browser }) => {
  test.setTimeout(90_000);
  const keys = testKeys();
  const { prepare, actions, clock } = privateLinks();
  await prepare(page, keys);
  await page.goto("/sell");
  await connect(page);
  await completeDraft(page);
  const ready = page.getByRole("dialog", { name: "Your offer link is ready" });
  const link = await ready.getByLabel("Offer link").inputValue();
  await expect(ready.getByRole("alert")).toHaveCount(0);
  await closeUnlisted(page);
  expect(await signatureRequests(page)).toBe(2);
  expect(actions).toEqual(["save-link"]);
  await page.getByRole("banner").getByRole("button", { name: /^Connected wallet/ }).click();
  await page.getByRole("button", { name: "Disconnect", exact: true }).click();
  const notice = page.getByRole("region", { name: "Wallet connection" });
  await expect(notice).toContainText("Wallet disconnected");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await notice.getByRole("button", { name: "Connect again" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Test CIP-30 wallet" }).click();
  await expect(page.getByRole("banner").getByRole("button", { name: /^Connected wallet/ })).toBeVisible();
  await page.goto("/sell?view=listings");
  const card = page.locator("li.owner-card");
  await expect(card.getByLabel("Offer link")).toHaveValue(link);
  await page.evaluate(() => Object.defineProperty(navigator, "clipboard", {
    value: { writeText: async (url: string) => { document.body.dataset.copied = url; } },
  }));
  const copy = card.getByRole("button", { name: "Copy link" });
  await copy.click();
  await expect(card.getByRole("button", { name: "Link copied" })).toBeVisible();
  await expect(page.locator("body")).toHaveAttribute("data-copied", link);
  await expect(copy).toBeVisible({ timeout: 3500 });
  expect(await signatureRequests(page)).toBe(0);

  const second = await browser.newPage({ viewport: { width: 320, height: 720 } });
  try {
    await prepare(second, keys);
    await second.goto("/sell");
    await connect(second);
    await expect(second.getByRole("banner").getByRole("button", { name: /^Connected wallet/ })).toBeVisible();
    await second.goto("/sell?view=listings");
    await expect(second.getByText("You haven’t listed any items yet.")).toBeVisible();
    expect(await signatureRequests(second)).toBe(0);
    await syncSavedLinks(second);
    const recovered = second.locator("li.owner-card");
    await expect(recovered.getByLabel("Offer link")).toHaveValue(link);
    await expect(recovered.locator(".item-time")).toContainText("1 h left");
    expect(await signatureRequests(second)).toBe(1);
    await syncSavedLinks(second);
    await expect(recovered).toHaveCount(1);
    expect(await second.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    clock.now += 3_601_000;
    await second.clock.setFixedTime(clock.now);
    await second.reload();
    await expect(recovered.locator(".item-time")).toContainText("Link expired");
    await expect(recovered.getByRole("button", { name: "Copy link" })).toHaveCount(0);
    await expect(recovered.getByRole("button", { name: "Sign a new link" })).toBeVisible();
    expect(await signatureRequests(second)).toBe(0);
    expect(actions).toEqual(["save-link", "sync-links", "sync-links"]);
  } finally {
    await second.close();
  }
});

test("declining the second signature keeps the original Unlisted link and allows saving it later", async ({ page }) => {
  const { prepare, actions } = privateLinks();
  await prepare(page, testKeys(), { rejectDataRequest: 2 });
  await page.goto("/sell");
  await connect(page);
  await completeDraft(page);
  const ready = page.getByRole("dialog", { name: "Your offer link is ready" });
  await expect(ready.getByRole("alert")).toContainText("The link is saved in this browser.");
  const link = await ready.getByLabel("Offer link").inputValue();
  await closeUnlisted(page);
  expect(await signatureRequests(page)).toBe(2);
  expect(actions).toHaveLength(0);
  await expect(page.getByRole("button", { name: "Retry saving link" })).toBeVisible();
  await page.goto("/sell?view=listings");
  const options = page.getByRole("button", { name: "More options for Film camera" });
  await options.click();
  await page.getByRole("button", { name: "Save across devices" }).click();
  await page.getByRole("button", { name: "Sign to save" }).click();
  await page.getByRole("dialog", { name: "Link saved" }).getByRole("button", { name: "Close" }).click();
  await expect(page.getByLabel("Offer link")).toHaveValue(link);
  await options.click();
  await expect(page.getByText(/Saved across devices/)).toBeVisible();
  expect(actions).toEqual(["save-link"]);
  expect(await signatureRequests(page)).toBe(1);
});
