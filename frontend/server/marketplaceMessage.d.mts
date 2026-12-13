import type { OfferImage } from "hold-and-sold-off-chain";

export type ProfileData = {
  displayName: string;
  username: string;
  area?: string;
  bio?: string;
  showListings: boolean;
  photoRef?: string;
};
export type ListingData = { offerId: string; previousOfferId?: string; validFromMs?: number; accessHash: string; photoRef: string };
export type LinkData = Pick<ListingData, "offerId" | "accessHash">;
export function fingerprint(value: Uint8Array | string): Promise<string>;
export function photoReference(photo: OfferImage): Promise<string>;
export function readCapability(fragment: string): Promise<string>;
export function consentPayload(command: {
  action: "create" | "edit" | "publish" | "unlisted" | "sold" | "renew" | "expired" | "save-link" | "sync-links";
  sellerAddress: string;
  revision: number;
  issuedAtMs: number;
  data: ProfileData | ListingData | LinkData | Record<string, never>;
}, origin: string, policyId: string): Promise<string>;
