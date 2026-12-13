import { parseReservationRef, ProtocolError, type Receipt, type TestNetwork } from "hold-and-sold-off-chain";

const encoder = new TextEncoder();
export const maxLinkBytes = 6144;
export const hashPattern = /^[a-f0-9]{64}$/;

// Keep the signed fragment for the protocol. Public links resolve against the verified catalog.
export function publicOfferPath(offerId: string) {
  return "/o/" + offerId.slice(0, 32);
}

export function shareUrl(fragment: string, pathname = "/"): string {
  const url = new URL(pathname, location.origin);
  url.hash = fragment;
  if (encoder.encode(url.href).length > maxLinkBytes) {
    throw new ProtocolError("invalid_offer", "The link exceeds 6 KiB. Choose a simpler photo and sign again.");
  }
  return url.href;
}

export function receiptFragment(receipt: Receipt): string {
  parseReservationRef(receipt.ref);
  return "#hsr1=" + receipt.network + ":" + encodeURIComponent(receipt.ref) +
    (receipt.closingTxHash ? ":" + receipt.closingTxHash : "");
}

export function readReceipt(value: string, network: TestNetwork): Receipt {
  const input = value.trim();
  let fragment = input;
  if (/^https?:\/\//i.test(input)) {
    try {
      fragment = new URL(input).hash;
    } catch {
      throw new ProtocolError("invalid_reservation", "Invalid receipt link");
    }
  }
  if (!fragment.startsWith("#hsr1=")) {
    parseReservationRef(fragment);
    return { version: 1, network, ref: fragment };
  }
  const match = /^#hsr1=(preprod|yaci):([a-f0-9]{64})%23(0|[1-9]\d{0,4})(?::([a-f0-9]{64}))?$/.exec(fragment);
  if (!match) throw new ProtocolError("invalid_reservation", "Invalid v1 receipt");
  if (match[1] !== network) throw new ProtocolError("wrong_network", "This receipt belongs to a different network");
  const ref = match[2] + "#" + match[3];
  parseReservationRef(ref);
  return { version: 1, network, ref, closingTxHash: match[4] };
}

export function toLovelace(input: string): bigint {
  const parts = /^(0|[1-9]\d{0,13})(?:\.(\d{1,6}))?$/.exec(input.trim());
  if (!parts) throw new ProtocolError("invalid_offer", "Enter a tADA price with up to six decimal places. Use a decimal point and leave out commas.");
  return BigInt(parts[1]) * 1_000_000n + BigInt((parts[2] ?? "").padEnd(6, "0"));
}

export function tada(amount: bigint): string {
  const whole = (amount / 1_000_000n).toLocaleString("en-US");
  const tail = (amount % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  return whole + (tail ? "." + tail : "") + " tADA";
}

export function dateTime(milliseconds: number): string {
  return new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "medium" }).format(milliseconds);
}
