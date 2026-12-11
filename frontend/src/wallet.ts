import { addWitnesses, deserializeAddress, pubKeyAddress, serializeAddressObj, toMeshUtxo, type UTxO } from "@meshsdk/core";
import { ProtocolError, type OfferSignature, type ReservationDatum } from "hold-and-sold-off-chain";

export type WalletApi = {
  getNetworkId(): Promise<number>;
  getChangeAddress(): Promise<string>;
  getUtxos(): Promise<string[] | null>;
  signData(address: string, payload: string): Promise<OfferSignature>;
  signTx(tx: string, partialSign?: boolean): Promise<string>;
  submitTx(tx: string): Promise<string>;
  cip142?: { getNetworkMagic(): Promise<number> };
};

type Extension = {
  name: string;
  supportedExtensions?: { cip: number }[];
  enable(options?: { extensions: { cip: number }[] }): Promise<WalletApi>;
  isEnabled?(): Promise<boolean>;
};

export type ConnectedWallet = { name: string; api: WalletApi; extension: Extension; address: string; addressHex: string };
type CipError = { code?: number };
export class WalletChanged extends Error {}
export class WrongWalletNetwork extends ProtocolError {
  constructor(message: string) { super("wrong_network", message); }
}

export function extensions(): [string, Extension][] {
  const bridge = (window as unknown as { cardano?: Record<string, Partial<Extension>> }).cardano;
  return Object.entries(bridge ?? {}).filter((entry): entry is [string, Extension] =>
    typeof entry[1]?.enable === "function" && typeof entry[1]?.name === "string");
}

function changed(error: unknown): never {
  const code = (error as CipError | null)?.code;
  if (error instanceof WalletChanged || code === -4 || code === -3) {
    throw new WalletChanged("La wallet cambió de cuenta o se desconectó. Conectala de nuevo.");
  }
  throw error;
}

function addressFromHex(hex: string): string {
  const normalized = hex.toLowerCase();
  if (!/^(?:(?:00|20)[a-f0-9]{112}|60[a-f0-9]{56})$/.test(normalized)) {
    throw new WrongWalletNetwork("La wallet debe usar una dirección de cobro testnet con clave de pago.");
  }
  return serializeAddressObj(pubKeyAddress(normalized.slice(2, 58), normalized.slice(58), normalized.startsWith("20")), 0);
}

async function readIdentity(api: WalletApi) {
  if (await api.getNetworkId() !== 0) throw new WrongWalletNetwork("Seleccioná Preprod en la extensión.");
  if (api.cip142 && await api.cip142.getNetworkMagic() !== 1) {
    throw new WrongWalletNetwork("La extensión está en otra testnet. Seleccioná Preprod.");
  }
  return (await api.getChangeAddress()).toLowerCase();
}

export async function connect(extension: Extension): Promise<ConnectedWallet> {
  try {
    const api = extension.supportedExtensions?.some(({ cip }) => cip === 142)
      ? await extension.enable({ extensions: [{ cip: 142 }] }) : await extension.enable();
    const addressHex = await readIdentity(api);
    return { name: extension.name, api, extension, address: addressFromHex(addressHex), addressHex };
  } catch (error) {
    return changed(error);
  }
}

export async function checkIdentity(wallet: ConnectedWallet) {
  try {
    if (wallet.extension.isEnabled && !await wallet.extension.isEnabled()) {
      throw new WalletChanged("La extensión desconectó la sesión. Conectá la wallet de nuevo.");
    }
    if (wallet.addressHex !== await readIdentity(wallet.api)) {
      throw new WalletChanged("Cambió la dirección de la cuenta. Conectá la wallet de nuevo.");
    }
  } catch (error) {
    changed(error);
  }
}

export async function getPayer(wallet: ConnectedWallet) {
  await checkIdentity(wallet);
  try {
    const utxos: UTxO[] = (await wallet.api.getUtxos() ?? []).map((value) => toMeshUtxo(value));
    return { changeAddress: wallet.address, utxos };
  } catch (error) {
    return changed(error);
  }
}

export function canClose(wallet: ConnectedWallet | undefined, datum: ReservationDatum) {
  return Boolean(wallet && deserializeAddress(wallet.address).pubKeyHash === deserializeAddress(datum.buyer).pubKeyHash);
}

export async function signOffer(wallet: ConnectedWallet, payload: string): Promise<OfferSignature> {
  try {
    const signature = await wallet.api.signData(wallet.addressHex, payload);
    await checkIdentity(wallet);
    return signature;
  } catch (error) {
    if ((error as CipError | null)?.code === 3) throw new ProtocolError("wallet_declined", "La firma de la oferta fue rechazada.");
    return changed(error);
  }
}

export async function signTransaction(wallet: ConnectedWallet, tx: string): Promise<string> {
  try {
    const witnesses = await wallet.api.signTx(tx, true);
    const signed = await addWitnesses(tx, witnesses);
    await checkIdentity(wallet);
    return signed;
  } catch (error) {
    if ((error as CipError | null)?.code === 2) throw new ProtocolError("wallet_declined", "La firma de la transacción fue rechazada.");
    return changed(error);
  }
}
