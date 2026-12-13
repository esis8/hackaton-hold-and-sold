import { encodeOfferFragment, offerPayloadHex, verifySignedOffer, type OfferImage, type OfferTerms, type Receipt, type SignedOffer } from "hold-and-sold-off-chain";
import { chain, chainTime, currentTerms, walletReservations } from "./preprod";
import { checkIdentity, signOffer, WalletChanged, type ConnectedWallet } from "./wallet";
import { consentPayload, fingerprint, photoReference, readCapability, type ListingData, type LinkData, type ProfileData } from "../server/marketplaceMessage.mjs";
import { MAX_CLOCK_DRIFT_MS, PUBLIC_VALIDITY_MS, listingExpiry, missingOfferExpiry } from "../server/marketplaceValidity.mjs";
export { PUBLIC_VALIDITY_MS, DEFAULT_UNLISTED_MINUTES, MAX_UNLISTED_MINUTES, UNLISTED_MINUTES, listingExpiry } from "../server/marketplaceValidity.mjs";

export type PublicProfileInput = {
  displayName: string;
  username: string;
  area?: string;
  bio?: string;
  photo?: OfferImage;
  photoRef?: string;
  showListings: boolean;
};
export type PublicProfile = PublicProfileInput & { sellerAddress: string; createdAtMs: number };
export type MarketListing = {
  profile: PublicProfile;
  offer: SignedOffer;
  fragment: string;
  publishedAtMs: number;
  status: "available" | "reserved" | "sold" | "expired" | "unknown";
  reservedUntilMs?: number;
};
export type MarketplaceSnapshot = { profiles: PublicProfile[]; listings: MarketListing[] };

export type RelistResult = {
  status: "ready" | "available" | "reserved" | "sold" | "unknown";
  previousOfferId: string;
  sellerAddress: string;
  principalLovelace: bigint;
  offer?: SignedOffer;
  fragment?: string;
};

function publicListing(snapshot: MarketplaceSnapshot | undefined, id: string, seller: string) {
  return snapshot?.listings.find(({ profile, offer }) => profile.showListings &&
    profile.sellerAddress === seller && offer.terms.sellerAddress === seller && offer.offerId === id &&
    offer.terms.network === "preprod" && offer.terms.settingsPolicyId === __PREPROD_SETTINGS__.policyId);
}

export function findPublicListing(snapshot: MarketplaceSnapshot | undefined, offer: SignedOffer) {
  if (offer.terms.network !== "preprod" || offer.terms.settingsPolicyId !== __PREPROD_SETTINGS__.policyId) return;
  return publicListing(snapshot, offer.offerId, offer.terms.sellerAddress);
}

// Only ledger evidence can identify the seller and the amount. A signed link adds optional listing details.
export async function prepareRelist(
  wallet: ConnectedWallet, receipt: Receipt, snapshot?: MarketplaceSnapshot,
  signal: AbortSignal = new AbortController().signal, fragment?: string,
): Promise<RelistResult> {
  signal.throwIfAborted();
  if (!wallet || receipt.version !== 1 || receipt.network !== "preprod" || !receipt.closingTxHash) {
    throw new Error("Open a confirmed Preprod refund with the seller's wallet.");
  }
  const history = await walletReservations(wallet, signal);
  const source = history.find(row => row.ref === receipt.ref);
  if (!source || source.role !== "seller" || source.datum.seller !== wallet.address ||
      source.state !== "refunded" || source.closingTxHash !== receipt.closingTxHash) {
    throw new Error("Only the original seller can relist after a confirmed refund.");
  }
  const { seller, offerId, principalLovelace, feeLovelace, platformKeyHash } = source.datum;
  const result = { sellerAddress: seller, previousOfferId: offerId, principalLovelace };
  const related = history.filter(row => row.datum.offerId === offerId && row.datum.seller === seller);
  signal.throwIfAborted();
  if (related.some(row => row.state === "released")) return { ...result, status: "sold" };
  if (related.some(row => row.state === "reserved" || row.state === "refundable")) return { ...result, status: "reserved" };
  if (related.some(row => row.state !== "refunded" || !row.closingTxHash ||
      row.datum.principalLovelace !== principalLovelace || row.datum.feeLovelace !== feeLovelace ||
      row.datum.platformKeyHash !== platformKeyHash)) return { ...result, status: "unknown" };

  let link = publicListing(snapshot, offerId, seller)?.fragment ?? fragment;
  // The catalog omits expired listings. Look up the original only for a visible storefront.
  if (!link && snapshot?.profiles.some(profile => profile.sellerAddress === seller && profile.showListings)) {
    const archived = await loadPublicListing(offerId.slice(0, 32), signal).catch(() => undefined);
    signal.throwIfAborted();
    if (archived?.offer.offerId === offerId && archived.profile.sellerAddress === seller) link = archived.fragment;
  }
  const offer = link ? await verifySignedOffer(link, {
    network: "preprod", settingsPolicyId: __PREPROD_SETTINGS__.policyId,
  }) : undefined;
  if (offer && (offer.offerId !== offerId || offer.terms.sellerAddress !== seller ||
      offer.terms.principalLovelace !== principalLovelace || offer.terms.feeLovelace !== feeLovelace ||
      offer.terms.platformKeyHash !== platformKeyHash)) {
    throw new Error("The signed offer does not match this receipt.");
  }

  signal.throwIfAborted();
  const now = await chainTime();
  const expiry = offer?.terms.expiresAtMs ?? missingOfferExpiry(Math.min(...related.map(row => row.createdAtMs)));
  let status: RelistResult["status"] = "unknown";
  if (Math.abs(Date.now() - now) <= MAX_CLOCK_DRIFT_MS) {
    if (now >= expiry) status = "ready";
    else if (offer) {
      const active = await currentTerms();
      if (active.feeLovelace === feeLovelace && active.platformKeyHash === platformKeyHash) status = "available";
    }
  }
  await checkIdentity(wallet);
  signal.throwIfAborted();
  return { ...result, status, offer, fragment: link };
}

