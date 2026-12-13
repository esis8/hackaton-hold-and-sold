import { blake2b } from "@noble/hashes/blake2b";
import { sha256 } from "@noble/hashes/sha256";
import { decode, encode } from "cborg";
import { deserializeAddress, pubKeyAddress, serializeAddressObj } from "@meshsdk/core";
import { ProtocolError, type TestNetwork } from "./protocol-types.js";

const MAX_FRAGMENT = 6_144;
const MAX_IMAGE = 2_048;
const utf8 = new TextEncoder();
const utf8Text = new TextDecoder("utf-8", { fatal: true });
const noncePattern = /^[0-9a-f]{32}$/;
const hash28 = /^[0-9a-f]{56}$/;
const hash32 = /^[0-9a-f]{64}$/;
const amountPattern = /^(0|[1-9][0-9]{0,19})$/;
const strictCbor = { useMaps: true, rejectDuplicateMapKeys: true, allowIndefinite: false };

export type OfferTerms = Readonly<{
  network: TestNetwork;
  title: string;
  sellerAddress: string;
  principalLovelace: bigint;
  nonce: string;
  expiresAtMs: number;
  reserveDurationMs: number;
  settingsPolicyId: string;
  feeLovelace: bigint;
  platformKeyHash: string;
  imageSha256: string;
}>;

export type OfferImageType = "image/jpeg" | "image/webp";
export type OfferImage = { mime: OfferImageType; bytes: Uint8Array };
export type OfferSignature = { signature: string; key: string };

export type SignedOffer = {
  terms: OfferTerms;
  offerId: string;
  image: OfferImage;
};

function badOffer(message: string): never {
  throw new ProtocolError("invalid_offer", message);
}

function badSignature(): never {
  throw new ProtocolError("invalid_signature", "The signature does not match the offer.");
}

