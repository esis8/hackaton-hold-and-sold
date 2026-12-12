import { parseReservationRef, type Receipt, type TestNetwork, type UnsignedReservationTx } from "hold-and-sold-off-chain";
import { hashPattern } from "./links";

export type Action = "reserve" | "release" | "refund";
export type Quote = UnsignedReservationTx & { action: Action } & (
  { simulation: true } | { simulation?: false; walletAddress: string }
);
export type Pending = {
  action: Action;
  receipt: Receipt;
  hash: string;
  offerId?: string;
  fee: string;
  submission: "ambiguous" | "sent";
  account?: string;
};

const storageKey = "hold-and-sold/pending-v1";

export function pendingFrom(quote: Quote, network: TestNetwork, account?: string): Pending {
  return {
    account,
    action: quote.action,
    receipt: {
      version: 1, network, ref: quote.reservationRef,
      closingTxHash: quote.action === "reserve" ? undefined : quote.txHash,
    },
    hash: quote.txHash,
    offerId: quote.datum.offerId,
    fee: quote.networkFeeLovelace.toString(),
    submission: "ambiguous",
  };
}

export function readPending(network: TestNetwork): Pending | undefined {
  try {
    const value = JSON.parse(sessionStorage.getItem(storageKey) ?? "null") as Pending | null;
    if (!value || !["reserve", "release", "refund"].includes(value.action) ||
      !["ambiguous", "sent"].includes(value.submission) ||
      !hashPattern.test(value.hash) || !/^\d{1,20}$/.test(value.fee) ||
      value.receipt.version !== 1 || value.receipt.network !== network) return;
    const ref = parseReservationRef(value.receipt.ref);
    if (value.action === "reserve" ? ref.txHash === value.hash : value.receipt.closingTxHash === value.hash) return value;
  } catch {
    // A receipt remains shareable when the browser blocks storage.
  }
}

export function savePending(value?: Pending) {
  try {
    if (value) sessionStorage.setItem(storageKey, JSON.stringify(value));
    else sessionStorage.removeItem(storageKey);
  } catch {
    // Keep reconciliation available in the current session through in-memory state.
  }
}
