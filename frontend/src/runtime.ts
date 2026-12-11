import { ProtocolError, verifySignedOffer, type Receipt } from "hold-and-sold-off-chain";
import { fixture, fixtureReservation } from "./fixture";
import { shareUrl } from "./links";
import { chain } from "./preprod";

export const simulated = __FIXTURE_MODE__;
export const network = simulated ? fixture.network : "preprod";
const policyId = simulated ? fixture.settingsPolicyId : __PREPROD_SETTINGS__.policyId;

export async function verifyOffer(fragment: string) {
  if (!policyId) throw new ProtocolError("terms_changed", "Falta la identidad de Settings de Preprod.");
  shareUrl(fragment, "/oferta");
  return verifySignedOffer(fragment, { network, settingsPolicyId: policyId });
}

export async function queryReceipt(receipt: Receipt, offerId?: string) {
  return simulated ? fixtureReservation(receipt, offerId) : (await chain()).queryReservation(receipt, offerId);
}
