import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex } from "@noble/hashes/utils";
import type { SignedOffer } from "hold-and-sold-off-chain";
import { imageSource } from "./photo";
import { accountId, sellerLinkPrefix } from "./walletSession";
import type { ConnectedWallet } from "./wallet";

type Preview = { title: string; photo: string };
function key(id: string, wallet: ConnectedWallet) {
  const scope = new TextEncoder().encode(accountId(wallet) + "/" + id);
  return "hold-and-sold/listing-v2/" + bytesToHex(sha256(scope));
}

// Keep only presentation data from a verified offer. Payment data always comes from the ledger.
export function rememberListing({ offerId, terms, image }: SignedOffer, wallet: ConnectedWallet, fragment?: string) {
  if (__FIXTURE_MODE__) return;
  if (fragment && terms.sellerAddress === wallet.address) {
    rememberSellerLink(wallet, offerId, fragment);
  }
  try {
    localStorage.setItem(key(offerId, wallet), JSON.stringify({ title: terms.title, photo: imageSource(image) }));
  } catch {
    // Listing previews are optional in private browsing.
  }
}

export function listingPreview(offerId: string, wallet: ConnectedWallet): Preview | undefined {
  try {
    // Only verified participant history can request a legacy presentation preview.
    const stored = localStorage.getItem(key(offerId, wallet)) ?? localStorage.getItem("hold-and-sold/listing-v1/" + offerId);
    const value = JSON.parse(stored ?? "null") as Preview | null;
    if (value && typeof value.title === "string" && value.title.length <= 120 &&
      typeof value.photo === "string" && /^data:image[/](?:webp|jpeg);base64,[A-Za-z0-9+/=]{1,2732}$/.test(value.photo)) return value;
  } catch {
    // Missing and invalid local previews use the same fallback.
  }
}

// Only the seller's tab needs the full signed link. Verify it again before using it.
export function rememberSellerLink(wallet: ConnectedWallet, id: string, fragment: string) {
  try { sessionStorage.setItem(sellerLinkPrefix + key(id, wallet), fragment); } catch { /* Optional for private browsing. */ }
}

export function sellerLink(wallet: ConnectedWallet, id: string) {
  try { return sessionStorage.getItem(sellerLinkPrefix + key(id, wallet)) ?? undefined; } catch { return undefined; }
}
