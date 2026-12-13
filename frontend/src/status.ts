import type { ReservationStatus } from "hold-and-sold-off-chain";
import { SettingsConfigurationError } from "./preprod";
import { WalletChanged } from "./wallet";

export const statuses: Record<ReservationStatus, { label: string; description: string; tone: string }> = {
  reserved: { label: "Reservation confirmed", description: "The funds are locked. The buyer can release payment after inspecting the item.", tone: "reserved" },
  refundable: { label: "Reservation expired", description: "The buyer can claim a full refund. A separate network fee applies.", tone: "amber" },
  released: { label: "Payment confirmed", description: "The blockchain confirms payment to the seller and the platform. The seller can now hand over the item.", tone: "green" },
  refunded: { label: "Refund confirmed", description: "The blockchain confirms that the buyer received the full reserved amount.", tone: "refunded" },
  spent_unknown: { label: "Output spent", description: "Payment or refund still needs verification. Refresh or open the final receipt with its closing transaction hash.", tone: "amber" },
  unknown: { label: "Status unknown", description: "The provider may still be indexing the reservation or may be offline. Check the reference and refresh.", tone: "amber" },
};

export function humanError(error: unknown, fallback: string, reviewingOffer = false): string {
  if (error instanceof SettingsConfigurationError) return error.message;
  const code = (error as { code?: string } | null)?.code;
  if (error instanceof Error) {
    if (code === "offer_expired") return error.message + " Ask the seller for a new offer.";
    if (reviewingOffer && code === "terms_changed") return error.message + " If the listing is out of date, ask the seller for a new link.";
    if (reviewingOffer && (code === "invalid_signature" || code === "invalid_offer")) return error.message + " Check the link or request a new one.";
    if (code === "already_spent" || code === "invalid_validity") return error.message + " Refresh the receipt.";
    if (code === "insufficient_collateral") return "Insufficient collateral. Prepare a UTxO containing only tADA and try again.";
    if (code === "insufficient_funds") return error.message + " Check your test balance and the network fee.";
    if (code && /^[a-z_]+$/.test(code)) return error.message;
    if (error instanceof WalletChanged) return error.message;
  }
  return fallback;
}