type ProfileRow = ProfileData & { sellerAddress: string; createdAtMs: number };
type ListingRow = Omit<MarketListing, "profile" | "offer"> & { sellerAddress: string };
const endpoint = "/api/marketplace";

async function request<T>(query: string, signal?: AbortSignal, body?: unknown, allowMissing = false): Promise<T> {
  const response = await fetch(endpoint + query, {
    signal, cache: "no-store", redirect: "error",
    ...(body === undefined ? {} : {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    }),
  });
  if (allowMissing && response.status === 404) return undefined as T;
  if (!response.headers.get("content-type")?.includes("application/json")) {
    throw new Error("Marketplace is unavailable. You can still share a signed offer link.");
  }
  const value = await response.json();
  if (!response.ok) throw new Error(value?.message || "Could not reach Marketplace. Try again.");
  return value;
}

export async function loadMarketplace(signal?: AbortSignal): Promise<MarketplaceSnapshot> {
  const data = await request<{ profiles: ProfileRow[]; listings: ListingRow[] }>("", signal);
  const profiles = data.profiles;
  const byAddress = new Map(profiles.map(p => [p.sellerAddress, p]));
  const listings = await Promise.all(data.listings.map(async ({ sellerAddress, ...row }) => {
    const profile = byAddress.get(sellerAddress);
    const offer = await verifySignedOffer(row.fragment, { network: "preprod", settingsPolicyId: __PREPROD_SETTINGS__.policyId });
    if (!profile?.showListings || offer.terms.sellerAddress !== profile.sellerAddress) {
      throw new Error("The listing does not match its public profile.");
    }
    return { ...row, profile, offer };
  }));
  signal?.throwIfAborted();
  return { profiles, listings };
}

export type ExpiredListing = MarketListing & { status: "expired"; photoRef: string };
export type RenewalDraft = { listing: ExpiredListing; terms: OfferTerms };
const signing = new Set<string>();
const signedRenewals = new WeakMap<RenewalDraft, string>();

async function checkedListing(profile: PublicProfile, row: ListingRow): Promise<MarketListing> {
  const offer = await verifySignedOffer(row.fragment, { network: "preprod", settingsPolicyId: __PREPROD_SETTINGS__.policyId });
  if (offer.terms.sellerAddress !== profile.sellerAddress || row.sellerAddress !== profile.sellerAddress) {
    throw new Error("The signed offer does not belong to this seller.");
  }
  const { fragment, publishedAtMs, status } = row;
  return { profile, offer, fragment, publishedAtMs, status };
}

