import { createHash } from "node:crypto";
import type { Page } from "@playwright/test";
import { createPreprodProxyProvider, HoldAndSold } from "hold-and-sold-off-chain";
import {
  deserializeAddress, mConStr0, mOutputReference, mPubKeyAddress, pubKeyAddress, scriptAddress, serializeAddressObj, serializeData,
} from "@meshsdk/core";

export type Ending = "reserved" | "refundable" | "released" | "refunded" | "unknown";

export async function reservationLedger(page: Page, seller: string, buyer: string, offerId: string, principal = 50_000_000) {
  const policyId = "55".repeat(28);
  const contract = new HoldAndSold({
    provider: createPreprodProxyProvider(), network: "preprod", clock: "preprod",
    settings: { policyId, tokenName: "73657474696e6773", address: serializeAddressObj(scriptAddress(policyId), 0) },
  });
  const platform = "33".repeat(28);
  const fee = 2_000_000;
  const hash = (index: number) => (40 + index).toString(16).repeat(32);
  const ledger = { closedAtSeconds: undefined as number | undefined, states: ["refunded"] as Ending[], receipt: "/reservation#hsr1=preprod:" + hash(0) + "%230" };

  await page.route("**/api/cardano/preprod/**", route => {
    const path = new URL(route.request().url()).pathname.slice("/api/cardano/preprod/".length);
    const summary = [];
    const live = [];
    const now = Math.floor(Date.now() / 1000);
    for (const [i, state] of ledger.states.entries()) {
      const lock = hash(i * 2);
      const close = hash(i * 2 + 1);
      const seed = mOutputReference(hash(i + 10), 0);
      const marker = createHash("sha256").update(serializeData(seed), "hex").digest("hex");
      const spent = state === "refunded" || state === "released";
      const deadline = spent && ledger.closedAtSeconds !== undefined ? ledger.closedAtSeconds - 10 :
        now + (state === "reserved" ? 900 : -4000);
      const datum = mConStr0([
        offerId, seed, mPubKeyAddress(deserializeAddress(buyer).pubKeyHash),
        mPubKeyAddress(deserializeAddress(seller).pubKeyHash), principal, fee, platform, deadline * 1000,
      ]);
      const output = {
        tx_hash: lock, output_index: 0, address: contract.address, inline_datum: serializeData(datum),
        consumed_by_tx: spent ? close : null,
        amount: [{ unit: "lovelace", quantity: String(principal) }, { unit: contract.policyId + marker, quantity: "1" }],
      };
      summary.push({ tx_hash: lock, block_time: deadline - 900 });
      if (path === "txs/" + lock + "/utxos") return route.fulfill({ json: { inputs: [], outputs: [output] } });
      if (path === "txs/" + lock || (spent && path === "txs/" + close)) return route.fulfill({
        json: { hash: path.slice(4), block: "dc".repeat(32), valid_contract: true, fees: "350000" },
      });
      if (state === "reserved" || state === "refundable") live.push(output);
      if (!spent) continue;
      summary.push({ tx_hash: close, block_time: deadline + 10 });
      if (path === "txs/" + close + "/utxos") {
        const payout = (address: string, role: number, amount: number) => ({
          address, tx_hash: close, output_index: role === 1 ? 1 : 0,
          amount: [{ unit: "lovelace", quantity: String(amount) }],
          inline_datum: serializeData(mConStr0([mOutputReference(lock, 0), role])),
        });
        const outputs = state === "refunded" ? [payout(buyer, 2, principal)] :
          [payout(seller, 0, principal - fee), payout(serializeAddressObj(pubKeyAddress(platform), 0), 1, fee)];
        return route.fulfill({ json: { inputs: [{ tx_hash: lock, output_index: 0 }], outputs } });
      }
    }
    const prefix = "addresses/" + contract.address;
    if (path === prefix + "/transactions") return route.fulfill({ json: summary });
    if (path === prefix + "/utxos") return route.fulfill({ json: live });
    if (path.startsWith(prefix + "/utxos/")) return route.fulfill({
      json: live.filter(output => output.amount.some(asset => path.endsWith("/" + asset.unit))),
    });
    return route.fallback();
  });
  return ledger;
}
