import { MeshWallet, YaciProvider, type IFetcher } from "@meshsdk/core";
import { describe, expect, it } from "vitest";
import { readYaciClock, waitForTx, waitUntil } from "./node.js";
import { encodeOfferFragment, imageHash, offerPayloadHex, paymentAddress, type OfferImage, type OfferTerms } from "./offer.js";
import { HoldAndSold, type Receipt } from "./reservation.js";
import {
  applyReservationSettings, indexedTime, launchReservationSettings,
  proposeReservationSettings, readReservationSettings,
} from "./reserve-settings.js";
import { parseReservationRef } from "./protocol-types.js";

const url = process.env.INDEXER_URL?.trim();
const strict = Boolean(process.env.CARDANO_INIT_REQUIRE_DEVNET?.trim());
const adminUrl = process.env.YACI_ADMIN_URL?.trim() || "http://localhost:10000";
const image: OfferImage = {
  mime: "image/webp",
  bytes: Uint8Array.from(Buffer.from("UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAwA0JaQAA3AA/vuUAAA=", "base64")),
};

async function newWallet(provider: YaciProvider): Promise<MeshWallet> {
  const wallet = new MeshWallet({ networkId: 0, fetcher: provider, submitter: provider, key: { type: "mnemonic", words: MeshWallet.brew() } });
  await wallet.init();
  const address = await wallet.getChangeAddress();
  for (const amount of ["10", "100", "200"]) {
    let funded = false;
    for (let attempt = 0; attempt < 10 && !funded; attempt += 1) {
      try {
        await provider.addressTopup(address, amount);
        funded = true;
      } catch (error) {
        if (attempt === 9) throw error;
        await new Promise((resolve) => setTimeout(resolve, 2_000));
        const indexed = await provider.fetchAddressUTxOs(address).catch(() => []);
        funded = indexed.some((utxo) => utxo.output.amount.some(
          (asset) => asset.unit === "lovelace" && asset.quantity === (BigInt(amount) * 1_000_000n).toString(),
        ));
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 1_200));
  }
  return wallet;
}

async function submit(provider: YaciProvider, wallet: MeshWallet, built: { tx: string; txHash: string }) {
  const hash = await wallet.submitTx(await wallet.signTx(built.tx, false));
  expect(hash).toBe(built.txHash);
  await waitForTx(provider, hash);
}

async function payer(wallet: MeshWallet) {
  return { changeAddress: await wallet.getChangeAddress(), utxos: await wallet.getUtxos() };
}

async function offer(seller: MeshWallet, terms: OfferTerms) {
  return encodeOfferFragment(await seller.signData(offerPayloadHex(terms), terms.sellerAddress), image);
}

function rejectSettingsReads(provider: YaciProvider, settingsAddress: string): IFetcher {
  return new Proxy(provider, {
    get(target, key) {
      if (key === "fetchAddressUTxOs") {
        return (address: string, asset?: string) => {
          if (address === settingsAddress) throw new Error("A closure attempted to read Settings");
          return target.fetchAddressUTxOs(address, asset);
        };
      }
      const resolved = Reflect.get(target, key);
      return typeof resolved === "function" ? resolved.bind(target) : resolved;
    },
  });
}

