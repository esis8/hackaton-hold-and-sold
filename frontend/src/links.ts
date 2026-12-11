import { parseReservationRef, ProtocolError, type Receipt, type TestNetwork } from "hold-and-sold-off-chain";

const encoder = new TextEncoder();
export const maxLinkBytes = 6144;
export const hashPattern = /^[a-f0-9]{64}$/;

export function shareUrl(fragment: string, pathname = "/"): string {
  const url = new URL(pathname, location.origin);
  url.hash = fragment;
  if (encoder.encode(url.href).length > maxLinkBytes) {
    throw new ProtocolError("invalid_offer", "El enlace supera 6 KiB. Elegí una foto más simple y volvé a firmar.");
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
      throw new ProtocolError("invalid_reservation", "El enlace del comprobante es inválido");
    }
  }
  if (!fragment.startsWith("#hsr1=")) {
    parseReservationRef(fragment);
    return { version: 1, network, ref: fragment };
  }
  const match = /^#hsr1=(preprod|yaci):([a-f0-9]{64})%23(0|[1-9]\d{0,4})(?::([a-f0-9]{64}))?$/.exec(fragment);
  if (!match) throw new ProtocolError("invalid_reservation", "El comprobante v1 es inválido");
  if (match[1] !== network) throw new ProtocolError("wrong_network", "El comprobante pertenece a otra red");
  const ref = match[2] + "#" + match[3];
  parseReservationRef(ref);
  return { version: 1, network, ref, closingTxHash: match[4] };
}

export function toLovelace(input: string): bigint {
  const parts = /^(0|[1-9]\d{0,13})(?:[.,](\d{1,6}))?$/.exec(input.trim());
  if (!parts) throw new ProtocolError("invalid_offer", "Ingresá un precio en tADA con hasta seis decimales");
  return BigInt(parts[1]) * 1_000_000n + BigInt((parts[2] ?? "").padEnd(6, "0"));
}

export function tada(amount: bigint): string {
  const whole = (amount / 1_000_000n).toLocaleString("es-AR");
  const tail = (amount % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  return whole + (tail ? "," + tail : "") + " tADA";
}

export function dateTime(milliseconds: number): string {
  return new Intl.DateTimeFormat("es-AR", { dateStyle: "medium", timeStyle: "medium" }).format(milliseconds);
}