export async function loadPublicListing(id: string, signal?: AbortSignal): Promise<MarketListing | undefined> {
  if (!/^[a-f0-9]{32}$/.test(id)) return;
  const found = await request<{ profile: PublicProfile; listing: ListingRow } | undefined>(
    "?offer=" + id, signal, undefined, true,
  );
  if (!found?.profile.showListings) return;
  const listing = await checkedListing(found.profile, found.listing);
  signal?.throwIfAborted();
  if (!listing.offer.offerId.startsWith(id)) throw new Error("The offer does not match this short link.");
  return listing;
}

export async function loadExpiredListings(wallet: ConnectedWallet, signal?: AbortSignal): Promise<ExpiredListing[]> {
  const { profile, listings } = await authorize<{
    profile: PublicProfile; listings: (ListingRow & { photoRef: string })[];
  }>(wallet, {}, undefined, { action: "expired" }, signal);
  if (profile.sellerAddress !== wallet.address) throw new Error("The seller account does not match.");
  const items = await Promise.all(listings.map(async (row): Promise<ExpiredListing> => {
    const listing = await checkedListing(profile, row);
    if (row.status !== "expired" || !/^[a-f0-9]{64}\.(webp|jpg)$/.test(row.photoRef)) {
      throw new Error("Could not verify the expired listing.");
    }
    return { ...listing, status: "expired", photoRef: row.photoRef };
  }));
  await checkIdentity(wallet);
  signal?.throwIfAborted();
  return items;
}

async function renewalSource(wallet: ConnectedWallet, listing: ExpiredListing, signal?: AbortSignal) {
  signal?.throwIfAborted();
  await checkIdentity(wallet);
  const previous = await verifySignedOffer(listing.fragment, { network: "preprod", settingsPolicyId: __PREPROD_SETTINGS__.policyId });
  if (!listing.profile.showListings || listing.profile.sellerAddress !== wallet.address ||
      previous.terms.sellerAddress !== wallet.address || previous.offerId !== listing.offer.offerId || listing.status !== "expired") {
    throw new Error("Connect the original seller and enable public listings before renewing.");
  }
  signal?.throwIfAborted();
  const status = await (await chain()).queryOfferStatus(previous, signal);
  if (status !== "expired") throw new Error("Only an expired offer without a sale or open reservation can be renewed.");
  const [now, active] = await Promise.all([chainTime(), currentTerms()]);
  if (Math.abs(now - Date.now()) > MAX_CLOCK_DRIFT_MS || now < previous.terms.expiresAtMs) {
    throw new Error("Could not confirm the offer deadline on Preprod.");
  }
  if (previous.terms.principalLovelace <= active.feeLovelace) throw new Error("The price must exceed the current seller fee.");
  await checkIdentity(wallet);
  signal?.throwIfAborted();
  return { previous, active, now };
}

export async function prepareRenewal(
  wallet: ConnectedWallet, listing: ExpiredListing, signal?: AbortSignal,
): Promise<RenewalDraft> {
  const { previous, active, now } = await renewalSource(wallet, listing, signal);
  const nonce = Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, "0")).join("");
  return {
    listing,
    terms: { ...previous.terms, ...active, nonce, expiresAtMs: listingExpiry(now, true) },
  };
}

export async function renewListing(
  wallet: ConnectedWallet, draft: RenewalDraft, signal?: AbortSignal,
): Promise<{ offer: SignedOffer; fragment: string }> {
  const { listing, terms } = draft;
  const id = listing.offer.offerId;
  if (signing.has(id)) throw new Error("This renewal is already in progress.");
  signing.add(id);
  try {
    const { previous, active, now } = await renewalSource(wallet, listing, signal);
    const validFromMs = terms.expiresAtMs - PUBLIC_VALIDITY_MS;
    const payload = offerPayloadHex(terms);
    if (validFromMs > now || now - validFromMs > MAX_CLOCK_DRIFT_MS || terms.nonce === previous.terms.nonce ||
        payload !== offerPayloadHex({ ...previous.terms, ...active, nonce: terms.nonce, expiresAtMs: terms.expiresAtMs })) {
      throw new Error("The renewal terms changed or the review expired. Review them again.");
    }
    // A declined publication signature can retry this draft without creating another offer.
    let fragment = signedRenewals.get(draft);
    if (!fragment) {
      const proof = await signOffer(wallet, payload, signal);
      fragment = encodeOfferFragment(proof, previous.image);
    }
    const offer = await verifySignedOffer(fragment, { network: "preprod", settingsPolicyId: __PREPROD_SETTINGS__.policyId });
    if (offerPayloadHex(offer.terms) !== payload || offer.offerId === id) throw new Error("The signed renewal does not match the review.");
    signedRenewals.set(draft, fragment);
    await authorize(wallet, {
      previousOfferId: id, offerId: offer.offerId, accessHash: await fingerprint(await readCapability(fragment)),
      photoRef: listing.photoRef, validFromMs,
    }, undefined, { action: "renew", fragment, previousFragment: listing.fragment }, signal);
    await checkIdentity(wallet);
    signal?.throwIfAborted();
    return { offer, fragment };
  } finally {
    signing.delete(id);
  }
}

