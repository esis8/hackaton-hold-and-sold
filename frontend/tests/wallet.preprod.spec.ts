import { generateKeyPairSync, sign } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { holdAndSoldFixtureV1 } from "hold-and-sold-off-chain/fixture";
import { blake2b } from "@noble/hashes/blake2b";
import { encode } from "cborg";
import { mConStr0, mConStr1, pubKeyAddress, scriptAddress, serializeAddressObj, serializeData } from "@meshsdk/core";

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

async function injectWallet(page: Page, options: { magic?: number; reject?: boolean; networkId?: number; cip142?: boolean; funded?: boolean } = {}) {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const keyBytes = publicKey.export({ format: "der", type: "spki" }).subarray(-32);
  const hash = Buffer.from(blake2b(keyBytes, { dkLen: 28 })).toString("hex");
  const addressHex = "60" + hash;
  const address = serializeAddressObj(pubKeyAddress(hash), 0);
  const utxoHash = "b1".repeat(32);
  const cbor = Buffer.from(encode([
    [Buffer.from(utxoHash, "hex"), 0],
    [Buffer.from(addressHex, "hex"), 50_000_000],
  ])).toString("hex");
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
  await page.addInitScript(({ addressHex, options, cbor }) => {
    const local = window as unknown as {
      cardano: unknown;
      changeAccount: boolean;
      testSignOffer(hex: string, payload: string): Promise<unknown>;
    };
    local.changeAccount = false;
    local.cardano = {
      test: {
        name: "Wallet CIP-30 de prueba",
        supportedExtensions: options.cip142 === false ? [] : [{ cip: 142 }],
        isEnabled: async () => true,
        enable: async () => ({
          getNetworkId: async () => options.networkId ?? 0,
          getChangeAddress: async () => local.changeAccount ? "60" + "34".repeat(28) : addressHex,
          getUtxos: async () => options.funded ? [cbor] : [],
          cip142: options.cip142 === false ? undefined : { getNetworkMagic: async () => options.magic ?? 1 },
          signData: async (hex: string, payload: string) => {
            if (options.reject) throw { code: 3 };
            return local.testSignOffer(hex, payload);
          },
        }),
      },
    };
  }, { addressHex, options, cbor });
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
