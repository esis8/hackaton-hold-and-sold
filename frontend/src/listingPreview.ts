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

// Session links include public listings and relist aliases. Only Unlisted links need a durable local copy.
function localPrefix(wallet: ConnectedWallet) {
  return "hold-and-sold/preprod/unlisted-v1/" + accountId(wallet) + "/";
}

type StoredLink = { fragment: string; signedAtMs?: number; synced?: boolean };

function storedLink(name: string): StoredLink | undefined {
  try {
    const row = JSON.parse(localStorage.getItem(name) ?? "null") as StoredLink | null;
    if (row && typeof row.fragment === "string" && row.fragment.startsWith("#hs1=")) return row;
  } catch { /* A damaged entry must not hide the other listings. */ }
}

export function keepUnlisted(wallet: ConnectedWallet, offer: SignedOffer, fragment: string, signedAtMs?: number, synced = false) {
  if (__FIXTURE_MODE__ || offer.terms.sellerAddress !== wallet.address) return false;
  const name = localPrefix(wallet) + offer.offerId;
  const old = storedLink(name);
  try {
    localStorage.setItem(name, JSON.stringify({
      fragment, signedAtMs: signedAtMs ?? old?.signedAtMs, synced: synced || old?.synced === true,
    }));
    return true;
  } catch { return false; }
}

export function rememberSellerLink(wallet: ConnectedWallet, id: string, fragment: string) {
  try { sessionStorage.setItem(sellerLinkPrefix + key(id, wallet), fragment); } catch { /* Optional for private browsing. */ }
}

export function sellerLink(wallet: ConnectedWallet, id: string) {
  try {
    const session = sessionStorage.getItem(sellerLinkPrefix + key(id, wallet));
    return session ?? storedLink(localPrefix(wallet) + id)?.fragment;
  } catch { return undefined; }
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
  const offers = new Map<string, StoredLink & { offer: SignedOffer; previouslyPublic: boolean }>();
  const prefix = localPrefix(wallet);
  const validTime = (value: number | undefined, offer: SignedOffer) =>
    value && Number.isSafeInteger(value) && value > 0 && value < offer.terms.expiresAtMs ? value : undefined;
  for (const name of Object.keys(localStorage).filter(key => key.startsWith(prefix))) {
    signal.throwIfAborted();
    const row = storedLink(name);
    if (!row) continue;
    const offer = await verifyOffer(row.fragment).catch(() => undefined);
    if (offer?.terms.sellerAddress === wallet.address && name === prefix + offer.offerId) {
      offers.set(offer.offerId, { offer, fragment: row.fragment, previouslyPublic: false,
        signedAtMs: validTime(row.signedAtMs, offer), synced: row.synced === true });
    }
  }
  for (const name of Object.keys(sessionStorage).filter(key => key.startsWith(sellerLinkPrefix))) {
    signal.throwIfAborted();
    const fragment = sessionStorage.getItem(name);
    if (!fragment?.startsWith("#hs1=")) continue;
    const offer = await verifyOffer(fragment).catch(() => undefined);
    if (!offer || offer.terms.sellerAddress !== wallet.address || name !== sellerLinkPrefix + key(offer.offerId, wallet)) continue;
    const signedAtMs = validTime(Number(sessionStorage.getItem(timingKey(wallet, offer.offerId))), offer);
    const previouslyPublic = sessionStorage.getItem(sellerLinkPrefix + "public/" + key(offer.offerId, wallet)) === "1";
    if (!offers.has(offer.offerId)) {
      offers.set(offer.offerId, { offer, fragment, signedAtMs, previouslyPublic });
      if (signedAtMs && !previouslyPublic) keepUnlisted(wallet, offer, fragment, signedAtMs);
    }
  }
  return Array.from(offers.values());
}
