import { generateKeyPairSync, sign, verify } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { holdAndSoldFixtureV1 } from "hold-and-sold-off-chain/fixture";
import { blake2b } from "@noble/hashes/blake2b";
import { encode } from "cborg";
import {
  core, DEFAULT_V1_COST_MODEL_LIST, DEFAULT_V2_COST_MODEL_LIST, DEFAULT_V3_COST_MODEL_LIST,
  mConStr0, mConStr1, pubKeyAddress, resolveTxHash, scriptAddress, serializeAddressObj, serializeData,
} from "@meshsdk/core";

const policyId = "55".repeat(28);
const settingsAddress = serializeAddressObj(scriptAddress(policyId), 0);
const terms = mConStr0([mConStr0([2_000_000, "33".repeat(28)])]);
const settingsDatum = serializeData(mConStr0([terms, mConStr1([]), mConStr1([])]));
const fixtureBody: string[] = JSON.parse(Buffer.from(holdAndSoldFixtureV1.reservations[0].fragment.slice(5), "base64url").toString("utf8"));
const thumbnail = Buffer.from(fixtureBody[1], "base64url");

async function indexer(page: Page, status = 200, magic = 1) {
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
        inline_datum: settingsDatum,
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
  const utxos = options.funded ? [encodeUtxo(0, 50_000_000)] : [];
  if (options.submit) utxos.push(encodeUtxo(1, 5_000_000));
  if (options.funded) {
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
        throw new Error("No se preservó la firma de la wallet en la transacción");
      }
      submit(tx);
    });
  }
  await page.addInitScript(({ addressHex, options, utxos }) => {
    const local = window as unknown as {
      cardano: unknown;
      changeAccount: boolean;
      rejectTransaction: boolean;
      testSignTx(tx: string): Promise<string>;
      testSubmitTx(tx: string): Promise<void>;
      testSignOffer(hex: string, payload: string): Promise<unknown>;
    };
    local.changeAccount = false;
    local.rejectTransaction = true;
    local.cardano = {
      test: {
        name: "Wallet CIP-30 de prueba",
        supportedExtensions: options.cip142 === false ? [] : [{ cip: 142 }],
        isEnabled: async () => true,
        enable: async () => ({
          getNetworkId: async () => options.networkId ?? 0,
          getChangeAddress: async () => local.changeAccount ? "60" + "34".repeat(28) : addressHex,
          getUtxos: async () => utxos,
          signTx: async (tx: string) => {
            if (local.rejectTransaction) throw { code: 2 };
            return local.testSignTx(tx);
          },
          submitTx: async (tx: string) => {
            await local.testSubmitTx(tx);
            throw { code: 2 };
          },
          cip142: options.cip142 === false ? undefined : { getNetworkMagic: async () => options.magic ?? 1 },
          signData: async (hex: string, payload: string) => {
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
  await page.getByRole("button", { name: "Conectar wallet", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Wallet CIP-30 de prueba" }).click();
}

async function completeDraft(page: Page) {
  await page.getByLabel("Título").fill("Cámara analógica");
  await page.getByLabel("Precio en tADA").fill("30");
  await page.getByLabel("Foto del artículo").setInputFiles({ name: "mini.webp", mimeType: "image/webp", buffer: thumbnail });
  await expect(page.getByRole("img")).toBeVisible();
  await page.getByRole("button", { name: "Firmar y generar enlace" }).click();
}

test("firma oferta nueva y abre precio y dirección en otro perfil sin proveedor ni wallet", async ({ page, browser }) => {
  await indexer(page);
  const address = await injectWallet(page);
  await page.goto("/");
  await connect(page);
  await completeDraft(page);
  const link = await page.getByLabel("Enlace de la oferta firmada").inputValue();
  const reader = await browser.newContext();
  await reader.route("**/api/cardano/preprod/**", (route) => route.abort());
  const offer = await reader.newPage();
  await offer.goto(link);
  await expect(offer.getByRole("heading", { name: "Cámara analógica" })).toBeVisible();
  await expect(offer.getByText(address, { exact: true })).toBeVisible();
  await expect(offer.getByText("30 tADA", { exact: true })).toBeVisible();
  await reader.close();
});

test("explica que la firma CIP-8 fue rechazada", async ({ page }) => {
  await indexer(page);
  await injectWallet(page, { reject: true });
  await page.goto("/");
  await connect(page);
  await completeDraft(page);
  await expect(page.getByRole("alert")).toContainText("firma de la oferta fue rechazada");
  await expect(page.getByLabel("Enlace de la oferta firmada")).toHaveCount(0);
});

for (const options of [{ magic: 2 }, { networkId: 1 }]) {
  test("impide conectar el identificador de red " + (options.networkId ?? options.magic), async ({ page }) => {
    await indexer(page);
    await injectWallet(page, options);
    await page.goto("/");
    await connect(page);
    await expect(page.getByRole("dialog").getByRole("alert")).toContainText(/Preprod|testnet/);
    await expect(page.getByLabel("Enlace de la oferta firmada")).toHaveCount(0);
  });
}

test("detecta el cambio de cuenta antes de firmar", async ({ page }) => {
  await indexer(page);
  await injectWallet(page);
  await page.goto("/");
  await connect(page);
  await expect(page.getByText("Dirección de cobro", { exact: true })).toBeVisible();
  await page.evaluate(() => { (window as unknown as { changeAccount: boolean }).changeAccount = true; });
  await completeDraft(page);
  await expect(page.getByRole("alert").first()).toContainText(/cambió|cambio/i);
  await expect(page.getByLabel("Enlace de la oferta firmada")).toHaveCount(0);
});

test("mantiene separados una caída del proveedor y una salida consumida", async ({ page }) => {
  await indexer(page, 503);
  await page.goto("/reserva#hsr1=preprod:" + "aa".repeat(32) + "%230");
  await expect(page.getByRole("alert")).toContainText("No se pudo verificar el proveedor Preprod");
  await expect(page.getByText("Salida consumida", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Actualizar estado" })).toBeEnabled();
});

test("una extensión sin CIP-142 requiere confirmación de selección y una salida indexada", async ({ page }) => {
  await indexer(page);
  await injectWallet(page, { cip142: false });
  await page.goto("/");
  await connect(page);
  await completeDraft(page);
  await expect(page.getByRole("alert").last()).toContainText("seleccionaste Preprod");
  await page.getByRole("checkbox", { name: /Seleccioné Preprod/ }).check();
  await page.getByRole("button", { name: "Firmar y generar enlace" }).click();
  await expect(page.getByRole("alert").last()).toContainText("Fondeá la wallet");
  await expect(page.getByLabel("Enlace de la oferta firmada")).toHaveCount(0);
});


test("contrasta el UTxO de una wallet sin CIP-142 con el indexador Preprod", async ({ page }) => {
  await indexer(page);
  await injectWallet(page, { cip142: false, funded: true });
  await page.goto("/");
  await connect(page);
  await page.getByRole("checkbox", { name: /Seleccioné Preprod/ }).check();
  await completeDraft(page);
  await expect(page.getByLabel("Enlace de la oferta firmada")).toBeVisible();
});

test("el proxy local rechaza orígenes externos, envío y rutas arbitrarias", async ({ request }) => {
  const prefix = "/api/cardano/preprod";
  expect((await request.get(prefix + "/genesis", { headers: { origin: "https://example.org" } })).status()).toBe(403);
  expect((await request.post(prefix + "/tx/submit", { data: "synthetic" })).status()).toBe(404);
  expect((await request.get(prefix + "/blocks/latest?origin=other")).status()).toBe(400);
  expect((await request.get(prefix + "/genesis")).status()).toBe(503);
});


test("construye y firma una reserva, y reconcilia un envío ambiguo tras recargar sin reenviarlo", async ({ page, browser }) => {
  test.setTimeout(60_000);
  await indexer(page);
  await injectWallet(page);
  await page.goto("/");
  await connect(page);
  await completeDraft(page);
  const link = await page.getByLabel("Enlace de la oferta firmada").inputValue();

  const profile = await browser.newContext();
  const buyer = await profile.newPage();
  const submissions: string[] = [];
  let indexed = false;
  await indexer(buyer);
  await injectWallet(buyer, { funded: true, submit: (tx) => submissions.push(tx) });
  await buyer.route("**/api/cardano/preprod/**", async (route) => {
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
      if (path === "txs/" + hash + "/utxos") return route.fulfill({ json: { outputs } });
      const live = outputs.find(({ address, amount }) => address.startsWith("addr_test1w") &&
        amount.some(({ unit }) => path === "addresses/" + address + "/utxos/" + unit));
      if (live) return route.fulfill({ json: [live] });
    }
    return route.fallback();
  });
  try {
    await buyer.goto(link);
    await connect(buyer);
    await buyer.getByRole("button", { name: "Preparar reserva" }).click();
    await buyer.getByRole("button", { name: "Firmar para reservar" }).click();
    await expect(buyer.getByRole("alert")).toContainText("firma de la transacción fue rechazada");
    expect(submissions).toHaveLength(0);

    await buyer.evaluate(() => { (window as unknown as { rejectTransaction: boolean }).rejectTransaction = false; });
    await buyer.getByRole("button", { name: "Preparar reserva" }).click();
    await buyer.getByRole("button", { name: "Firmar para reservar" }).click();
    await expect(buyer.getByText("Envío ambiguo", { exact: true })).toBeVisible();
    await expect(buyer.getByText(/proveedor aún no confirmó la transacción/i)).toBeVisible();
    expect(submissions).toHaveLength(1);
    const redeemers = core.deserializeTx(submissions[0]).witnessSet().redeemers()?.values() ?? [];
    expect(redeemers).toHaveLength(1);
    expect(redeemers[0].exUnits().mem()).toBeGreaterThan(0n);
    expect(redeemers[0].exUnits().steps()).toBeGreaterThan(0n);

    await buyer.reload();
    await expect(buyer.getByText("Envío ambiguo", { exact: true })).toBeVisible();
    indexed = true;
    await buyer.getByRole("button", { name: "Actualizar confirmación" }).click();
    await expect(buyer.getByText("Reserva confirmada", { exact: true })).toBeVisible();
    expect(submissions).toHaveLength(1);

    const receipt = await buyer.getByLabel("Enlace del comprobante verificado").inputValue();
    expect(receipt).toContain(resolveTxHash(submissions[0]));
  } finally {
    await profile.close();
  }
});
