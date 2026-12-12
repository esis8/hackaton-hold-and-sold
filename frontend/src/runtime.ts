import { verifySignedOffer, type Receipt } from "hold-and-sold-off-chain";
import { fixture, fixtureReservation } from "./fixture";
import { shareUrl } from "./links";
import { chain, settings } from "./preprod";

export const simulated = __FIXTURE_MODE__;
export const network = simulated ? fixture.network : "preprod";

export async function verifyOffer(fragment: string) {
  const policyId = simulated ? fixture.settingsPolicyId : settings().policyId;
  shareUrl(fragment, "/offer");
  return verifySignedOffer(fragment, { network, settingsPolicyId: policyId });
}

export async function queryReceipt(receipt: Receipt, offerId?: string) {
  return simulated ? fixtureReservation(receipt, offerId) : (await chain()).queryReservation(receipt, offerId);
}