function handle(value: string) {
  return value.trim().replace(/^@/, "").toLowerCase();
}

export async function usernameAvailable(username: string, signal?: AbortSignal): Promise<boolean> {
  const response = await request<{ available: boolean }>("?username=" + encodeURIComponent(handle(username)), signal);
  return response.available;
}

function upload(photo: OfferImage | undefined, max: number) {
  if (!photo) return;
  if (!photo.bytes.length || photo.bytes.length > max) throw new Error("Choose a smaller optimized photo.");
  let binary = "";
  for (let i = 0; i < photo.bytes.length; i += 8192) binary += String.fromCharCode(...photo.bytes.subarray(i, i + 8192));
  return { mime: photo.mime, data: btoa(binary) };
}

async function authorize<T>(
  wallet: ConnectedWallet, data: ProfileData | ListingData | LinkData | Record<string, never>, photo: OfferImage | undefined,
  listing?: { action: "publish" | "unlisted" | "sold" | "renew" | "expired" | "save-link" | "sync-links"; fragment?: string; previousFragment?: string }, signal?: AbortSignal,
): Promise<T> {
  signal?.throwIfAborted();
  const file = upload(photo, (listing ? 200 : 40) * 1024);
  await checkIdentity(wallet);
  const sellerAddress = wallet.address;
  const unlisted = listing?.action === "unlisted" || listing?.action === "save-link" || listing?.action === "sync-links";
  const { revision, issuedAtMs } = await request<{ revision: number; issuedAtMs: number }>(
    unlisted ? "?clock=1" : "?seller=" + encodeURIComponent(sellerAddress), signal,
  );
  if (unlisted && (revision !== 0 || !Number.isSafeInteger(issuedAtMs))) {
    throw new Error("Unlisted storage is not available. Keep your signed link.");
  }
  if (listing && !unlisted && !revision) throw new Error("Create a public profile before publishing a listing.");
  const action = listing?.action ?? (revision ? "edit" : "create");
  const command = { action, sellerAddress, revision, issuedAtMs, data } as const;
  const payload = await consentPayload(command, location.origin, __PREPROD_SETTINGS__.policyId);
  await checkIdentity(wallet);
  signal?.throwIfAborted();
  const proof = await wallet.api.signData(wallet.addressHex, payload).catch((error: unknown) => {
    const code = (error as { code?: number } | null)?.code;
    if (code === -4 || code === -3) throw new WalletChanged("Reconnect your wallet and review the account.");
    if (code === 3) throw new Error("The signature was declined. No changes were published.");
    throw error;
  });
  signal?.throwIfAborted();
  await checkIdentity(wallet);
  signal?.throwIfAborted();
  return request<T>("", signal, { ...command, proof, file, fragment: listing?.fragment, previousFragment: listing?.previousFragment });
}

export async function saveUnlistedLink(wallet: ConnectedWallet, fragment: string, signal: AbortSignal) {
  const offer = await verifySignedOffer(fragment, { network: "preprod", settingsPolicyId: __PREPROD_SETTINGS__.policyId });
  if (offer.terms.sellerAddress !== wallet.address) throw new Error("Connect the seller wallet for this link.");
  const data = { offerId: offer.offerId, accessHash: await fingerprint(await readCapability(fragment)) };
  const result = await authorize<{ saved: boolean }>(wallet, data, undefined, { action: "save-link", fragment }, signal);
  if (!result.saved) throw new Error("Link storage was not confirmed.");
}

