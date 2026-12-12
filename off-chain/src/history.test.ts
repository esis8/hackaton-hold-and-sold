import { pubKeyAddress, scriptAddress, serializeAddressObj, serializeData, type IFetcher } from "@meshsdk/core";
import { describe, expect, it } from "vitest";
import { HoldAndSold, type SignedOffer } from "./index.js";
import { markerName, reservationDatum, taggedPayout } from "./reservation-codec.js";

const policyId = "ab".repeat(28);
const settings = { policyId, address: serializeAddressObj(scriptAddress(policyId), 0), tokenName: "73657474696e6773" };
const payment = (key: string) => serializeAddressObj(pubKeyAddress(key.repeat(28)), 0);
const [buyer, seller, recipient, stranger] = ["01", "02", "03", "04"].map(payment);
const seedRef = { txHash: "1a".repeat(32), outputIndex: 0 };
const origin = "aa".repeat(32);
const closing = "bb".repeat(32);
const ref = { txHash: origin, outputIndex: 0 };
const now = 1_800_000_000;
const deadlineMs = (now + 900) * 1000;
const datum = {
  buyer, seller, offerId: "cc".repeat(32), principalLovelace: 50_000_000n, feeLovelace: 5_000_000n,
  platformKeyHash: "03".repeat(28), seedRef, deadlineMs,
};
const offer: SignedOffer = {
  offerId: datum.offerId, image: { mime: "image/webp", bytes: new Uint8Array() },
  terms: {
    network: "preprod", sellerAddress: seller, title: "Bicycle", settingsPolicyId: policyId,
    feeLovelace: datum.feeLovelace, platformKeyHash: datum.platformKeyHash, nonce: "00".repeat(16),
    imageSha256: "12".repeat(32), expiresAtMs: (now + 3600) * 1000,
    reserveDurationMs: 900_000, principalLovelace: datum.principalLovelace,
  },
};
const coin = (quantity: string) => ({ unit: "lovelace", quantity });
const summary = (tx_hash: string, time = now) => ({ tx_hash, block_time: time });

function fixture() {
  const transactions = [summary(origin)];
  const requests: string[] = [];
  const io = new Map<string, { inputs: unknown[]; outputs: unknown[] }>();
  let time = now;
  let live = true;
  const provider = {
    async get(route: string) {
      requests.push(route);
      if (route === "blocks/latest") return { time };
      if (route.includes("/transactions?")) {
        const page = Number(new URLSearchParams(route.split("?")[1]).get("page"));
        return transactions.slice((page - 1) * 100, page * 100);
      }
      const [, id, field] = route.split("/");
      if (!io.has(id)) throw { status: 503 };
      if (field === "utxos") return io.get(id);
      return { hash: id, block: "ff".repeat(32), valid_contract: true };
    },
    async fetchAddressUTxOs(address: string) {
      requests.push("addresses/" + address + "/utxos");
      return live ? [{ input: ref, output: { amount: locked.amount, address } }] : [];
    },
  } as unknown as IFetcher;
  const app = new HoldAndSold({ network: "preprod", clock: "preprod", settings, provider });
  const locked = {
    address: app.address, output_index: 0, inline_datum: serializeData(reservationDatum(datum)),
    amount: [coin("50000000"), { unit: app.policyId + markerName(seedRef), quantity: "1" }],
    consumed_by_tx: null,
  };
  io.set(origin, { inputs: [], outputs: [locked] });
  const payout = (role: 0 | 1 | 2, address: string, quantity: string) => ({
    address, output_index: role, amount: [coin(quantity)], inline_datum: serializeData(taggedPayout(ref, role)),
  });
  function close(refund: boolean) {
    live = false;
    if (refund) time = now + 901;
    transactions.push(summary(closing, time));
    const outputs = refund ? [payout(2, buyer, "50000000")] :
      [payout(0, seller, "45000000"), payout(1, recipient, "5000000")];
    io.set(closing, { inputs: [{ tx_hash: origin, output_index: 0 }], outputs });
    return outputs;
  }
  return { app, io, transactions, requests, locked, close, time: (t: number) => { time = t; }, spend: () => { live = false; } };
}

