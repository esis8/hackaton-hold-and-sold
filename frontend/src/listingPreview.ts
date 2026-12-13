import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex } from "@noble/hashes/utils";
import type { SignedOffer } from "hold-and-sold-off-chain";
import { imageSource } from "./photo";
import { verifyOffer } from "./runtime";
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

function timingKey(wallet: ConnectedWallet, offerId: string) {
  return sellerLinkPrefix + "time/" + key(offerId, wallet);
}

export function rememberSigningTime(wallet: ConnectedWallet, offerId: string, time: number) {
  try { sessionStorage.setItem(timingKey(wallet, offerId), String(time)); } catch { /* Optional display metadata. */ }
}

export function rememberPublicItem(wallet: ConnectedWallet, offerId: string) {
  try { sessionStorage.setItem(sellerLinkPrefix + "public/" + key(offerId, wallet), "1"); } catch { /* Optional display metadata. */ }
}

// Only return signed offers stored under the active seller's own offer ID, never a relisting alias.
export async function savedSellerOffers(wallet: ConnectedWallet, signal: AbortSignal) {
  const offers: { offer: SignedOffer; fragment: string; signedAtMs?: number; previouslyPublic: boolean }[] = [];
  const keys = Object.keys(sessionStorage).filter(name => name.startsWith(sellerLinkPrefix));
  for (const name of keys) {
    signal.throwIfAborted();
    const fragment = sessionStorage.getItem(name);
    if (!fragment?.startsWith("#hs1=")) continue;
    const offer = await verifyOffer(fragment).catch(() => undefined);
    if (offer?.terms.sellerAddress === wallet.address && name === sellerLinkPrefix + key(offer.offerId, wallet)) {
      const time = Number(sessionStorage.getItem(timingKey(wallet, offer.offerId)));
      const signedAtMs = Number.isSafeInteger(time) && time > 0 && time < offer.terms.expiresAtMs ? time : undefined;
      const previouslyPublic = sessionStorage.getItem(sellerLinkPrefix + "public/" + key(offer.offerId, wallet)) === "1";
      offers.push({ offer, fragment, signedAtMs, previouslyPublic });
    }
  }
  return offers;
}
