import {
  applyParamsToScript, guard, mConStr0, mConStr1, mint, networkConfig, output,
  pubKeyAddress, referenceInput, resolveScriptHash, serializeAddressObj, serializeData,
  spend, TxBuilder, validity, type BuiltTx, type IFetcher, type NetworkInput,
  type PayerSnapshotInput, type TxPart, type UTxO,
} from "@meshsdk/core";
import { bundledBlueprint, findValidator } from "./blueprint.js";
import { readHistory, type OfferStatus, type WalletReservation } from "./history.js";
import { paymentAddress, verifySignedOffer, type SignedOffer } from "./offer.js";
import {
  decodeReservationDatum, markerName, mintMarkerRedeemer, reservationDatum, taggedPayout,
  type ReservationDatum,
} from "./reservation-codec.js";
import {
  checkSettingsReference, indexedTime, readReservationSettings, type ReservationSettingsRef,
} from "./reserve-settings.js";
import {
  formatReservationRef, parseReservationRef, ProtocolError, type ReservationRef, type TestNetwork,
} from "./protocol-types.js";

const LANGUAGE = "V3" as const;
const CLOSE_TTL_MS = 180_000;
const hashPattern = /^[0-9a-f]{64}$/;
const oneAda = "lovelace";

export type UnsignedReservationTx = {
  tx: string;
  txHash: string;
  networkFeeLovelace: bigint;
  reservationRef: string;
  datum: ReservationDatum;
};

export type ReservationStatus = "reserved" | "refundable" | "released" | "refunded" | "spent_unknown" | "unknown";
export type ReservationQuery = {
  state: ReservationStatus;
  ref: string;
  datum?: ReservationDatum;
  closingTxHash?: string;
};

export type Confirmation =
  | { state: "pending" | "unknown" }
  | { state: "confirmed"; txHash: string; blockHash?: string };

export type Receipt = {
  version: 1;
  network: TestNetwork;
  ref: string;
  closingTxHash?: string;
};

export type PreviousOffer = {
  offerId: string;
  sellerAddress: string;
  original?: SignedOffer;
  // Only the application knows which validity policy was in force for a missing link.
  missingOfferExpiry?: (firstDepositMs: number) => number;
};

type Deployment = {
  network: TestNetwork;
  clock: NetworkInput;
  settings: ReservationSettingsRef;
  provider: IFetcher;
};

type IndexedUtxo = {
  tx_hash?: string;
  output_index?: number;
  collateral?: boolean;
  reference?: boolean;
  consumed_by_tx?: string;
};

function decimal(amount: bigint): string {
  return amount.toString();
}

function equalsRef(utxo: UTxO, ref: ReservationRef): boolean {
  return utxo.input.txHash === ref.txHash && utxo.input.outputIndex === ref.outputIndex;
}

function amountMatches(utxo: UTxO, unit: string, quantity: bigint): boolean {
  return utxo.output.amount.some((entry) => entry.unit === unit && entry.quantity === decimal(quantity));
}

function samePaymentKey(candidate: string, target: string): boolean {
  return paymentAddress(candidate).pubKeyHash === paymentAddress(target).pubKeyHash;
}

function providerError(message: string, error: unknown): ProtocolError {
  return new ProtocolError("provider_unavailable", message, { cause: error });
}

function notFound(error: unknown): boolean {
  const value = error as { status?: unknown; status_code?: unknown; response?: { status?: unknown } } | null;
  return value?.status === 404 || value?.status_code === 404 || value?.response?.status === 404;
}

function validWindow(from: number, until: number) {
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(until) || from >= until) {
    throw new ProtocolError("invalid_validity", "The confirmation window has closed.");
  }
  return validity({ from, until });
}

function txResult(built: BuiltTx, reservationRef: string, datum: ReservationDatum): UnsignedReservationTx {
  return { tx: built.tx, txHash: built.txHash, networkFeeLovelace: built.fee, reservationRef, datum };
}

export class HoldAndSold {
  readonly address: string;
  readonly policyId: string;
  private readonly builder: TxBuilder;
  private readonly script: { code: string; version: typeof LANGUAGE };

