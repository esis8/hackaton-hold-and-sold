import { MeshWallet, deserializeDatum, serializeData } from "@meshsdk/core";
import { describe, expect, it } from "vitest";
import { imageHash, encodeOfferFragment, offerPayloadHex, verifySignedOffer, type OfferImage, type OfferTerms } from "./offer.js";
import { decodeReservationDatum, markerName, reservationDatum, taggedPayout } from "./reservation-codec.js";
import { formatReservationRef, parseReservationRef } from "./protocol-types.js";

const seller = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words: MeshWallet.brew() } });
const image: OfferImage = {
  mime: "image/webp",
  bytes: Uint8Array.from(Buffer.from("UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAwA0JaQAA3AA/vuUAAA=", "base64")),
};
const expected = { network: "yaci", settingsPolicyId: "11".repeat(28) } as const;

async function terms(): Promise<OfferTerms> {
  return {
    ...expected, sellerAddress: await seller.getChangeAddress(), title: "Banco de madera",
    principalLovelace: 30_000_000n, feeLovelace: 2_000_000n, platformKeyHash: "22".repeat(28),
    expiresAtMs: 1_800_003_600_000, reserveDurationMs: 900_000, nonce: "aa".repeat(16), imageSha256: imageHash(image),
  };
}

describe("portable offer", () => {
  it("verifies the CIP-30 payment key and thumbnail", async () => {
    const input = await terms();
    const signed = await seller.signData(offerPayloadHex(input), input.sellerAddress);
    const fragment = encodeOfferFragment(signed, image);
    expect((await verifySignedOffer(fragment, expected)).terms).toEqual(input);
    await expect(verifySignedOffer(fragment, { ...expected, network: "preprod" })).rejects.toMatchObject({ code: "wrong_network" });
    const changed = image.bytes.slice();
    changed[20] ^= 1;
    await expect(verifySignedOffer(encodeOfferFragment(signed, { ...image, bytes: changed }), expected))
      .rejects.toMatchObject({ code: "invalid_offer" });
  });

  it("rejects a valid signature over a payload claiming another seller", async () => {
    const input = await terms();
    const other = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words: MeshWallet.brew() } });
    const signed = await other.signData(offerPayloadHex(input), await other.getChangeAddress());
    await expect(verifySignedOffer(encodeOfferFragment(signed, image), expected))
      .rejects.toMatchObject({ code: "invalid_signature" });
  });
});

describe("reservation builder ABI", () => {
  it("encodes the reservation and payout datum and distinguishes two seed outputs", async () => {
    const input = await terms();
    const seedRef = parseReservationRef("ab".repeat(32) + "#1");
    const datum = {
      buyer: input.sellerAddress, seller: input.sellerAddress, offerId: "cc".repeat(32), seedRef,
      feeLovelace: input.feeLovelace, platformKeyHash: input.platformKeyHash,
      deadlineMs: 1_800_000_000_000, principalLovelace: input.principalLovelace,
    };
    expect(decodeReservationDatum(serializeData(reservationDatum(datum)))).toEqual(datum);
    expect(formatReservationRef(seedRef)).toBe("ab".repeat(32) + "#1");
    expect(markerName(seedRef)).toMatch(/^[0-9a-f]{64}$/);
    expect(markerName(seedRef)).not.toBe(markerName({ ...seedRef, outputIndex: 2 }));
    expect(deserializeDatum(serializeData(taggedPayout(seedRef, 2)))).toMatchObject({ constructor: 0n });
    expect(() => parseReservationRef("ab".repeat(32) + "#01")).toThrow();
  });
});
