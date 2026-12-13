export const PUBLIC_VALIDITY_MS: number;
export const DEFAULT_UNLISTED_MINUTES: number;
export const MAX_UNLISTED_MINUTES: number;
export const UNLISTED_MINUTES: readonly number[];
export const MAX_CLOCK_DRIFT_MS: number;
export const LEGACY_VALIDITY_MS: number;
export function listingExpiry(chainTimeMs: number, isPublic: boolean, unlistedMinutes?: number): number;
export function missingOfferExpiry(firstDepositMs: number): number;