  constructor(private readonly deployment: Deployment) {
    const clock = networkConfig(deployment.clock);
    if (clock.networkId !== 0 || (deployment.network === "preprod" ? clock.magic !== 1 : clock.magic !== 42)) {
      throw new ProtocolError("wrong_network", "The network configuration does not match the requested profile.");
    }
    checkSettingsReference(deployment.settings);
    if (!bundledBlueprint) throw new ProtocolError("invalid_reservation", "Build the blueprint first.");
    const parameters = [deployment.settings.policyId, deployment.settings.tokenName];
    const mintCode = applyParamsToScript(findValidator(bundledBlueprint, "hold_and_sold.mint"), parameters);
    const spendCode = applyParamsToScript(findValidator(bundledBlueprint, "hold_and_sold.spend"), parameters);
    this.policyId = resolveScriptHash(mintCode, LANGUAGE);
    if (this.policyId !== resolveScriptHash(spendCode, LANGUAGE)) {
      throw new ProtocolError("invalid_reservation", "The blueprint contains mismatched minting and spending script hashes.");
    }
    this.script = { code: mintCode, version: LANGUAGE };
    this.builder = new TxBuilder({ network: deployment.clock, provider: deployment.provider });
    this.address = this.builder.scriptAddress(this.script);
  }

  private history(include: (datum: ReservationDatum) => boolean, signal?: AbortSignal) {
    return readHistory(
      { address: this.address, policyId: this.policyId, provider: this.deployment.provider },
      include, (ref, datum, outputs) => this.identifyPayout(ref, datum, outputs), signal,
    );
  }

  /** Resolve both spent and unspent outputs without sending wallet addresses to the indexer. */
  async listWalletReservations(addresses: string | readonly string[], signal?: AbortSignal): Promise<WalletReservation[]> {
    const keys = new Set((typeof addresses === "string" ? [addresses] : addresses)
      .map(address => paymentAddress(address).pubKeyHash));
    if (!keys.size) throw new ProtocolError("unauthorized", "Connect a test wallet to see its reservations.");
    const matches = (address: string) => keys.has(paymentAddress(address).pubKeyHash);
    const { entries } = await this.history(datum => matches(datum.buyer) || matches(datum.seller), signal);
    return entries.map(entry => ({
      ...entry,
      role: matches(entry.datum.buyer) ? (matches(entry.datum.seller) ? "both" : "buyer") : "seller",
    }));
  }

  /** Return only availability for a verified listing, never another wallet's receipt. */
  async queryOfferStatus(offer: SignedOffer, signal?: AbortSignal): Promise<OfferStatus> {
    return (await this.queryOfferStatuses([offer], signal)).results[0].status;
  }

  /** One consistent history scan for the catalog, with no buyer or receipt data in the result. */
  async queryOfferStatuses(
    offers: readonly SignedOffer[], signal?: AbortSignal,
    previous?: PreviousOffer,
  ) {
    const byId = new Map(offers.map(offer => [offer.offerId, offer.terms]));
    for (const { terms } of offers) {
      if (terms.network !== this.deployment.network || terms.settingsPolicyId !== this.deployment.settings.policyId) {
        throw new ProtocolError("wrong_network", "The offer belongs to a different deployment.");
      }
    }
    const { entries, now } = await this.history(datum => {
      if (previous && datum.offerId === previous.offerId && datum.seller === previous.sellerAddress) return true;
      const terms = byId.get(datum.offerId);
      return !!terms && datum.seller === terms.sellerAddress && datum.principalLovelace === terms.principalLovelace &&
        datum.feeLovelace === terms.feeLovelace && datum.platformKeyHash === terms.platformKeyHash;
    }, signal);
    const results = offers.map(({ offerId, terms }): { status: OfferStatus; reservedUntilMs?: number } => {
      const rows = entries.filter(entry => entry.datum.offerId === offerId);
      if (rows.some(item => item.state === "released")) return { status: "sold" };
      const open = rows.filter(item => item.state === "reserved" || item.state === "refundable");
      if (open.length) return { status: "reserved", reservedUntilMs: Math.max(...open.map(item => item.datum.deadlineMs)) };
      if (rows.some(item => item.state !== "refunded")) return { status: "unknown" };
      return { status: now >= terms.expiresAtMs ? "expired" : "available" };
    });
    if (!previous) return { now, results };

    // Check both generations in one index snapshot. Never return the previous buyer or receipt.
    const prior = entries.filter(({ datum }) => datum.offerId === previous.offerId && datum.seller === previous.sellerAddress);
    const first = prior.at(-1);
    const denied = { now, results, canRelist: false };
    if (!first || offers.length !== 1 || offers[0].terms.sellerAddress !== previous.sellerAddress ||
        entries.some(row => row.datum.offerId === offers[0].offerId)) return denied;
    const { original } = previous;
    if (original && (original.offerId !== previous.offerId || original.terms.sellerAddress !== previous.sellerAddress ||
        original.terms.network !== this.deployment.network ||
        original.terms.settingsPolicyId !== this.deployment.settings.policyId)) return denied;

    // A missing envelope cannot prove expiry until the full acceptance window has elapsed.
    const expiry = original?.terms.expiresAtMs ?? previous.missingOfferExpiry?.(first.createdAtMs);
    if (!expiry || !Number.isSafeInteger(expiry) || expiry <= first.createdAtMs) return denied;
    const terms = original?.terms ?? first.datum;
    const canRelist = now >= expiry && prior.every(({ state, datum, closingTxHash }) =>
      state === "refunded" && closingTxHash && !samePaymentKey(datum.buyer, datum.seller) &&
      datum.principalLovelace === terms.principalLovelace && datum.feeLovelace === terms.feeLovelace &&
      datum.platformKeyHash === terms.platformKeyHash);
    return { now, results, canRelist };
  }

