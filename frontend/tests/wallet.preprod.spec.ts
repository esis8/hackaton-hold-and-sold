import { generateKeyPairSync, sign, verify } from "node:crypto";
import { expect, test, type Page, type Route } from "@playwright/test";
import { createPreprodProxyProvider, HoldAndSold } from "hold-and-sold-off-chain";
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
  networkId?: number;
  cip142?: boolean;
  funded?: boolean;
  submit?: (tx: string) => void;
};

async function injectWallet(page: Page, options: WalletOptions = {}) {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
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
            if (options.reject) throw { code: 3 };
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
  await page.goto("http://127.0.0.1:4183/");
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
  await expect(page.getByRole("status")).toContainText("Verified unspent output");
  await expect(page.getByRole("status")).toContainText("50 tADA");
  await page.getByRole("button", { name: "Close" }).click();
  await changeAccount(page);
  await expect(page.getByText(/address changed/i)).toBeVisible();
  await expect(page.getByText(address, { exact: true })).toHaveCount(0);
  await connect(page);
  await expect(page.getByRole("checkbox", { name: /I selected Preprod/ })).not.toBeChecked();
  expect(await signatureRequests(page)).toBe(0);
});

test("an inactive Settings instance does not tell the seller to replace a link", async ({ page }) => {
  await indexer(page);
  await page.route("**/addresses/**/utxos/**", (route) => route.fulfill({ json: [] }));
  await page.goto("/");
  await expect(page.getByRole("alert")).toContainText("No active Settings");
  await expect(page.getByRole("alert")).not.toContainText(/ask the seller/i);
});

test("verifies a signature offline and shows the terms only after checking availability", async ({ page, browser }) => {
  await indexer(page);
  const address = await injectWallet(page);
  await page.goto("/");
  await connect(page);
  await completeDraft(page);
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
  await expect(offer.getByRole("heading", { name: "Available" })).toBeVisible();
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
  await expect(offer.getByRole("heading", { name: "Available" })).toBeVisible();
  await expect(offer.getByText(address, { exact: true })).toHaveCount(0);
  await reader.close();
});

test("carries the active 5 tADA fee from the listing preview into the signed offer", async ({ page, browser }) => {
  await indexer(page, 200, 1, 5_000_000);
  await injectWallet(page);
  await page.goto("/");
  await connect(page);
  await completeDraft(page);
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
  await page.goto("/");
  await connect(page);
  await completeDraft(page);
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
  await page.goto("/");
  await connect(page);
  await completeDraft(page);
  await expect(page.getByRole("alert")).toContainText("No matching UTxOs");
  expect(await signatureRequests(page)).toBe(0);
});

test("explains why the CIP-8 signature was rejected", async ({ page }) => {
  await indexer(page);
  await injectWallet(page, { reject: true });
  await page.goto("/");
  await connect(page);
  await completeDraft(page);
  await expect(page.getByRole("alert")).toContainText("rejected the offer signature");
  await expect(page.getByLabel("Signed offer link")).toHaveCount(0);
});

for (const options of [{ magic: 2 }, { networkId: 1 }]) {
  test("blocks connections with network identifier " + (options.networkId ?? options.magic), async ({ page }) => {
    await indexer(page);
    await injectWallet(page, options);
    await page.goto("/");
    await connect(page);
    await expect(page.getByRole("dialog").getByRole("alert")).toContainText(/Preprod|testnet/);
    await expect(page.getByLabel("Signed offer link")).toHaveCount(0);
  });
}

test("detects an account change before signing", async ({ page }) => {
  await indexer(page);
  await injectWallet(page);
  await page.goto("/");
  await connect(page);
  await expect(page.getByText("Payment address", { exact: true })).toBeVisible();
  await page.evaluate(() => { (window as unknown as { changeAccount: boolean }).changeAccount = true; });
  await completeDraft(page);
  await expect(page.getByRole("alert").first()).toContainText(/changed/i);
  await expect(page.getByLabel("Signed offer link")).toHaveCount(0);
});

test("checks the account again after the last provider call and before signData", async ({ page }) => {
  await indexer(page);
  await injectWallet(page);
  await page.route("**/api/cardano/preprod/blocks/latest", async (route) => {
    await page.evaluate(() => { (window as unknown as { changeAccount: boolean }).changeAccount = true; });
    await route.fallback();
  });
  await page.goto("/");
  await connect(page);
  await completeDraft(page);
  await expect(page.getByRole("alert").first()).toContainText(/changed/i);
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
  await page.goto("/");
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
  await page.goto("/");
  await connect(page);
  await page.getByRole("checkbox", { name: /I selected Preprod/ }).check();
  await completeDraft(page);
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


test("builds and signs a reservation and reconciles an uncertain submission after reload without resubmitting", async ({ page, browser }) => {
  test.setTimeout(150_000);
  await indexer(page);
  await injectWallet(page);
  await page.goto("/");
  await connect(page);
  await completeDraft(page);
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
    await expect(buyer.getByRole("alert")).toContainText("rejected the transaction signature");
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
    await sales.getByRole("button", { name: "View receipt" }).click();
    await expect(page.getByLabel("Verified receipt link")).toHaveValue(receipt);
    await buyer.goto(new URL("/reservation", link).href);
    const purchases = buyer.getByRole("region", { name: "Purchases", exact: true });
    await expect(purchases.getByText("Film camera", { exact: true })).toBeVisible();
    await purchases.getByRole("button", { name: "View receipt" }).click();
    await expect(buyer.getByLabel("Verified receipt link")).toHaveValue(receipt);
    await changeAccount(buyer);
    await expect(buyer.getByRole("heading", { name: "Reserved" })).toBeVisible();
    await connect(buyer);
    await expect(buyer.getByText(/Only the buyer and seller/)).toBeVisible();
    await expect(buyer.getByLabel("Verified receipt link")).toHaveCount(0);
    await expect(buyer.getByText(/30 tADA/)).toHaveCount(0);
    await expect(buyer.getByRole("button", { name: /Prepare (payment release|refund)/ })).toHaveCount(0);
    await buyer.goto(link);
    await expect(buyer.getByRole("heading", { name: "Reserved" })).toBeVisible();
    await expect(buyer.getByText("Film camera")).toHaveCount(0);
    await expect(buyer.getByRole("button", { name: "Review terms" })).toHaveCount(0);
    expect(await signatureRequests(buyer)).toBe(0);
    expect(submissions).toHaveLength(1);
  } finally {
    await profile.close();
  }
});