export async function syncUnlistedLinks(wallet: ConnectedWallet, signal: AbortSignal) {
  const result = await authorize<{ links: { fragment: string; savedAtMs: number }[] }>(
    wallet, {}, undefined, { action: "sync-links" }, signal,
  );
  const entries = [];
  for (const { fragment, savedAtMs } of result.links) {
    signal.throwIfAborted();
    const offer = await verifySignedOffer(fragment, { network: "preprod", settingsPolicyId: __PREPROD_SETTINGS__.policyId });
    if (offer.terms.sellerAddress !== wallet.address || !Number.isSafeInteger(savedAtMs)) {
      throw new Error("A saved link does not match the connected seller.");
    }
    entries.push({ offer, fragment, savedAtMs });
  }
  await checkIdentity(wallet);
  signal.throwIfAborted();
  return entries;
}

export async function savePublicProfile(wallet: ConnectedWallet, input: PublicProfileInput, signal?: AbortSignal): Promise<PublicProfile> {
  const { displayName, username, area, bio, photo, showListings } = input;
  return authorize(wallet, {
    displayName: displayName.trim().normalize("NFC"), username: handle(username),
    area: area?.trim().normalize("NFC") || undefined, bio: bio?.trim().normalize("NFC") || undefined,
    photoRef: photo ? await photoReference(photo) : input.photoRef, showListings,
  }, photo, undefined, signal);
}

async function savePhoto(
  action: "publish" | "unlisted" | "sold", wallet: ConnectedWallet, fragment: string, photo: OfferImage, signal?: AbortSignal,
  previousOfferId?: string, previousFragment?: string,
) {
  const offer = await verifySignedOffer(fragment, { network: "preprod", settingsPolicyId: __PREPROD_SETTINGS__.policyId });
  if (action !== "sold" && offer.terms.expiresAtMs <= Date.now()) throw new Error("This offer has expired.");
  if (offer.terms.sellerAddress !== wallet.address) throw new Error("Connect the wallet that signed this offer.");
  if (offer.offerId === previousOfferId) throw new Error("Sign a new offer before relisting.");
  const data = {
    validFromMs: action === "publish" ? offer.terms.expiresAtMs - PUBLIC_VALIDITY_MS : undefined,
    previousOfferId, offerId: offer.offerId, accessHash: await fingerprint(await readCapability(fragment)), photoRef: await photoReference(photo),
  };
  await authorize(wallet, data, photo, { action, fragment, previousFragment }, signal);
}

export function publishListing(
  wallet: ConnectedWallet, fragment: string, photo: OfferImage, signal?: AbortSignal,
  previousOfferId?: string, previousFragment?: string,
): Promise<void> {
  return savePhoto("publish", wallet, fragment, photo, signal, previousOfferId, previousFragment);
}

export function publishSold(wallet: ConnectedWallet, fragment: string, photo: OfferImage, signal?: AbortSignal) {
  return savePhoto("sold", wallet, fragment, photo, signal);
}

export function saveUnlistedPhoto(
  wallet: ConnectedWallet, fragment: string, photo: OfferImage, signal?: AbortSignal,
  previousOfferId?: string, previousFragment?: string,
): Promise<void> {
  return savePhoto("unlisted", wallet, fragment, photo, signal, previousOfferId, previousFragment);
}

async function readPhoto(body: object, expected?: string, signal?: AbortSignal): Promise<OfferImage | undefined> {
  const response = await fetch(endpoint + "?image=1", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    signal, cache: "no-store", redirect: "error",
  });
  if (response.status === 404) return;
  const mime = response.headers.get("Content-Type");
  if (!response.ok || (mime !== "image/webp" && mime !== "image/jpeg")) throw new Error("Photo unavailable. Try again.");
  const image: OfferImage = { mime, bytes: new Uint8Array(await response.arrayBuffer()) };
  const ref = await photoReference(image);
  if ((expected && expected !== ref) || response.headers.get("X-Photo-Ref") !== ref) throw new Error("Photo verification failed.");
  return image;
}

export async function loadProfilePhoto(
  profile: Pick<PublicProfile, "sellerAddress" | "photoRef">, signal?: AbortSignal,
): Promise<OfferImage | undefined> {
  const { sellerAddress, photoRef } = profile;
  if (!photoRef) return;
  return readPhoto({ sellerAddress, photoRef }, photoRef, signal);
}

export async function loadListingPhoto(fragment: string, signal?: AbortSignal): Promise<OfferImage | undefined> {
  if (!fragment.startsWith("#hs1=") || fragment.length > 6144) return;
  return readPhoto({ capability: await readCapability(fragment) }, undefined, signal);
}