  async buildReserve(fragment: string, payer: PayerSnapshotInput): Promise<UnsignedReservationTx> {
    const { settings, provider, network } = this.deployment;
    const offer = await verifySignedOffer(fragment, { network, settingsPolicyId: settings.policyId });
    const now = await indexedTime(provider);
    if (now >= offer.terms.expiresAtMs) throw new ProtocolError("offer_expired", "This offer has expired.");
    const active = await readReservationSettings(provider, settings);
    if (active.terms.feeLovelace !== offer.terms.feeLovelace ||
      active.terms.platformKeyHash !== offer.terms.platformKeyHash) {
      throw new ProtocolError("terms_changed", "The fee or its recipient has changed.");
    }
    const snapshot = await this.builder.readPayer(payer);
    const buyer = snapshot.changeAddress;
    const seed = snapshot.utxos.filter((utxo) => samePaymentKey(utxo.address, buyer))
      .sort((left, right) => {
        const difference = (right.value[oneAda] ?? 0n) - (left.value[oneAda] ?? 0n);
        return Math.sign(Number(difference));
      })[0];
    if (!seed) throw new ProtocolError("insufficient_funds", "The wallet has no UTxO for the buyer’s payment credential.");
    const seedRef = { txHash: seed.txHash, outputIndex: seed.outputIndex };
    const { slotLength } = networkConfig(this.deployment.clock).slotConfig;
    const deadlineMs = now + Math.ceil(offer.terms.reserveDurationMs / slotLength) * slotLength;
    if (!Number.isSafeInteger(deadlineMs)) throw new ProtocolError("invalid_validity", "Deadline out of range.");
    const datum: ReservationDatum = {
      ...active.terms, offerId: offer.offerId, seedRef, buyer, seller: offer.terms.sellerAddress,
      principalLovelace: offer.terms.principalLovelace, deadlineMs,
    };
    const marker = markerName(seedRef);
    const built = await this.build([
      spend.pubKey({ utxo: seed }),
      guard.pubKey({ address: buyer }),
      referenceInput({ utxo: active.utxo, label: "settings" }),
      mint.plutus({ script: this.script, redeemer: { data: mintMarkerRedeemer(seedRef) }, assets: { [marker]: 1n } }),
      output({
        label: "reservation", address: this.address,
        value: { lovelace: datum.principalLovelace, [this.policyId + marker]: 1n },
        datum: { type: "inline", data: reservationDatum(datum) },
      }),
      validWindow(now, Math.min(deadlineMs, offer.terms.expiresAtMs, now + CLOSE_TTL_MS)),
    ], snapshot);
    const locked = built.outputs.find(({ label }) => label === "reservation");
    if (!locked || locked.value[oneAda] !== datum.principalLovelace) {
      throw new ProtocolError("invalid_reservation", "The output amount does not match the agreed price.");
    }
    return txResult(built, formatReservationRef(locked), datum);
  }

  buildRelease(ref: string, payer: PayerSnapshotInput): Promise<UnsignedReservationTx> {
    return this.buildClose(ref, payer, "released");
  }

  buildRefund(ref: string, payer: PayerSnapshotInput): Promise<UnsignedReservationTx> {
    return this.buildClose(ref, payer, "refunded");
  }

