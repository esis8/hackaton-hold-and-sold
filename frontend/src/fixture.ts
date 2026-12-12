import { holdAndSoldFixtureV1 as fixture } from "hold-and-sold-off-chain/fixture";
import { ProtocolError, type Confirmation, type Receipt, type ReservationDatum, type ReservationQuery, type SignedOffer } from "hold-and-sold-off-chain";
import type { Action, Quote } from "./operation";

export { fixture };
const delay = 1700;
const sentAt = new Map<string, number>();

function datumFor(item: typeof fixture.reservations[number]): ReservationDatum {
  return {
    offerId: item.offerId,
    seedRef: { txHash: (item.settingsVersion === "A" ? "a0" : "b0").repeat(32), outputIndex: 0 },
    buyer: fixture.wallets.buyer,
    seller: fixture.wallets.seller,
    principalLovelace: BigInt(item.principalLovelace),
    feeLovelace: BigInt(item.feeLovelace),
    deadlineMs: item.deadlineMs,
    platformKeyHash: item.platformKeyHash,
  };
}

export function fixtureQuote(action: Action, offer?: SignedOffer, reservation?: ReservationQuery): Quote {
  const item = fixture.reservations.find((entry) =>
    entry.offerId === offer?.offerId || entry.receipt.ref === reservation?.ref);
  if (!item) throw new ProtocolError("invalid_reservation", "This receipt does not belong to the simulation.");
  if (action === "release" && reservation?.state !== "reserved" ||
    action === "refund" && reservation?.state !== "refundable") {
    throw new ProtocolError("invalid_validity", "This action is unavailable in the current simulation state.");
  }
  return {
    action,
    simulation: true,
    tx: "",
    txHash: action === "reserve" ? item.receipt.ref.split("#")[0] : item.receipt.closingTxHash,
    reservationRef: item.receipt.ref,
    networkFeeLovelace: 240000n,
    datum: datumFor(item),
  };
}

export function fixtureSend(hash: string) {
  sentAt.set(hash, Date.now());
  return hash;
}

export async function fixtureConfirmation(hash: string): Promise<Confirmation> {
  const start = sentAt.get(hash);
  return start !== undefined && Date.now() - start < delay ? { state: "pending" } : { state: "confirmed", txHash: hash };
}

export async function fixtureReservation(receipt: Receipt, expectedOfferId?: string): Promise<ReservationQuery> {
  const item = fixture.reservations.find((entry) => entry.receipt.ref === receipt.ref);
  if (!item) return { ref: receipt.ref, state: "unknown" };
  if (expectedOfferId && expectedOfferId !== item.offerId) throw new ProtocolError("invalid_reservation", "The reservation does not match the offer.");
  const datum = datumFor(item);
  if (receipt.closingTxHash) {
    if (receipt.closingTxHash !== item.receipt.closingTxHash) return { ref: receipt.ref, datum, state: "spent_unknown" };
    const confirmation = await fixtureConfirmation(receipt.closingTxHash);
    if (confirmation.state === "confirmed") {
      return {
        ref: receipt.ref, datum, closingTxHash: receipt.closingTxHash,
        state: item.settingsVersion === "A" ? "released" : "refunded",
      };
    }
  }
  return { ref: receipt.ref, datum, state: item.settingsVersion === "A" ? "reserved" : "refundable" };
}
