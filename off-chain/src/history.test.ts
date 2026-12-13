import { mConStr0, mConStr1, pubKeyAddress, scriptAddress, serializeAddressObj, serializeData, type IFetcher } from "@meshsdk/core";
import { readMarketStatus } from "./marketplace.js";
import { describe, expect, it, vi } from "vitest";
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
  let current = ref;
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
      return live ? [{ input: current, output: { amount: locked.amount, address } }] : [];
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
  return { app, io, transactions, requests, locked, close, open: (input: typeof ref) => { current = input; live = true; },
    time: (t: number) => { time = t; }, spend: () => { live = false; } };
}

describe("wallet history and public offer status", () => {
  it("reads one public history for several listings and never reports a refund as a sale", async () => {
    const f = fixture();
    const second = { ...offer, offerId: "aa".repeat(32) };
    expect(await f.app.queryOfferStatuses([offer, second])).toEqual({
      now: now * 1000, results: [{ status: "reserved", reservedUntilMs: deadlineMs }, { status: "available" }],
    });
    expect(f.requests.filter(path => path.includes("/transactions?"))).toHaveLength(1);
    f.close(true);
    expect((await f.app.queryOfferStatuses([offer])).results).toEqual([{ status: "available" }]);
    f.time(now + 3601);
    expect((await f.app.queryOfferStatuses([offer])).results).toEqual([{ status: "expired" }]);
  });

  it("checks the old refund and the fresh offer in a single scan, even without an original link", async () => {
    const f = fixture();
    const next = { ...offer, offerId: "dd".repeat(32), terms: { ...offer.terms, expiresAtMs: (now + 5000) * 1000 } };
    const previous = { sellerAddress: seller, offerId: offer.offerId,
      missingOfferExpiry: (deposit: number) => deposit + 3_600_000 };
    const check = (original?: SignedOffer) => f.app.queryOfferStatuses([next], undefined, { ...previous, original });
    expect((await check(offer)).canRelist).toBe(false);
    f.time(now + 900);
    expect((await check(offer)).canRelist).toBe(false);
    f.close(true);
    expect((await check(offer)).canRelist).toBe(false);
    expect((await check()).canRelist).toBe(false);
    const expired = { ...offer, terms: { ...offer.terms, expiresAtMs: (now + 850) * 1000 } };
    expect((await check(expired)).canRelist).toBe(true);
    f.time(now + 3600);
    f.requests.length = 0;
    expect(await check()).toEqual({ now: (now + 3600) * 1000, results: [{ status: "available" }], canRelist: true });
    expect(f.requests.filter(path => path.includes("/transactions?"))).toHaveLength(1);
    expect((await check(offer)).canRelist).toBe(true);
    expect((await check({ ...offer, terms: { ...offer.terms, principalLovelace: 1n } })).canRelist).toBe(false);
    expect((await check({ ...offer, terms: { ...offer.terms, network: "yaci" } })).canRelist).toBe(false);
    expect((await f.app.queryOfferStatuses([offer], undefined, previous)).canRelist).toBe(false);
    expect((await f.app.queryOfferStatuses([next], undefined, { ...previous, sellerAddress: stranger })).canRelist).toBe(false);
    expect((await f.app.queryOfferStatuses([next], undefined, { ...previous, offerId: "00".repeat(32) })).canRelist).toBe(false);
  });

  it("keeps a missing long-lived offer protected until the policy bound, failing closed without a policy", async () => {
    const f = fixture();
    f.close(true);
    const period = 30 * 86_400;
    const next = { ...offer, offerId: "dd".repeat(32), terms: { ...offer.terms, expiresAtMs: (now + period + 100) * 1000 } };
    const prior = { sellerAddress: seller, offerId: offer.offerId };
    const check = () => f.app.queryOfferStatuses([next], undefined, {
      ...prior, missingOfferExpiry: first => first + period * 1000,
    });
    for (const seconds of [7200, period - 1]) {
      f.time(now + seconds);
      expect((await check()).canRelist).toBe(false);
    }
    f.time(now + period);
    expect((await f.app.queryOfferStatuses([next], undefined, prior)).canRelist).toBe(false);
    expect((await check()).canRelist).toBe(true);
  });

  it("preserves a reservation made just before expiry until a confirmed close", async () => {
    const f = fixture();
    const short = { ...offer, terms: { ...offer.terms, expiresAtMs: (now + 1) * 1000 } };
    for (const time of [now + 1, now + 899, now + 900]) {
      f.time(time);
      expect(await f.app.queryOfferStatus(short)).toBe("reserved");
    }
    f.close(true);
    expect(await f.app.queryOfferStatus(short)).toBe("expired");
  });

  it("blocks an old refund after another deposit, a sale or an unidentified close", async () => {
    const f = fixture();
    f.close(true);
    const second = { txHash: "ec".repeat(32), outputIndex: 0 };
    const nextSeed = { txHash: "ae".repeat(32), outputIndex: 2 };
    f.transactions.push(summary(second.txHash, now + 3500));
    f.io.set(second.txHash, { inputs: [], outputs: [{
      ...f.locked, amount: [coin("50000000"), { unit: f.app.policyId + markerName(nextSeed), quantity: "1" }],
      inline_datum: serializeData(reservationDatum({ ...datum, seedRef: nextSeed, deadlineMs: (now + 4200) * 1000 })),
    }] });
    f.time(now + 3601);
    f.open(second);
    const next = { ...offer, offerId: "dd".repeat(32) };
    const check = async () => (await f.app.queryOfferStatuses([next], undefined, {
      offerId: offer.offerId, sellerAddress: seller, original: offer,
    })).canRelist;
    expect(await f.app.queryOfferStatus(offer)).toBe("reserved");
    expect(await check()).toBe(false);
    f.spend();
    expect(await f.app.queryOfferStatus(offer)).toBe("unknown");
    expect(await check()).toBe(false);
    const sale = "fd".repeat(32);
    f.transactions.push(summary(sale, now + 3601));
    const outputs = [seller, recipient].map((address, role) => ({
      address, output_index: role, amount: [coin(role ? "5000000" : "45000000")],
      inline_datum: serializeData(taggedPayout(second, role as 0 | 1)),
    }));
    f.io.set(sale, { inputs: [{ tx_hash: second.txHash, output_index: 0 }], outputs });
    expect(await f.app.queryOfferStatus(offer)).toBe("sold");
    expect(await check()).toBe(false);
    outputs[0].amount = [coin("1")];
    expect(await f.app.queryOfferStatus(offer)).toBe("unknown");
    expect(await check()).toBe(false);
  });

  it("checks the indexed network, active fee, freshness and marker payouts before reporting market status", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now * 1000);
    try {
      const f = fixture();
      let magic = 1;
      let fee = 5_000_000n;
      let blockTime = now;
      let outage = false;
      const other = { ...offer, offerId: "ab".repeat(32) };
      const upstream: typeof fetch = async (url, init) => {
        const path = String(url).split("/api/v0/")[1];
        expect(new Headers(init?.headers).get("project_id")).toBe("simulated");
        expect(path).not.toContain(seller);
        if (outage) return new Response(null, { status: 503 });
        if (path === "genesis") return Response.json({ network_magic: magic });
        if (path === "blocks/latest") return Response.json({ time: blockTime });
        if (path.startsWith("addresses/" + settings.address + "/utxos/")) {
          const terms = mConStr0([mConStr0([fee, datum.platformKeyHash])]);
          return Response.json([{
            address: settings.address, tx_hash: "ce".repeat(32), output_index: 0,
            amount: [coin("2000000"), { unit: settings.policyId + settings.tokenName, quantity: "1" }],
            inline_datum: serializeData(mConStr0([terms, mConStr1([]), mConStr1([])])),
          }]);
        }
        if (path.includes("/transactions?")) return Response.json(f.transactions);
        if (path.includes("/utxos?")) return Response.json(f.transactions.length === 1 ? [{ ...f.locked, tx_hash: origin }] : []);
        const [, id, field] = path.split("/");
        return Response.json(field ? f.io.get(id) : { hash: id, block: "ff".repeat(32), valid_contract: true });
      };
      const read = () => readMarketStatus([offer, other], settings, "simulated", upstream);
      expect((await read()).results).toEqual([{ status: "reserved", reservedUntilMs: deadlineMs }, { status: "available" }]);
      const outputs = f.close(false);
      expect((await read()).results[0]).toEqual({ status: "sold" });
      fee++;
      expect((await read()).results).toEqual([{ status: "sold" }, { status: "unknown" }]);
      outputs[0].amount = [coin("1")];
      expect((await read()).results[0]).toEqual({ status: "unknown" });
      blockTime -= 301;
      await expect(read()).rejects.toThrow("Stale");
      magic = 2;
      await expect(read()).rejects.toThrow("Preprod");
      outage = true;
      await expect(read()).rejects.toThrow();
    } finally {
      vi.useRealTimers();
    }
  });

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