describe("wallet history and public offer status", () => {
  it("reconstructs a sale without a receipt or consumed_by_tx, matching payment credentials locally", async () => {
    const { app, close, requests } = fixture();
    close(false);
    const baseBuyer = serializeAddressObj(pubKeyAddress("01".repeat(28), "ba".repeat(28)), 0);
    const entries = await app.listWalletReservations([stranger, baseBuyer]);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ role: "buyer", ref: origin + "#0", state: "released",
      closingTxHash: closing, createdAtMs: now * 1000, datum });
    expect((await app.listWalletReservations(seller))[0].role).toBe("seller");
    expect((await app.listWalletReservations([buyer, seller]))[0].role).toBe("both");
    expect(await app.listWalletReservations(stranger)).toEqual([]);
    expect(await app.queryOfferStatus(offer)).toBe("sold");
    expect(requests.every(route => ![baseBuyer, buyer, seller, stranger].some(addr => route.includes(addr)))).toBe(true);
  });

  it("keeps a deposit reserved until the refund is confirmed, then reopens an unexpired offer", async () => {
    const f = fixture();
    expect(await f.app.queryOfferStatus(offer)).toBe("reserved");
    f.time(now + 900);
    expect((await f.app.listWalletReservations(buyer))[0].state).toBe("refundable");
    expect(await f.app.queryOfferStatus(offer)).toBe("reserved");
    f.close(true);
    expect((await f.app.listWalletReservations(buyer))[0]).toMatchObject({ state: "refunded", closingTxHash: closing });
    expect(await f.app.queryOfferStatus(offer)).toBe("available");
    f.time(now + 3600);
    expect(await f.app.queryOfferStatus(offer)).toBe("expired");
  });

  it("does not attribute a copied offer identifier to a different seller or amount", async () => {
    const { app } = fixture();
    expect(await app.queryOfferStatus({ ...offer, terms: { ...offer.terms, sellerAddress: stranger } })).toBe("available");
    expect(await app.queryOfferStatus({ ...offer, terms: { ...offer.terms, principalLovelace: 51_000_000n } })).toBe("available");
    await expect(app.queryOfferStatus({ ...offer, terms: { ...offer.terms, network: "yaci" } })).rejects.toMatchObject({ code: "wrong_network" });
  });

  it("never treats missing evidence or a misdirected payment as a successful sale", async () => {
    const f = fixture();
    f.spend();
    expect(await f.app.queryOfferStatus(offer)).toBe("unknown");
    const outputs = f.close(false);
    outputs[1].address = stranger;
    expect(await f.app.queryOfferStatus(offer)).toBe("unknown");
    const [entry] = await f.app.listWalletReservations(seller);
    expect(entry.state).toBe("spent_unknown");
    expect(entry.closingTxHash).toBeUndefined();
  });

  it("skips unrelated deposits and follows every page of script transactions", async () => {
    const { app, transactions, requests, io } = fixture();
    for (let i = 0; i < 100; i++) {
      const id = i.toString(16).padStart(64, "0");
      transactions.unshift(summary(id, now - i));
      io.set(id, { inputs: [], outputs: [{ address: app.address, amount: [coin("50000000")], output_index: 0 }] });
    }
    expect(await app.listWalletReservations(seller)).toHaveLength(1);
    expect(requests.some(path => path.includes("page=2&order=asc"))).toBe(true);
    io.delete(origin);
    await expect(app.listWalletReservations(buyer)).rejects.toMatchObject({ code: "provider_unavailable" });
  });

  it("rejects stale snapshots, duplicate pages and requests cancelled by a wallet change", async () => {
    const f = fixture();
    f.transactions.length = 0;
    await expect(f.app.queryOfferStatus(offer)).rejects.toMatchObject({ code: "provider_unavailable" });
    f.spend();
    expect(await f.app.listWalletReservations(seller)).toEqual([]);
    expect(await f.app.queryOfferStatus(offer)).toBe("available");
    f.transactions.push(summary(origin), summary(origin));
    await expect(f.app.listWalletReservations(seller)).rejects.toMatchObject({ code: "provider_unavailable" });
    const abort = new AbortController();
    abort.abort();
    await expect(f.app.listWalletReservations(seller, abort.signal)).rejects.toMatchObject({ name: "AbortError" });
  });
});
