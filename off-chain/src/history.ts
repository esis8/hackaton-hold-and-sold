import type { IFetcher, UTxO } from "@meshsdk/core";
import { formatReservationRef, ProtocolError, type ReservationRef } from "./protocol-types.js";
import { indexedTime } from "./reserve-settings.js";
import { decodeReservationDatum, markerName, type ReservationDatum } from "./reservation-codec.js";
import type { ReservationQuery } from "./reservation.js";

export type WalletReservation = HistoryEntry & { role: "buyer" | "seller" | "both" };
export type OfferStatus = "available" | "reserved" | "sold" | "expired" | "unknown";

type HistoryEntry = ReservationQuery & { createdAtMs: number; datum: ReservationDatum };
type Contract = { provider: IFetcher; address: string; policyId: string };
type Summary = { tx_hash: string; block_time: number };
type Input = { tx_hash: string; output_index: number; collateral?: boolean; reference?: boolean };
type Output = {
  address: string; output_index: number; amount: UTxO["output"]["amount"];
  inline_datum?: string | null; collateral?: boolean; consumed_by_tx?: string | null;
};
type Movement = { inputs: Input[]; outputs: Output[] };
type Identify = (ref: ReservationRef, datum: ReservationDatum, outputs: UTxO[]) => "released" | "refunded" | undefined;

const hash = /^[0-9a-f]{64}$/;
const pageSize = 100;

function ensure(condition: unknown): asserts condition {
  if (!condition) throw new ProtocolError("provider_unavailable", "Incomplete reservation history. Refresh to try again.");
}

// Oldest first keeps page boundaries stable when a new block arrives during a scan.
async function transactionList(contract: Contract, signal?: AbortSignal): Promise<Summary[]> {
  const seen = new Set<string>();
  const transactions: Summary[] = [];
  for (let page = 1; ; page++) {
    signal?.throwIfAborted();
    let rows: unknown;
    try {
      rows = await contract.provider.get(
        "addresses/" + contract.address + "/transactions?count=" + pageSize + "&page=" + page + "&order=asc",
      );
    } catch (error) {
      const response = error as { status?: number; status_code?: number };
      if (page === 1 && (response?.status ?? response?.status_code) === 404) return [];
      throw error;
    }
    ensure(Array.isArray(rows) && rows.length <= pageSize);
    for (const row of rows) {
      ensure(row && hash.test(row.tx_hash) && !seen.has(row.tx_hash) &&
        Number.isSafeInteger(row.block_time) && row.block_time > 0);
      seen.add(row.tx_hash);
      transactions.push(row);
    }
    if (rows.length < pageSize) return transactions;
  }
}

async function inBatches<T, R>(items: T[], read: (item: T) => Promise<R>, signal?: AbortSignal) {
  const result: R[] = [];
  for (let i = 0; i < items.length; i += 3) {
    signal?.throwIfAborted();
    result.push(...await Promise.all(items.slice(i, i + 3).map(read)));
  }
  signal?.throwIfAborted();
  return result;
}

function asUtxo(txHash: string, output: Output): UTxO {
  return {
    input: { txHash, outputIndex: output.output_index },
    output: { address: output.address, amount: output.amount, plutusData: output.inline_datum ?? undefined },
  };
}

function reservation(output: Output, contract: Contract) {
  if (output.collateral || output.address !== contract.address) return;
  ensure(Array.isArray(output.amount));
  const token = output.amount.find(asset => asset.unit.startsWith(contract.policyId));
  // Anyone can send unrelated assets to the script. Only an authenticated marker identifies a reservation.
  if (!token) return;
  ensure(output.inline_datum && output.amount.length === 2 && token.quantity === "1");
  const datum = decodeReservationDatum(output.inline_datum);
  ensure(token.unit === contract.policyId + markerName(datum.seedRef) &&
    output.amount.some(asset => asset.unit === "lovelace" && asset.quantity === String(datum.principalLovelace)));
  return datum;
}

export async function readHistory(
  contract: Contract,
  include: (datum: ReservationDatum) => boolean,
  identify: Identify,
  signal?: AbortSignal,
): Promise<{ entries: HistoryEntry[]; now: number }> {
  const { provider, address } = contract;
  try {
    const transactions = await transactionList(contract, signal);
    const ledger = new Map<string, Movement>();
    const spends = new Map<string, string>();
    const candidates: { ref: ReservationRef; datum: ReservationDatum; createdAtMs: number; consumed?: string | null }[] = [];
    const markers = new Set<string>();
    const movements = await inBatches(transactions, async row => {
      const io: Movement = await provider.get("txs/" + row.tx_hash + "/utxos");
      ensure(io && Array.isArray(io.inputs) && Array.isArray(io.outputs) && io.outputs.length);
      return { row, io };
    }, signal);

    for (const { row, io } of movements) {
      ledger.set(row.tx_hash, io);
      for (const input of io.inputs) {
        if (input.collateral || input.reference) continue;
        const key = formatReservationRef({ txHash: input.tx_hash, outputIndex: input.output_index });
        ensure(!spends.has(key));
        spends.set(key, row.tx_hash);
      }
      for (const output of io.outputs) {
        const datum = reservation(output, contract);
        if (!datum) continue;
        const ref = { txHash: row.tx_hash, outputIndex: output.output_index };
        markers.add(formatReservationRef(ref));
        if (include(datum)) candidates.push({ ref, datum, createdAtMs: row.block_time * 1000, consumed: output.consumed_by_tx });
      }
    }

    const live = new Set<string>();
    const unspent = await provider.fetchAddressUTxOs(address);
    for (const utxo of unspent) {
      if (!utxo.output.amount.some(asset => asset.unit.startsWith(contract.policyId))) continue;
      const key = formatReservationRef(utxo.input);
      // Do not advertise availability if the address index and transaction index disagree.
      ensure(markers.has(key) && !spends.has(key));
      live.add(key);
    }
    const now = await indexedTime(provider);
    const confirmations = new Map<string, Promise<boolean>>();
    function confirmed(id: string) {
      let result = confirmations.get(id);
      if (!result) {
        result = provider.get("txs/" + id).then((tx: { hash: string; block: string; valid_contract?: boolean }) => {
          ensure(tx?.hash === id && hash.test(tx.block));
          return tx.valid_contract === true;
        });
        confirmations.set(id, result);
      }
      return result;
    }
    const entries = await inBatches(candidates.reverse(), async (candidate): Promise<HistoryEntry> => {
      const { ref, datum, createdAtMs, consumed } = candidate;
      const key = formatReservationRef(ref);
      const base = { ref: key, datum, createdAtMs };
      ensure(await confirmed(ref.txHash));
      const close = spends.get(key);
      ensure(!consumed || consumed === close);
      if (live.has(key)) return { ...base, state: now >= datum.deadlineMs ? "refundable" : "reserved" };
      if (!close) return { ...base, state: "unknown" };
      const movement = ledger.get(close);
      ensure(movement && await confirmed(close));
      const outputs = movement.outputs.filter(o => !o.collateral).map(o => asUtxo(close, o));
      const state = identify(ref, datum, outputs);
      return state ? { ...base, state, closingTxHash: close } : { ...base, state: "spent_unknown" };
    }, signal);
    return { entries, now };
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof ProtocolError && error.code === "provider_unavailable") throw error;
    throw new ProtocolError("provider_unavailable", "Could not verify reservation history. Try again.", { cause: error });
  }
}
