import {
  deserializeAddress, networkConfig, toMeshUtxo, TxBuilder, type IFetcher,
  type NetworkInput, type TxWallet, type UTxO,
} from "@meshsdk/core";
import { applyParts, launchParts, proposalTiming, proposeParts } from "@contracts-library/meshjs";
import { readSettingsDatum, settingsTermsData, type FeeTerms } from "./reservation-codec.js";
import { settingsRefFor, settingsScriptFor, type SettingsDeployment } from "./settings.js";
import { ProtocolError, type ReservationRef } from "./protocol-types.js";
import { paymentAddress } from "./offer.js";

export type ReservationSettingsRef = Readonly<{ policyId: string; tokenName: string; address: string }>;

export async function indexedTime(provider: IFetcher): Promise<number> {
  try {
    const block = await provider.get("blocks/latest");
    const milliseconds = Number(block?.time) * 1000;
    if (!Number.isSafeInteger(milliseconds) || milliseconds <= 0) throw new Error("Timestamp de bloque ausente");
    return milliseconds;
  } catch (error) {
    throw new ProtocolError("provider_unavailable", "No se pudo consultar el tiempo de cadena", { cause: error });
  }
}

export function checkSettingsReference(ref: ReservationSettingsRef): void {
  if (!/^[0-9a-f]{56}$/.test(ref.policyId) || !/^(?:[a-f0-9]{2}){1,32}$/.test(ref.tokenName) ||
    !ref.address.startsWith("addr_test1") || deserializeAddress(ref.address).scriptHash !== ref.policyId) {
    throw new ProtocolError("terms_changed", "Instancia de Settings inválida");
  }
}

export async function readReservationSettings(
  provider: IFetcher,
  settings: ReservationSettingsRef,
) {
  checkSettingsReference(settings);
  const unit = settings.policyId + settings.tokenName;
  let utxos: UTxO[];
  try {
    utxos = await provider.fetchAddressUTxOs(settings.address, unit);
  } catch (error) {
    throw new ProtocolError("provider_unavailable", "No se pudo consultar Settings", { cause: error });
  }
  const matches = utxos.filter(({ output }) => output.address === settings.address &&
    output.amount.length === 2 && output.amount.some((amount) => amount.unit === "lovelace") &&
    output.amount.some((amount) => amount.unit === unit && amount.quantity === "1"));
  if (matches.length !== 1 || !matches[0].output.plutusData) {
    throw new ProtocolError("terms_changed", "No hay Settings activo para las reservas");
  }
  const utxo = matches[0];
  try {
    return { utxo, ...readSettingsDatum(utxo.output.plutusData!) };
  } catch (error) {
    throw new ProtocolError("terms_changed", "El datum de Settings no es compatible", { cause: error });
  }
}

type AdminOptions = { provider: IFetcher; network: NetworkInput; wallet: TxWallet };

function requireTestnet(network: NetworkInput): void {
  if (networkConfig(network).networkId !== 0) throw new ProtocolError("wrong_network", "Settings requiere testnet");
}

export async function launchReservationSettings(
  input: AdminOptions & { terms: FeeTerms; seedRef?: ReservationRef },
) {
  requireTestnet(input.network);
  const builder = new TxBuilder({ network: input.network, provider: input.provider });
  const { utxos, changeAddress } = await builder.readPayer(input.wallet);
  const seed = input.seedRef
    ? utxos.find((utxo) => utxo.txHash === input.seedRef?.txHash && utxo.outputIndex === input.seedRef.outputIndex)
    : utxos[0];
  if (!seed) throw new ProtocolError("insufficient_funds", "No hay UTxO disponible para inicializar Settings");
  const authKeyHash = paymentAddress(changeAddress).pubKeyHash;
  const deployment: SettingsDeployment = {
    seedUtxo: { txHash: seed.txHash, outputIndex: seed.outputIndex }, authKeyHash, applyDelay: 0,
  };
  const built = await builder.build(launchParts({
    script: settingsScriptFor(deployment), seedUtxo: toMeshUtxo(seed),
    datum: { current: settingsTermsData(input.terms), next: null, nextApply: null },
    applyAuth: { kind: "key", hash: authKeyHash }, networkId: 0, minUtxoLovelace: 2_000_000n,
  }), { payer: input.wallet });
  return { tx: built.tx, txHash: built.txHash, deployment, settings: settingsRefFor(deployment, 0) };
}

export async function proposeReservationSettings(
  input: AdminOptions & { deployment: SettingsDeployment; terms: FeeTerms; ttlMs?: number },
) {
  requireTestnet(input.network);
  const builder = new TxBuilder({ network: input.network, provider: input.provider });
  const settings = settingsRefFor(input.deployment, 0);
  const { utxo, datum } = await readReservationSettings(input.provider, settings);
  const timing = {
    validFrom: await indexedTime(input.provider),
    ttlMs: input.ttlMs ?? 180_000,
    applyDelay: input.deployment.applyDelay,
  };
  const built = await builder.build(proposeParts({
    ...timing, settingsUtxo: utxo, datum, script: settingsScriptFor(input.deployment),
    newValue: settingsTermsData(input.terms), proposeAuth: { kind: "key", hash: input.deployment.authKeyHash },
  }), { payer: input.wallet });
  return { tx: built.tx, txHash: built.txHash, applyAfter: proposalTiming(timing).nextApply };
}

export async function applyReservationSettings(input: AdminOptions & { deployment: SettingsDeployment }) {
  requireTestnet(input.network);
  const builder = new TxBuilder({ network: input.network, provider: input.provider });
  const { utxo, datum } = await readReservationSettings(input.provider, settingsRefFor(input.deployment, 0));
  const built = await builder.build(applyParts({
    settingsUtxo: utxo, datum, script: settingsScriptFor(input.deployment),
    validFrom: await indexedTime(input.provider), applyAuth: { kind: "key", hash: input.deployment.authKeyHash },
  }), { payer: input.wallet });
  return { tx: built.tx, txHash: built.txHash };
}