(url ? describe : describe.skip)("Hold & Sold + Settings on Yaci", () => {
  it("keeps accepted terms across a Settings update and confirms sale and refund", async () => {
    if (!url) throw new Error("The devnet endpoint is required");
    expect(url).toMatch(/^http:\/\/(?:localhost|127\.0\.0\.1):8080\/api\/v1\/?$/);
    expect(adminUrl).toMatch(/^http:\/\/(?:localhost|127\.0\.0\.1):10000\/?$/);
    const provider = new YaciProvider(url, adminUrl);
    const clock = await readYaciClock(provider);
    const buyer = await newWallet(provider);
    const seller = await newWallet(provider);
    const sellerAddress = await seller.getChangeAddress();
    const buyerAddress = await buyer.getChangeAddress();
    expect(paymentAddress(sellerAddress).pubKeyHash).not.toBe(paymentAddress(buyerAddress).pubKeyHash);
    const platformA = "33".repeat(28);
    const platformB = "44".repeat(28);
    const policyA = { feeLovelace: 2_000_000n, platformKeyHash: platformA };
    const policyB = { feeLovelace: 3_000_000n, platformKeyHash: platformB };
    const admin = { provider, network: clock, wallet: seller };
    const launch = await launchReservationSettings({ ...admin, terms: policyA });
    await submit(provider, seller, launch);
    expect((await readReservationSettings(provider, launch.settings)).terms).toEqual(policyA);
    const config = { network: "yaci", clock, settings: launch.settings, provider } as const;
    const contract = new HoldAndSold(config);
    const settle = new HoldAndSold({ ...config, provider: rejectSettingsReads(provider, launch.settings.address) });
    const start = await indexedTime(provider);
    const common = {
      network: "yaci", title: "Banco de madera", sellerAddress,
      principalLovelace: 30_000_000n, expiresAtMs: start + 600_000,
      settingsPolicyId: launch.settings.policyId, imageSha256: imageHash(image),
    } as const;
    const signedA = await offer(seller, { ...common, ...policyA, nonce: "a1".repeat(16), reserveDurationMs: 180_000 });
    const first = await contract.buildReserve(signedA, await payer(buyer));
    expect(first.networkFeeLovelace).toBeGreaterThan(0n);
    await submit(provider, buyer, first);
    const receiptA: Receipt = { version: 1, network: "yaci", ref: first.reservationRef };
    expect((await contract.queryReservation(receiptA)).state).toBe("reserved");
    await expect(settle.buildRefund(first.reservationRef, await payer(buyer))).rejects.toMatchObject({ code: "invalid_validity" });
    await expect(settle.buildRelease(first.reservationRef, await payer(seller))).rejects.toMatchObject({ code: "unauthorized" });

    const proposal = await proposeReservationSettings({ ...admin, deployment: launch.deployment, terms: policyB, ttlMs: 45_000 });
    await submit(provider, seller, proposal);
    expect((await readReservationSettings(provider, launch.settings)).terms).toEqual(policyA);
    await waitUntil(provider, proposal.applyAfter);
    const apply = await applyReservationSettings({ ...admin, deployment: launch.deployment });
    await submit(provider, seller, apply);
    expect((await readReservationSettings(provider, launch.settings)).terms).toEqual(policyB);
    await expect(contract.buildReserve(signedA, await payer(buyer))).rejects.toMatchObject({ code: "terms_changed" });

    const signedB = await offer(seller, { ...common, ...policyB, nonce: "b2".repeat(16), reserveDurationMs: 35_000 });
    const second = await contract.buildReserve(signedB, await payer(buyer));
    await submit(provider, buyer, second);
    expect(second.reservationRef).not.toBe(first.reservationRef);
    expect(second.datum.feeLovelace).toBe(3_000_000n);
    const receiptB: Receipt = { version: 1, network: "yaci", ref: second.reservationRef };
    expect((await contract.queryReservation(receiptB)).state).toBe("reserved");

    const release = await settle.buildRelease(first.reservationRef, await payer(buyer));
    expect(release.datum).toMatchObject(policyA);
    await submit(provider, buyer, release);
    expect((await contract.queryConfirmation(release.txHash)).state).toBe("confirmed");
    expect((await contract.queryReservation({ ...receiptA, closingTxHash: release.txHash })).state).toBe("released");
    await expect(settle.buildRelease(first.reservationRef, await payer(buyer))).rejects.toMatchObject({ code: "already_spent" });

    await waitUntil(provider, second.datum.deadlineMs);
    expect((await contract.queryReservation(receiptB)).state).toBe("refundable");
    await expect(settle.buildRelease(second.reservationRef, await payer(buyer))).rejects.toMatchObject({ code: "invalid_validity" });
    const refund = await settle.buildRefund(second.reservationRef, await payer(buyer));
    await submit(provider, buyer, refund);
    expect((await contract.queryConfirmation(refund.txHash)).state).toBe("confirmed");
    expect((await contract.queryReservation({ ...receiptB, closingTxHash: refund.txHash })).state).toBe("refunded");
    expect(parseReservationRef(first.reservationRef).txHash).toBe(first.txHash);
    console.log(JSON.stringify({ settings: launch.txHash, update: apply.txHash, reserveA: first.reservationRef, released: release.txHash, reserveB: second.reservationRef, refunded: refund.txHash, policy: contract.policyId }));
  }, strict ? 360_000 : 300_000);
});