  async queryConfirmation(txHash: string): Promise<Confirmation> {
    if (!hashPattern.test(txHash)) throw new ProtocolError("invalid_reservation", "Invalid transaction hash");
    try {
      const tx = await this.deployment.provider.get("txs/" + txHash);
      if (tx?.valid_contract === false) return { state: "unknown" };
      const block = tx?.block ?? tx?.block_hash;
      if ((tx?.hash ?? tx?.tx_hash) === txHash && typeof block === "string" && hashPattern.test(block)) {
        return { state: "confirmed", txHash, blockHash: block };
      }
    } catch {
      // The transaction details route is optional; the indexed outputs directly attest inclusion.
    }
    try {
      const outputs = await this.deployment.provider.fetchUTxOs(txHash);
      return outputs.some((output) => output.input.txHash === txHash)
        ? { state: "confirmed", txHash }
        : { state: "unknown" };
    } catch (error) {
      return { state: notFound(error) ? "pending" : "unknown" };
    }
  }

  async queryReservation(receipt: Receipt, expectedOfferId?: string): Promise<ReservationQuery> {
    if (receipt.version !== 1 || receipt.network !== this.deployment.network) {
      throw new ProtocolError("wrong_network", "This receipt belongs to a different network.");
    }
    const ref = parseReservationRef(receipt.ref);
    if (receipt.closingTxHash && !hashPattern.test(receipt.closingTxHash)) {
      throw new ProtocolError("invalid_reservation", "Invalid closing transaction hash");
    }
    const result = { ref: receipt.ref };
    try {
      const located = await this.findReservation(ref);
      if (!located) return { ...result, state: "unknown" };
      const { datum, unit } = located;
      if (expectedOfferId && datum.offerId !== expectedOfferId) {
        throw new ProtocolError("invalid_reservation", "The reservation does not match the offer.");
      }
      if (await this.isLive(ref, unit)) {
        const now = await indexedTime(this.deployment.provider);
        return { ...result, datum, state: now < datum.deadlineMs ? "reserved" : "refundable" };
      }
      const closingTxHash = receipt.closingTxHash ?? await this.indexedSpendingHash(ref);
      if (closingTxHash) {
        const state = await this.verifyClose(ref, datum, closingTxHash);
        if (state) return { ...result, datum, state, closingTxHash };
      }
      // The spending transaction can appear before consumed_by_tx is populated.
      if (!closingTxHash && this.deployment.network === "preprod") {
        const { entries } = await this.history(item => item.offerId === datum.offerId);
        const resolved = entries.find(item => item.ref === receipt.ref);
        if (resolved?.closingTxHash) return resolved;
      }
      return { ...result, datum, state: "spent_unknown" };
    } catch (error) {
      if (error instanceof ProtocolError && error.code !== "provider_unavailable") throw error;
      return { ...result, state: "unknown" };
    }
  }

  private async buildClose(
    refText: string, payer: PayerSnapshotInput, ending: "released" | "refunded",
  ): Promise<UnsignedReservationTx> {
    const ref = parseReservationRef(refText);
    const located = await this.findReservation(ref);
    if (!located) throw new ProtocolError("invalid_reservation", "The reservation is not confirmed.");
    const { utxo, datum, unit } = located;
    if (!await this.isLive(ref, unit)) throw new ProtocolError("already_spent", "The reservation output has already been spent.");
    const snapshot = await this.builder.readPayer(payer);
    if (!samePaymentKey(snapshot.changeAddress, datum.buyer)) {
      throw new ProtocolError("unauthorized", "Only the buyer’s wallet can close this reservation.");
    }
    const now = await indexedTime(this.deployment.provider);
    const release = ending === "released";
    if (release ? now >= datum.deadlineMs : now < datum.deadlineMs) {
      throw new ProtocolError("invalid_validity", release ? "This reservation has expired." : "This reservation has not expired yet.");
    }
    const payments = this.payouts(datum, ending);
    const built = await this.build([
      spend.plutus({ utxo, script: this.script, redeemer: { data: release ? mConStr0([]) : mConStr1([]) } }),
      mint.plutus({ script: this.script, redeemer: { data: mConStr1([]) }, assets: { [markerName(datum.seedRef)]: -1n } }),
      guard.pubKey({ address: datum.buyer }),
      ...payments.map((payment) => output({
        label: "payout-" + payment.role,
        address: payment.address,
        value: { lovelace: payment.lovelace },
        datum: { type: "inline", data: taggedPayout(ref, payment.role) },
      })),
      validWindow(now, release ? Math.min(datum.deadlineMs, now + CLOSE_TTL_MS) : now + CLOSE_TTL_MS),
    ], snapshot);
    if (payments.some((payment) => !built.outputs.some((part) =>
      part.label === "payout-" + payment.role && part.value[oneAda] === payment.lovelace))) {
      throw new ProtocolError("invalid_reservation", "The settlement amounts do not match the reservation.");
    }
    return txResult(built, refText, datum);
  }

