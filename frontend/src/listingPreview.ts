import type { SignedOffer } from "hold-and-sold-off-chain";
import { imageSource } from "./photo";

type Preview = { title: string; photo: string };
const key = (id: string) => "hold-and-sold/listing-v1/" + id;

// Keep only presentation data from a verified offer. Payment data always comes from the ledger.
export function rememberListing({ offerId, terms, image }: SignedOffer) {
  if (__FIXTURE_MODE__) return;
  try {
    localStorage.setItem(key(offerId), JSON.stringify({ title: terms.title, photo: imageSource(image) }));
  } catch {
    // Listing previews are optional in private browsing.
  }
}

export function listingPreview(offerId: string): Preview | undefined {
  try {
    const value = JSON.parse(localStorage.getItem(key(offerId)) ?? "null") as Preview | null;
    if (value && typeof value.title === "string" && value.title.length <= 120 &&
      typeof value.photo === "string" && /^data:image[/](?:webp|jpeg);base64,[A-Za-z0-9+/=]{1,2732}$/.test(value.photo)) return value;
  } catch {
    // Missing and invalid local previews use the same fallback.
  }
}
