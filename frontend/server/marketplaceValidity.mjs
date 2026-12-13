const minute = 60_000;
export const PUBLIC_VALIDITY_MS = 30 * 24 * 60 * minute;
export const DEFAULT_UNLISTED_MINUTES = 60;
export const MAX_UNLISTED_MINUTES = PUBLIC_VALIDITY_MS / minute;
export const UNLISTED_MINUTES = Object.freeze([30, DEFAULT_UNLISTED_MINUTES, 360, 1440, 10080, MAX_UNLISTED_MINUTES]);
export const MAX_CLOCK_DRIFT_MS = 300_000;
export const LEGACY_VALIDITY_MS = 60 * minute;

// The v1 signature binds the absolute deadline, independently of the on-chain hold time.
export function listingExpiry(chainTimeMs, isPublic, unlistedMinutes = DEFAULT_UNLISTED_MINUTES) {
  if (typeof isPublic !== "boolean" || !Number.isSafeInteger(chainTimeMs) || chainTimeMs <= 0 ||
      chainTimeMs > 8_640_000_000_000_000 - PUBLIC_VALIDITY_MS) throw new Error("Invalid chain time.");
  if (isPublic) return chainTimeMs + PUBLIC_VALIDITY_MS;
  if (!Number.isSafeInteger(unlistedMinutes) || unlistedMinutes < 1 || unlistedMinutes > MAX_UNLISTED_MINUTES) {
    throw new Error("Enter a whole number of minutes between 1 and " + MAX_UNLISTED_MINUTES + ".");
  }
  return chainTimeMs + unlistedMinutes * minute;
}

// Deposits predating the last one-hour-only build cannot belong to a new long-lived offer.
// This is a conservative upper bound only when the signed envelope is missing.
const legacyCutoff = Date.parse("2026-12-13T13:49:42Z");
export function missingOfferExpiry(firstDepositMs) {
  return firstDepositMs < legacyCutoff ? firstDepositMs + LEGACY_VALIDITY_MS : listingExpiry(firstDepositMs, true);
}
