import type { IFetcher, UTxO } from "@meshsdk/core";
import { createPreprodProxyProvider, HoldAndSold, ProtocolError, readReservationSettings } from "hold-and-sold-off-chain";
import type { ConnectedWallet } from "./wallet";
import { checkIdentity, getPayer } from "./wallet";

type IndexedOutput = {
  tx_hash: string; output_index: number; address: string;
  amount: UTxO["output"]["amount"]; data_hash?: string; inline_datum?: string;
};

class IndexedHttpError extends Error {
  constructor(readonly status: number) { super("The provider returned HTTP " + status); }
}

function requestStatus(failure: unknown): number | undefined {
  let value = failure;
  for (let depth = 0; depth < 2 && typeof value === "string"; depth += 1) {
    try { value = JSON.parse(value); } catch { return; }
  }
  const candidate = value as { status?: number; status_code?: number; response?: { status?: number } } | null;
  const status = candidate?.status ?? candidate?.status_code ?? candidate?.response?.status;
  return typeof status === "number" ? status : undefined;
}

async function checked<T>(request: () => Promise<T>): Promise<T> {
  try {
    return await request();
  } catch (failure) {
    // This Mesh version may reject with JSON text, while v1 expects error.status for 404.
    const status = requestStatus(failure);
    if (status === 404) throw new IndexedHttpError(status);
    if (status === 401 || status === 403 || status === 429 || (status !== undefined && status >= 500)) {
      throw new ProtocolError("provider_unavailable", "The Preprod provider is unavailable. Try again.", { cause: failure });
    }
    throw failure;
  }
}

let verifiedAt = 0;
const base = createPreprodProxyProvider();

// Mesh 2.0.1 returns [] on address errors. A missing reservation requires a successful lookup.
const provider: IFetcher = new Proxy(base, {
  get(target, key, receiver) {
    if (key !== "fetchAddressUTxOs") {
      const value: unknown = Reflect.get(target, key, receiver);
      if (typeof value !== "function") return value;
      if (key === "get" || key === "fetchUTxOs" || key === "evaluateTx") {
        return (...args: unknown[]) => checked(() => Reflect.apply(value, target, args));
      }
      return value.bind(target);
    }
    return async (address: string, asset?: string): Promise<UTxO[]> => {
      const route = "addresses/" + address + "/utxos" + (asset ? "/" + asset : "");
      const results: UTxO[] = [];
      for (let page = 1; ; page += 1) {
        let rows: IndexedOutput[];
        try {
          const data: unknown = await checked(() => target.get(route + "?count=100&page=" + page));
          if (!Array.isArray(data)) throw new Error("Invalid output list");
          rows = data as IndexedOutput[];
        } catch (error) {
          if (page === 1 && error instanceof IndexedHttpError) return [];
          throw new ProtocolError("provider_unavailable", "Could not fetch unspent outputs on Preprod.", { cause: error });
        }
        results.push(...rows.map((row): UTxO => ({
          input: { txHash: row.tx_hash, outputIndex: row.output_index },
          output: {
            address: row.address, amount: row.amount,
            dataHash: row.data_hash ?? undefined, plutusData: row.inline_datum ?? undefined,
          },
        })));
        if (rows.length < 100) return results;
      }
    };
  },
});

export async function requirePreprod() {
  if (Date.now() - verifiedAt < 30_000) return;
  let magic: unknown;
  try {
    const genesis = await provider.get("genesis");
    magic = genesis?.network_magic ?? genesis?.networkMagic;
  } catch (error) {
    throw new ProtocolError("provider_unavailable", "Could not verify the Preprod provider. Check your connection and local settings.", { cause: error });
  }
  if (magic !== 1 && magic !== "1") {
    throw new ProtocolError("wrong_network", "The provider did not report the Preprod network magic of 1.");
  }
  verifiedAt = Date.now();
}

export async function checkWalletFunds(wallet: ConnectedWallet, confirmedSelection: boolean) {
  await requirePreprod();
  if (!wallet.api.cip142 && !confirmedSelection) {
    throw new ProtocolError("wrong_network", "Confirm that you selected Preprod in your wallet extension.");
  }
  const payer = await getPayer(wallet);
  if (!payer.utxos.length) {
    throw new ProtocolError("insufficient_funds", "Fund your wallet with Preprod tADA to verify the network.");
  }
  const addresses = new Set(payer.utxos.map(({ output }) => output.address));
  for (const address of addresses) {
    const indexed = await provider.fetchAddressUTxOs(address);
    const control = payer.utxos.find(({ input, output }) => output.address === address &&
      indexed.some((utxo) => utxo.output.address === address &&
        utxo.input.txHash === input.txHash && utxo.input.outputIndex === input.outputIndex &&
        utxo.output.amount.length === output.amount.length &&
        output.amount.every(({ unit, quantity }) => utxo.output.amount.some((item) =>
          item.unit === unit && item.quantity === quantity))));
    if (control) {
      await checkIdentity(wallet);
      return { payer, control };
    }
  }
  throw new ProtocolError("wrong_network", "No matching UTxOs were found on Preprod. Check your network and balance.");
}

export async function preprodPayer(wallet: ConnectedWallet, confirmedSelection: boolean) {
  return (await checkWalletFunds(wallet, confirmedSelection)).payer;
}

export class SettingsConfigurationError extends Error {
  constructor() {
    super("Preprod Settings is not configured. Set the policy ID, token name and address on the local server, then restart it. You can still connect your wallet.");
  }
}

export function settings() {
  const { policyId, address, tokenName } = __PREPROD_SETTINGS__;
  if (!policyId || !address || !tokenName) throw new SettingsConfigurationError();
  return __PREPROD_SETTINGS__;
}

let protocol: HoldAndSold | undefined;
export async function chain() {
  const deployment = settings();
  await requirePreprod();
  return protocol ??= new HoldAndSold({ network: "preprod", clock: "preprod", settings: deployment, provider });
}

export async function walletReservations(wallet: ConnectedWallet, signal: AbortSignal) {
  await checkIdentity(wallet);
  const app = await chain();
  const results = await app.listWalletReservations(wallet.addresses, signal);
  signal.throwIfAborted();
  await checkIdentity(wallet);
  return results;
}

export async function currentTerms() {
  const deployment = settings();
  await requirePreprod();
  const { terms } = await readReservationSettings(provider, deployment);
  return terms;
}

export async function chainTime(): Promise<number> {
  try {
    const tip = await provider.get("blocks/latest");
    const ms = Number(tip?.time) * 1000;
    if (!Number.isSafeInteger(ms) || ms <= 0) throw new Error("Invalid block");
    return ms;
  } catch (error) {
    throw new ProtocolError("provider_unavailable", "Could not fetch the latest Preprod block.", { cause: error });
  }
}


export async function indexedFee(hash: string): Promise<bigint | undefined> {
  try {
    const tx = await provider.get("txs/" + hash);
    const fee: unknown = tx?.fees;
    if ((tx?.hash ?? tx?.tx_hash) === hash && typeof fee === "string" && /^\d{1,20}$/.test(fee)) return BigInt(fee);
  } catch {
    // The signed transaction or the index may be unavailable when opening a receipt.
  }
}
