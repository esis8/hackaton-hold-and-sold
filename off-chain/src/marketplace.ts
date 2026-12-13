import type { IFetcher, UTxO } from "@meshsdk/core";
import type { SignedOffer } from "./offer.js";
import { HoldAndSold, type PreviousOffer } from "./reservation.js";
import { readReservationSettings, type ReservationSettingsRef } from "./reserve-settings.js";

export { verifyPaymentSignature, verifySignedOffer, paymentAddress, imageHash } from "./offer.js";

const base = "https://cardano-preprod.blockfrost-m1.dmtr.host/api/v0/";
type Row = {
  tx_hash: string; output_index: number; address: string;
  amount: UTxO["output"]["amount"]; inline_datum?: string;
};

// Use only the contract and Settings addresses. Never ask the indexer for a seller's wallet.
function indexer(key: string, signal: AbortSignal, upstream: typeof fetch) {
  async function get(path: string) {
    signal.throwIfAborted();
    const response = await upstream(base + path, {
      headers: { project_id: key, accept: "application/json" }, signal, redirect: "error",
    });
    if (response.status === 404 && path.startsWith("addresses/")) throw Object.assign(new Error("Address not indexed"), { status: 404 });
    if (!response.ok) throw new Error("Preprod read failed.");
    return response.json();
  }
  async function fetchAddressUTxOs(address: string, unit?: string) {
    const result: UTxO[] = [];
    for (let page = 1; ; page++) {
      const path = "addresses/" + address + "/utxos" + (unit ? "/" + unit : "") + "?count=100&page=" + page;
      let rows: Row[];
      try {
        rows = await get(path) as Row[];
      } catch (error) {
        if (page === 1 && (error as { status?: number }).status === 404) return [];
        throw error;
      }
      if (!Array.isArray(rows) || rows.length > 100) throw new Error("Incomplete output page.");
      for (const row of rows) {
        if (row.address !== address || !Array.isArray(row.amount) || !/^[0-9a-f]{64}$/.test(row.tx_hash) ||
          !Number.isSafeInteger(row.output_index)) throw new Error("Invalid indexed output.");
        result.push({
          input: { txHash: row.tx_hash, outputIndex: row.output_index },
          output: { address, amount: row.amount, plutusData: row.inline_datum ?? undefined },
        });
      }
      if (rows.length < 100) return result;
    }
  }
  return { get, fetchAddressUTxOs };
}

export async function readMarketStatus(
  offers: SignedOffer[], settings: ReservationSettingsRef, key: string, upstream = fetch,
  previous?: PreviousOffer,
) {
  if (!key) throw new Error("Missing Preprod configuration.");
  const signal = AbortSignal.timeout(20_000);
  const provider = indexer(key, signal, upstream);
  const genesis = await provider.get("genesis") as { network_magic?: number; networkMagic?: number };
  if (String(genesis.network_magic ?? genesis.networkMagic) !== "1") throw new Error("Expected Preprod.");
  const reader = provider as unknown as IFetcher;
  const protocol = new HoldAndSold({ network: "preprod", clock: "preprod", settings, provider: reader });
  const snapshot = await protocol.queryOfferStatuses(offers, signal, previous);
  const { now, results } = snapshot;
  if (Math.abs(Date.now() - now) > 300_000) throw new Error("Stale Preprod index.");
  if (results.some(row => row.status === "available")) {
    // Historical sales and reservations remain valid even when Settings changes.
    const active = await readReservationSettings(reader, settings).catch(() => undefined);
    results.forEach((result, i) => {
      const terms = offers[i].terms;
      if (result.status === "available" && (!active || terms.feeLovelace !== active.terms.feeLovelace ||
        terms.platformKeyHash !== active.terms.platformKeyHash)) result.status = "unknown";
    });
  }
  return snapshot;
}
