import { verifySignedOffer, type OfferImage, type SignedOffer } from "hold-and-sold-off-chain";
import { checkIdentity, WalletChanged, type ConnectedWallet } from "./wallet";
import { consentPayload, fingerprint, photoReference, readCapability, type ListingData, type ProfileData } from "../server/marketplaceMessage.mjs";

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

type ProfileRow = ProfileData & { sellerAddress: string; createdAtMs: number };
type ListingRow = Omit<MarketListing, "profile" | "offer"> & { sellerAddress: string };
const endpoint = "/api/marketplace";

async function request<T>(query: string, signal?: AbortSignal, body?: unknown): Promise<T> {
  const response = await fetch(endpoint + query, {
    signal, cache: "no-store", redirect: "error",
    ...(body === undefined ? {} : {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    }),
  });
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
  wallet: ConnectedWallet, data: ProfileData | ListingData, photo: OfferImage | undefined,
  listing?: { action: "publish" | "unlisted"; fragment: string }, signal?: AbortSignal,
): Promise<T> {
  signal?.throwIfAborted();
  const file = upload(photo, (listing ? 200 : 40) * 1024);
  await checkIdentity(wallet);
  const sellerAddress = wallet.address;
  const unlisted = listing?.action === "unlisted";
  const { revision, issuedAtMs } = await request<{ revision: number; issuedAtMs: number }>(
    unlisted ? "?clock=1" : "?seller=" + encodeURIComponent(sellerAddress), signal,
  );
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
  return request<T>("", signal, { ...command, proof, file, fragment: listing?.fragment });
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
  action: "publish" | "unlisted", wallet: ConnectedWallet, fragment: string, photo: OfferImage, signal?: AbortSignal,
) {
  const offer = await verifySignedOffer(fragment, { network: "preprod", settingsPolicyId: __PREPROD_SETTINGS__.policyId });
  if (offer.terms.expiresAtMs <= Date.now()) throw new Error("This offer has expired.");
  if (offer.terms.sellerAddress !== wallet.address) throw new Error("Connect the wallet that signed this offer.");
  const data = {
    offerId: offer.offerId, accessHash: await fingerprint(await readCapability(fragment)), photoRef: await photoReference(photo),
  };
  await authorize(wallet, data, photo, { action, fragment }, signal);
}

export function publishListing(wallet: ConnectedWallet, fragment: string, photo: OfferImage, signal?: AbortSignal): Promise<void> {
  return savePhoto("publish", wallet, fragment, photo, signal);
}

export function saveUnlistedPhoto(wallet: ConnectedWallet, fragment: string, photo: OfferImage, signal?: AbortSignal): Promise<void> {
  return savePhoto("unlisted", wallet, fragment, photo, signal);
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
