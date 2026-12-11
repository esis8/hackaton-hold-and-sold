import { sha256 } from "@noble/hashes/sha256";
import {
  deserializeDatum, mConStr0, mOutputReference, mPubKeyAddress,
  pubKeyAddress, serializeAddressObj, serializeData, type Data,
} from "@meshsdk/core";
import { bytesToHex, paymentAddress } from "./offer.js";
import { formatReservationRef, ProtocolError, type ReservationRef } from "./protocol-types.js";

export type FeeTerms = Readonly<{ feeLovelace: bigint; platformKeyHash: string }>;
export type ReservationDatum = Readonly<FeeTerms & {
  offerId: string;
  seedRef: ReservationRef;
  buyer: string;
  seller: string;
  principalLovelace: bigint;
  deadlineMs: number;
}>;

type Plutus = {
  constructor?: number | bigint;
  fields?: Plutus[];
  bytes?: string;
  int?: number | bigint | string;
};

const invalid = (reason: string): never => { throw new ProtocolError("invalid_reservation", reason); };

function fields(value: Plutus | undefined, constructor: number, length: number): Plutus[] {
  if (!value || (value.constructor !== constructor && value.constructor !== BigInt(constructor)) || value.fields?.length !== length) {
    return invalid("Constructor Plutus inesperado");
  }
  return value.fields;
}

function readHex(value: Plutus, byteCount: number): string {
  const hex = value.bytes;
  if (typeof hex !== "string" || hex.length !== byteCount * 2 || !/^[a-f0-9]+$/.test(hex)) {
    return invalid("Campo Plutus de bytes inválido");
  }
  return hex;
}

function readInteger(value: Plutus): bigint {
  if (typeof value.int === "bigint") return value.int;
  if (typeof value.int === "number" && Number.isSafeInteger(value.int)) return BigInt(value.int);
  if (typeof value.int === "string" && /^-?(?:0|[1-9][0-9]*)$/.test(value.int)) return BigInt(value.int);
  return invalid("Campo Plutus entero inválido");
}

function readNumber(value: Plutus): number {
  const result = Number(readInteger(value));
  if (!Number.isSafeInteger(result) || result < 0) return invalid("Entero fuera de rango");
  return result;
}

function decodeAddress(data: Plutus): string {
  const [payment, stake] = fields(data, 0, 2);
  const pubKey = readHex(fields(payment, 0, 1)[0], 28);
  if (stake.constructor === 1 || stake.constructor === 1n) {
    fields(stake, 1, 0);
    return serializeAddressObj(pubKeyAddress(pubKey), 0);
  }
  const [inline] = fields(stake, 0, 1);
  const [stakeCredential] = fields(inline, 0, 1);
  const scriptStake = stakeCredential.constructor === 1 || stakeCredential.constructor === 1n;
  const [stakeHash] = fields(stakeCredential, scriptStake ? 1 : 0, 1);
  return serializeAddressObj(pubKeyAddress(pubKey, readHex(stakeHash, 28), scriptStake), 0);
}

function encodeAddress(address: string): Data {
  const { pubKeyHash, stake, isStakeScript } = paymentAddress(address);
  return mPubKeyAddress(pubKeyHash, stake, isStakeScript);
}

function parts(ref: ReservationRef) {
  formatReservationRef(ref);
  return mOutputReference(ref.txHash, ref.outputIndex);
}

export function markerName(seedRef: ReservationRef): string {
  const cbor = serializeData(parts(seedRef));
  return bytesToHex(sha256(Uint8Array.from(cbor.match(/../g)!, (byte) => Number.parseInt(byte, 16))));
}

export function reservationDatum(data: ReservationDatum): Data {
  return mConStr0([
    data.offerId, parts(data.seedRef), encodeAddress(data.buyer), encodeAddress(data.seller),
    data.principalLovelace, data.feeLovelace, data.platformKeyHash, data.deadlineMs,
  ]);
}

export function decodeReservationDatum(cbor: string): ReservationDatum {
  const [id, seed, buyer, seller, principal, fee, platform, deadline] = fields(deserializeDatum<Plutus>(cbor), 0, 8);
  const [txHash, outputIndex] = fields(seed, 0, 2);
  const seedRef = { txHash: readHex(txHash, 32), outputIndex: readNumber(outputIndex) };
  formatReservationRef(seedRef);
  const feeLovelace = readInteger(fee);
  const principalLovelace = readInteger(principal);
  if (feeLovelace < 1n || principalLovelace <= feeLovelace) return invalid("Reparto inválido");
  return {
    offerId: readHex(id, 32), seedRef, buyer: decodeAddress(buyer), seller: decodeAddress(seller),
    principalLovelace, feeLovelace, platformKeyHash: readHex(platform, 28), deadlineMs: readNumber(deadline),
  };
}

export function filterTerms(terms: FeeTerms): FeeTerms {
  if (terms.feeLovelace <= 0n || !/^[a-f0-9]{56}$/.test(terms.platformKeyHash)) {
    throw new ProtocolError("terms_changed", "Configuración de comisión inválida");
  }
  return terms;
}

export function settingsTermsData(terms: FeeTerms): Data {
  filterTerms(terms);
  return mConStr0([mConStr0([terms.feeLovelace, terms.platformKeyHash])]);
}

function decodeTerms(data: Plutus): FeeTerms {
  const [inner] = fields(data, 0, 1);
  const [fee, platform] = fields(inner, 0, 2);
  return filterTerms({ feeLovelace: readInteger(fee), platformKeyHash: readHex(platform, 28) });
}

function option(data: Plutus, getValue: (field: Plutus) => Data): Data | null {
  if (data.constructor === 1 || data.constructor === 1n) {
    fields(data, 1, 0);
    return null;
  }
  return getValue(fields(data, 0, 1)[0]);
}

export function readSettingsDatum(cbor: string) {
  const [current, next, nextApply] = fields(deserializeDatum<Plutus>(cbor), 0, 3);
  const terms = decodeTerms(current);
  const nextTerms = option(next, (pending) => settingsTermsData(decodeTerms(pending)));
  const applyAfter = option(nextApply, readNumber);
  if ((nextTerms === null) !== (applyAfter === null)) return invalid("Propuesta de Settings incompleta");
  return { terms, datum: { current: settingsTermsData(terms), next: nextTerms, nextApply: applyAfter as number | null } };
}

export function mintMarkerRedeemer(seed: ReservationRef): Data {
  return mConStr0([parts(seed)]);
}

export function taggedPayout(reservation: ReservationRef, role: 0 | 1 | 2): Data {
  return mConStr0([parts(reservation), role]);
}