export function bytesToHex(value: Uint8Array): string {
  return Array.from(value, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function fromHex(value: string): Uint8Array<ArrayBuffer> {
  if (!/^(?:[0-9a-f]{2})+$/.test(value)) badOffer("Invalid hexadecimal CBOR.");
  const bytes = new Uint8Array(value.length / 2);
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Number.parseInt(value.slice(index * 2, index * 2 + 2), 16);
  }
  return bytes;
}

function base64url(value: Uint8Array): string {
  return btoa(String.fromCharCode(...value)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function unbase64url(value: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) badOffer("Invalid base64url encoding.");
  const bytes = Uint8Array.from(atob(value.replaceAll("-", "+").replaceAll("_", "/")), (char) => char.charCodeAt(0));
  if (base64url(bytes) !== value) badOffer("Noncanonical base64url encoding.");
  return bytes;
}

/** Only testnet base and enterprise addresses with a payment key are supported. */
export function paymentAddress(value: string) {
  if (!/^addr_test1[0-9a-z]+$/.test(value)) badOffer("A testnet payment address is required.");
  const { pubKeyHash, stakeCredentialHash, stakeScriptCredentialHash } = deserializeAddress(value);
  const stake = stakeCredentialHash || stakeScriptCredentialHash;
  const isStakeScript = Boolean(stakeScriptCredentialHash);
  if (!hash28.test(pubKeyHash) || serializeAddressObj(pubKeyAddress(pubKeyHash, stake, isStakeScript), 0) !== value) {
    badOffer("A base or enterprise address with a payment key is required.");
  }
  const header = stake ? (isStakeScript ? "20" : "00") : "60";
  return { pubKeyHash, stake, isStakeScript, bytes: fromHex(header + pubKeyHash + (stake || "")) };
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function validateTerms(terms: OfferTerms): void {
  paymentAddress(terms.sellerAddress);
  if (
    terms.network !== "yaci" && terms.network !== "preprod" ||
    typeof terms.title !== "string" || terms.title.trim() !== terms.title || terms.title.length === 0 ||
    terms.title !== terms.title.normalize("NFC") || utf8Text.decode(utf8.encode(terms.title)) !== terms.title ||
    utf8.encode(terms.title).length > 120 ||
    !noncePattern.test(terms.nonce) || !hash28.test(terms.settingsPolicyId) ||
    !hash28.test(terms.platformKeyHash) || !hash32.test(terms.imageSha256) ||
    !Number.isSafeInteger(terms.expiresAtMs) || terms.expiresAtMs <= 0 ||
    !Number.isSafeInteger(terms.reserveDurationMs) || terms.reserveDurationMs <= 0 ||
    terms.feeLovelace <= 0n || terms.principalLovelace <= terms.feeLovelace ||
    !amountPattern.test(terms.principalLovelace.toString())
  ) badOffer("Invalid offer terms.");
}

function canonical(terms: OfferTerms): Uint8Array<ArrayBuffer> {
  validateTerms(terms);
  return utf8.encode(JSON.stringify([
    "hold-and-sold/offer", "1", terms.network, terms.title, terms.sellerAddress,
    terms.principalLovelace.toString(), terms.nonce, terms.expiresAtMs.toString(),
    terms.reserveDurationMs.toString(), terms.settingsPolicyId, terms.feeLovelace.toString(),
    terms.platformKeyHash, terms.imageSha256,
  ]));
}

export function offerPayloadHex(terms: OfferTerms): string {
  return bytesToHex(canonical(terms));
}

export function imageHash(image: OfferImage): string {
  const bytes = image.bytes;
  const jpeg = image.mime === "image/jpeg" &&
    bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff &&
    bytes[bytes.length - 2] === 0xff && bytes[bytes.length - 1] === 0xd9;
  const webp = image.mime === "image/webp" &&
    bytesToHex(bytes.slice(0, 4)) === "52494646" && bytesToHex(bytes.slice(8, 12)) === "57454250" &&
    bytes.length >= 16 && new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(4, true) === bytes.length - 8;
  if (bytes.length > MAX_IMAGE || !(jpeg || webp)) badOffer("Invalid JPEG or WebP thumbnail.");
  return bytesToHex(sha256(bytes));
}

function readPayload(bytes: Uint8Array): OfferTerms {
  const fields: unknown = JSON.parse(utf8Text.decode(bytes));
  if (!Array.isArray(fields) || fields.length !== 13 || !fields.every((field) => typeof field === "string")) {
    return badOffer("Unrecognized offer schema.");
  }
  const [domain, version, network, title, sellerAddress, principal, nonce, expires, duration, settingsPolicyId, fee, platformKeyHash, imageSha256] = fields as string[];
  if (
    domain !== "hold-and-sold/offer" || version !== "1" || (network !== "preprod" && network !== "yaci") ||
    ![principal, expires, duration, fee].every((value) => amountPattern.test(value))
  ) return badOffer("Invalid offer version or format.");
  const terms = {
    network, title, sellerAddress, principalLovelace: BigInt(principal), nonce,
    expiresAtMs: Number(expires), reserveDurationMs: Number(duration),
    settingsPolicyId, feeLovelace: BigInt(fee), platformKeyHash, imageSha256,
  } satisfies OfferTerms;
  if (!sameBytes(canonical(terms), bytes)) badOffer("Noncanonical payload.");
  return terms;
}

export function encodeOfferFragment(signed: OfferSignature, image: OfferImage): string {
  imageHash(image);
  if (signed.signature.length > 2 * MAX_FRAGMENT || signed.key.length > 1_024) badOffer("The signature is too long.");
  const body = JSON.stringify([image.mime, base64url(image.bytes), base64url(fromHex(signed.signature)), base64url(fromHex(signed.key))]);
  const fragment = "#hs1=" + base64url(utf8.encode(body));
  if (fragment.length > MAX_FRAGMENT) badOffer("The link exceeds the size limit.");
  return fragment;
}

async function verifyPaymentPayload(
  serialized: Uint8Array, keyBytes: Uint8Array, addressFor: (payload: Uint8Array) => string,
): Promise<Uint8Array> {
  const sign1: unknown = decode(serialized[0] === 0xd2 ? serialized.slice(1) : serialized, strictCbor);
  const key: unknown = decode(keyBytes, strictCbor);
  if (!Array.isArray(sign1) || sign1.length !== 4 || !(key instanceof Map)) return badSignature();
  const [protectedBytes, unprotected, payload, signatureBytes] = sign1;
  if (!(protectedBytes instanceof Uint8Array) || !(unprotected instanceof Map) ||
    !(payload instanceof Uint8Array) || !(signatureBytes instanceof Uint8Array) || signatureBytes.length !== 64) {
    return badSignature();
  }
  const headers: unknown = decode(protectedBytes, strictCbor);
  const publicKey = key.get(-2);
  if (!(headers instanceof Map) || [...unprotected.keys()].some((label) => headers.has(label)) ||
    headers.get(1) !== -8 || (unprotected.has("hashed") && unprotected.get("hashed") !== false) ||
    key.get(1) !== 1 || key.get(3) !== -8 || key.get(-1) !== 6 ||
    !(publicKey instanceof Uint8Array) || publicKey.length !== 32) return badSignature();
  const seller = paymentAddress(addressFor(payload));
  const protectedAddress = headers.get("address");
  if (!(protectedAddress instanceof Uint8Array) || !sameBytes(seller.bytes, protectedAddress) ||
    bytesToHex(blake2b(publicKey, { dkLen: 28 })) !== seller.pubKeyHash) return badSignature();
  const signer = await globalThis.crypto.subtle.importKey("raw", Uint8Array.from(publicKey), "Ed25519", false, ["verify"]);
  const signBytes = Uint8Array.from(encode(["Signature1", protectedBytes, new Uint8Array(), payload]));
  if (!await globalThis.crypto.subtle.verify("Ed25519", signer, Uint8Array.from(signatureBytes), signBytes)) return badSignature();
  return payload;
}

/** Verify an attached CIP-30 data signature against an independently constructed message. */
export async function verifyPaymentSignature(address: string, payloadHex: string, proof: OfferSignature) {
  const payload = await verifyPaymentPayload(fromHex(proof.signature), fromHex(proof.key), () => address);
  if (bytesToHex(payload) !== payloadHex) badSignature();
}

export async function verifySignedOffer(
  fragment: string,
  expected: { network: TestNetwork; settingsPolicyId: string },
): Promise<SignedOffer> {
  try {
    if (!fragment.startsWith("#hs1=") || fragment.length > MAX_FRAGMENT) badOffer("Invalid offer fragment.");
    const elements: unknown = JSON.parse(utf8Text.decode(unbase64url(fragment.slice(5))));
    if (!Array.isArray(elements) || elements.length !== 4 || !elements.every((value) => typeof value === "string")) {
      return badOffer("Invalid offer envelope.");
    }
    const [mime, thumbnail, signature, coseKey] = elements as string[];
    if (mime !== "image/jpeg" && mime !== "image/webp") badOffer("Invalid thumbnail type.");
    const image = { mime, bytes: unbase64url(thumbnail) } satisfies OfferImage;
    const serialized = unbase64url(signature);
    const payload = await verifyPaymentPayload(serialized, unbase64url(coseKey), data => readPayload(data).sellerAddress);
    const terms = readPayload(payload);
    if (terms.network !== expected.network) throw new ProtocolError("wrong_network", "This offer belongs to a different network.");
    if (terms.settingsPolicyId !== expected.settingsPolicyId) {
      throw new ProtocolError("terms_changed", "This offer belongs to a different Settings instance.");
    }
    if (imageHash(image) !== terms.imageSha256) badOffer("The image does not match its signed hash.");
    return { terms, offerId: bytesToHex(sha256(payload)), image };
  } catch (error) {
    if (error instanceof ProtocolError) throw error;
    throw new ProtocolError("invalid_offer", "Invalid offer data.", { cause: error });
  }
}
