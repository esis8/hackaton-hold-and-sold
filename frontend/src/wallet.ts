import { addWitnesses, deserializeAddress, pubKeyAddress, serializeAddressObj, toMeshUtxo, type UTxO } from "@meshsdk/core";
import { ProtocolError, type OfferSignature, type ReservationDatum } from "hold-and-sold-off-chain";

export type WalletApi = {
  getNetworkId(): Promise<number>;
  getChangeAddress(): Promise<string>;
  getUsedAddresses?(): Promise<string[]>;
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

export type ConnectedWallet = { id: string; name: string; api: WalletApi; extension: Extension; address: string; addressHex: string; addresses: string[] };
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
  if (error instanceof WalletChanged) throw error;
  if (code === -4 || code === -3) {
    throw new WalletChanged("Your wallet account changed or disconnected. Reconnect your wallet.");
  }
  throw error;
}

function addressFromHex(hex: string): string {
  const normalized = hex.toLowerCase();
  if (!/^(?:(?:00|20)[a-f0-9]{112}|60[a-f0-9]{56})$/.test(normalized)) {
    throw new WrongWalletNetwork("Your wallet must use a testnet address with a payment key.");
  }
  return serializeAddressObj(pubKeyAddress(normalized.slice(2, 58), normalized.slice(58), normalized.startsWith("20")), 0);
}

async function readIdentity(api: WalletApi) {
  if (await api.getNetworkId() !== 0) throw new WrongWalletNetwork("Select Preprod in your wallet extension.");
  if (api.cip142 && await api.cip142.getNetworkMagic() !== 1) {
    throw new WrongWalletNetwork("Your wallet is on another testnet. Select Preprod.");
  }
  return (await api.getChangeAddress()).toLowerCase();
}

export async function connect(id: string, extension: Extension, signal: AbortSignal): Promise<ConnectedWallet> {
  try {
    const api = extension.supportedExtensions?.some(({ cip }) => cip === 142)
      ? await extension.enable({ extensions: [{ cip: 142 }] }) : await extension.enable();
    signal.throwIfAborted();
    const addressHex = await readIdentity(api);
    signal.throwIfAborted();
    const address = addressFromHex(addressHex);
    const used = api.getUsedAddresses ? await api.getUsedAddresses() : [];
    const addresses = Array.from(new Set([address, ...used.map(addressFromHex)]));
    signal.throwIfAborted();
    if (used.length && addressHex !== await readIdentity(api)) throw new WalletChanged("The account changed while connecting. Reconnect your wallet.");
    return { id, name: extension.name, api, extension, address, addressHex, addresses };
  } catch (error) {
    if ((error as CipError | null)?.code === -3) {
      throw new ProtocolError("wallet_declined", "Wallet access was declined. Review the connection in your extension and try again.");
    }
    return changed(error);
  }
}

export async function checkIdentity(wallet: ConnectedWallet) {
  try {
    if (wallet.extension.isEnabled && !await wallet.extension.isEnabled()) {
      throw new WalletChanged("Your extension ended the session. Reconnect your wallet.");
    }
    if (wallet.addressHex !== await readIdentity(wallet.api)) {
      throw new WalletChanged("Your account address changed. Reconnect your wallet.");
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

export function ownsAddress(wallet: ConnectedWallet, address: string) {
  const key = deserializeAddress(address).pubKeyHash;
  return Boolean(key && wallet.addresses.some((item) => deserializeAddress(item).pubKeyHash === key));
}

export function canClose(wallet: ConnectedWallet | undefined, datum: ReservationDatum) {
  return Boolean(wallet && deserializeAddress(wallet.address).pubKeyHash === deserializeAddress(datum.buyer).pubKeyHash);
}

export async function signOffer(wallet: ConnectedWallet, payload: string, signal?: AbortSignal): Promise<OfferSignature> {
  try {
    await checkIdentity(wallet);
    signal?.throwIfAborted();
    const signature = await wallet.api.signData(wallet.addressHex, payload);
    signal?.throwIfAborted();
    await checkIdentity(wallet);
    return signature;
  } catch (error) {
    if ((error as CipError | null)?.code === 3) throw new ProtocolError("wallet_declined", "The wallet rejected the offer signature.");
    return changed(error);
  }
}

export async function signTransaction(wallet: ConnectedWallet, tx: string): Promise<string> {
  try {
    await checkIdentity(wallet);
    const witnesses = await wallet.api.signTx(tx, true);
    const signed = await addWitnesses(tx, witnesses);
    await checkIdentity(wallet);
    return signed;
  } catch (error) {
    if ((error as CipError | null)?.code === 2) throw new ProtocolError("wallet_declined", "The wallet rejected the transaction signature.");
    return changed(error);
  }
}
