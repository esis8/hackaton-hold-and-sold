export type TestNetwork = "yaci" | "preprod";

export type ProtocolErrorCode =
  | "invalid_offer" | "invalid_signature" | "offer_expired" | "terms_changed"
  | "wrong_network" | "invalid_reservation" | "unauthorized" | "invalid_validity"
  | "insufficient_funds" | "insufficient_collateral" | "wallet_declined"
  | "already_spent" | "provider_unavailable";

export class ProtocolError extends Error {
  constructor(readonly code: ProtocolErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "ProtocolError";
  }
}

export type ReservationRef = Readonly<{ txHash: string; outputIndex: number }>;

export function formatReservationRef(ref: ReservationRef): string {
  const text = ref.txHash + "#" + ref.outputIndex;
  parseReservationRef(text);
  return text;
}

export function parseReservationRef(text: string): ReservationRef {
  const match = /^([0-9a-f]{64})#(0|[1-9][0-9]{0,4})$/.exec(text);
  if (!match || Number(match[2]) > 65_535) throw new ProtocolError("invalid_reservation", "Referencia UTxO inválida");
  return { txHash: match[1], outputIndex: Number(match[2]) };
}