  private payouts(datum: ReservationDatum, ending: "released" | "refunded") {
    if (ending === "refunded") return [{ role: 2 as const, address: datum.buyer, lovelace: datum.principalLovelace }];
    return [
      { role: 0 as const, address: datum.seller, lovelace: datum.principalLovelace - datum.feeLovelace },
      { role: 1 as const, address: serializeAddressObj(pubKeyAddress(datum.platformKeyHash), 0), lovelace: datum.feeLovelace },
    ];
  }

  private async build(parts: TxPart[], payer: PayerSnapshotInput): Promise<BuiltTx> {
    try {
      return await this.builder.build(parts, { payer });
    } catch (error) {
      const code = (error as { code?: string } | null)?.code ?? "";
      if (/COLLATERAL/.test(code)) throw new ProtocolError("insufficient_collateral", "Insufficient collateral.", { cause: error });
      if (/INSUFFICIENT_FUNDS|BALANCE/.test(code)) throw new ProtocolError("insufficient_funds", "Insufficient funds for this transaction.", { cause: error });
      if (/VALIDITY|VALID_FROM|EXPIRED/.test(code)) throw new ProtocolError("invalid_validity", "Invalid confirmation window.", { cause: error });
      throw error;
    }
  }

  private async findReservation(ref: ReservationRef) {
    const { provider } = this.deployment;
    let outputs: UTxO[];
    try {
      outputs = await provider.fetchUTxOs(ref.txHash, ref.outputIndex);
    } catch (error) {
      if (notFound(error)) return undefined;
      throw providerError("Could not verify the UTxO", error);
    }
    const utxo = outputs.find((item) => equalsRef(item, ref));
    if (!utxo) return undefined;
    if (utxo.output.address !== this.address || !utxo.output.plutusData) {
      throw new ProtocolError("invalid_reservation", "This output does not belong to the reservation validator.");
    }
    const datum = decodeReservationDatum(utxo.output.plutusData);
    const unit = this.policyId + markerName(datum.seedRef);
    if (utxo.output.amount.length !== 2 || !amountMatches(utxo, unit, 1n) || !amountMatches(utxo, oneAda, datum.principalLovelace)) {
      throw new ProtocolError("invalid_reservation", "Invalid reservation marker or amount.");
    }
    return { utxo, datum, unit };
  }

  private async isLive(ref: ReservationRef, unit: string): Promise<boolean> {
    try {
      return (await this.deployment.provider.fetchAddressUTxOs(this.address, unit)).some((utxo) => equalsRef(utxo, ref));
    } catch (error) {
      if (notFound(error)) return false;
      throw providerError("Could not verify whether the reservation is still available.", error);
    }
  }

  private async indexedSpendingHash(ref: ReservationRef): Promise<string | undefined> {
    try {
      const tx = await this.deployment.provider.get("txs/" + ref.txHash + "/utxos");
      const indexed = (tx?.outputs as IndexedUtxo[] | undefined)?.find(({ output_index }) => output_index === ref.outputIndex)?.consumed_by_tx;
      return indexed && hashPattern.test(indexed) ? indexed : undefined;
    } catch {
      return undefined;
    }
  }

  private async verifyClose(ref: ReservationRef, datum: ReservationDatum, close: string) {
    if ((await this.queryConfirmation(close)).state !== "confirmed") return undefined;
    const index = await this.deployment.provider.get("txs/" + close + "/utxos");
    const consumed = (index?.inputs as IndexedUtxo[] | undefined)?.some((input) =>
      input.tx_hash === ref.txHash && input.output_index === ref.outputIndex && !input.collateral && !input.reference);
    if (!consumed) return undefined;
    const outputs = await this.deployment.provider.fetchUTxOs(close);
    return this.identifyPayout(ref, datum, outputs);
  }

  private identifyPayout(ref: ReservationRef, datum: ReservationDatum, outputs: UTxO[]) {
    return (["released", "refunded"] as const).find((ending) => this.payouts(datum, ending).every((payment) =>
      outputs.some((utxo) => utxo.output.address === payment.address && utxo.output.amount.length === 1 &&
        amountMatches(utxo, oneAda, payment.lovelace) &&
        utxo.output.plutusData === serializeData(taggedPayout(ref, payment.role)))));
  }
}
