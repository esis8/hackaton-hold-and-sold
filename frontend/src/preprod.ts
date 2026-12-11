import type { IFetcher, UTxO } from "@meshsdk/core";
import { createPreprodProxyProvider, HoldAndSold, ProtocolError, readReservationSettings } from "hold-and-sold-off-chain";
import type { ConnectedWallet } from "./wallet";
import { getPayer } from "./wallet";

type IndexedOutput = {
  tx_hash: string; output_index: number; address: string;
  amount: UTxO["output"]["amount"]; data_hash?: string; inline_datum?: string;
};

class IndexedHttpError extends Error {
  constructor(readonly status: number) { super("El proveedor respondió con HTTP " + status); }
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
      throw new ProtocolError("provider_unavailable", "El proveedor Preprod no está disponible. Volvé a consultar.", { cause: failure });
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
          if (!Array.isArray(data)) throw new Error("Listado de salidas inválido");
          rows = data as IndexedOutput[];
        } catch (error) {
          if (page === 1 && error instanceof IndexedHttpError) return [];
          throw new ProtocolError("provider_unavailable", "No se pudo consultar las salidas activas de Preprod.", { cause: error });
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
    throw new ProtocolError("provider_unavailable", "No se pudo verificar el proveedor Preprod. Revisá la conexión y la configuración local.", { cause: error });
  }
  if (magic !== 1 && magic !== "1") {
    throw new ProtocolError("wrong_network", "El proveedor efectivo no acredita el magic 1 de Preprod.");
  }
  verifiedAt = Date.now();
}

export async function preprodPayer(wallet: ConnectedWallet, confirmedSelection: boolean) {
  await requirePreprod();
  if (!wallet.api.cip142 && !confirmedSelection) {
    throw new ProtocolError("wrong_network", "Confirmá que seleccionaste Preprod en la extensión.");
  }
  const payer = await getPayer(wallet);
  if (wallet.api.cip142) return payer;
  if (!payer.utxos.length) {
    throw new ProtocolError("insufficient_funds", "Fondeá la wallet con tADA de Preprod para verificar la red.");
  }
  const addresses = new Set(payer.utxos.map(({ output }) => output.address));
  for (const address of addresses) {
    const indexed = await provider.fetchAddressUTxOs(address);
    if (payer.utxos.some(({ input, output }) => output.address === address &&
      indexed.some((utxo) => utxo.output.address === address &&
        utxo.input.txHash === input.txHash && utxo.input.outputIndex === input.outputIndex))) return payer;
  }
  throw new ProtocolError("wrong_network", "Los UTxOs de esta cuenta no se encontraron en Preprod. Revisá la red y el fondeo.");
}

function settings() {
  if (!__PREPROD_SETTINGS__.policyId || !__PREPROD_SETTINGS__.address) {
    throw new ProtocolError("terms_changed", "Falta configurar la instancia de Settings de Preprod en el proceso local.");
  }
  return __PREPROD_SETTINGS__;
}

let protocol: HoldAndSold | undefined;
export async function chain() {
  const deployment = settings();
  await requirePreprod();
  return protocol ??= new HoldAndSold({ network: "preprod", clock: "preprod", settings: deployment, provider });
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
    if (!Number.isSafeInteger(ms) || ms <= 0) throw new Error("Bloque inválido");
    return ms;
  } catch (error) {
    throw new ProtocolError("provider_unavailable", "No se pudo consultar el último bloque de Preprod.", { cause: error });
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
