import { customNetwork, type IFetcher } from "@meshsdk/core";
import { indexedTime } from "./reserve-settings.js";
import { ProtocolError } from "./protocol-types.js";

/** Recover the actual clock of the local devnet from its genesis and indexed tip. */
export async function readYaciClock(provider: IFetcher) {
  const genesis = await provider.get("genesis");
  if (Number(genesis?.network_magic) !== 42) {
    throw new ProtocolError("wrong_network", "This node is not the local Hold & Sold Yaci instance");
  }
  const slotLengthMs = Number(genesis.slot_length) * 1_000;
  const epochLength = Number(genesis.epoch_length);
  const block = await provider.get("blocks/latest");
  const slot = Number(block?.slot);
  const slotTime = Number(block?.time) * 1_000;
  if (!Number.isSafeInteger(slot) || slot < 0 || !Number.isSafeInteger(slotTime) || slotTime <= 0 ||
    !Number.isSafeInteger(slotLengthMs) || slotLengthMs <= 0 ||
    !Number.isSafeInteger(epochLength) || epochLength <= 0) {
    throw new ProtocolError("provider_unavailable", "Yaci returned incomplete clock data");
  }
  return customNetwork({ name: "devnet", magic: 42, systemStart: slotTime - slot * slotLengthMs, slotLengthMs, epochLength });
}

const delay = (milliseconds: number) => new Promise<void>((done) => setTimeout(done, milliseconds));

export async function waitForTx(provider: IFetcher, txHash: string, timeoutMs = 180_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const outputs = await provider.fetchUTxOs(txHash);
      if (outputs.some((output) => output.input.txHash === txHash)) return;
    } catch {
      // The indexer can return 404 before the transaction appears.
    }
    await delay(1_000);
  }
  throw new Error("The test transaction was not confirmed " + txHash);
}

export async function waitUntil(provider: IFetcher, time: number, timeoutMs = 600_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (await indexedTime(provider) < time) {
    if (Date.now() >= deadline) throw new Error("Chain time did not reach the expected deadline");
    await delay(1_000);
  }
}
