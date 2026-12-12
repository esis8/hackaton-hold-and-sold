import { expect, test } from "@playwright/test";
import { pubKeyAddress, serializeAddressObj } from "@meshsdk/core";
import { holdAndSoldFixtureV1 } from "hold-and-sold-off-chain/fixture";

test("a second profile opens a signed offer without a wallet and detects a modified image", async ({ browser, page }) => {
  await page.goto("/");
  await page.getByRole("link", { name: "Open sample offer" }).first().click();
  await expect(page.getByText("Offer signature verified")).toBeVisible();
  const clean = await browser.newContext();
  const recipient = await clean.newPage();
  await recipient.goto(page.url());
  await expect(recipient.getByText("Signed payment address")).toBeVisible();
  await expect(recipient.getByText("28 tADA", { exact: true })).toBeVisible();
  const damaged = new URL(page.url());
  const [mime, photo, signed, key]: string[] = JSON.parse(Buffer.from(damaged.hash.slice(5), "base64url").toString("utf8"));
  const bytes = Buffer.from(photo, "base64url");
  bytes[bytes.length - 1] ^= 1;
  damaged.hash = "#hs1=" + Buffer.from(JSON.stringify([mime, bytes.toString("base64url"), signed, key])).toString("base64url");
  await recipient.goto(damaged.href);
  await recipient.reload();
  await expect(recipient.getByRole("alert")).toContainText(/image|offer data/i);
  await expect(recipient.getByRole("button", { name: "Prepare reservation" })).toHaveCount(0);
  await clean.close();
});

for (const { index, action, stage, closed } of [
  { index: 0, action: "payment release", stage: "release payment", closed: "Payment confirmed" },
  { index: 1, action: "refund", stage: "request a refund", closed: "Refund confirmed" },
]) {
  test("delayed confirmation and a shareable receipt for " + action, async ({ page, browser }) => {
    await page.goto("/");
    await page.getByRole("link", { name: "Open sample offer" }).nth(index).click();
    await page.getByRole("button", { name: "Prepare reservation" }).click();
    await expect(page.getByText("0.24 tADA", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Sign to reserve" }).click();
    await expect(page.getByText("Submitted, awaiting confirmation", { exact: true })).toBeVisible();
    await expect(page.getByText("The provider has not confirmed the transaction", { exact: false })).toBeVisible();
    await page.reload();
    const prepare = page.getByRole("button", { name: "Prepare " + action });
    await expect(prepare).toBeVisible({ timeout: 15_000 });
    await prepare.click();
    const review = page.getByRole("region", { name: "Review transaction" });
    const { buyer, seller: sellerAddress } = holdAndSoldFixtureV1.wallets;
    const platformAddress = serializeAddressObj(pubKeyAddress(holdAndSoldFixtureV1.reservations[index].platformKeyHash), 0);
    await expect(review.getByText(buyer, { exact: true })).toBeVisible();
    if (action === "refund") {
      await expect(review.getByText("0 tADA", { exact: true })).toBeVisible();
      await expect(review.getByText("30 tADA", { exact: true })).toBeVisible();
      await expect(review.getByText("Platform fee address")).toHaveCount(0);
    } else {
      await expect(review.getByText(sellerAddress, { exact: true })).toBeVisible();
      await expect(review.getByText(platformAddress, { exact: true })).toBeVisible();
    }
    await page.getByRole("button", { name: "Sign to " + stage }).click();
    await expect(page.getByText("Submitted, awaiting confirmation", { exact: true })).toBeVisible();
    await expect.poll(async () => {
      if (await page.getByText(closed, { exact: true }).isVisible()) return true;
      const refresh = page.getByRole("button", { name: "Check confirmation" });
      if (await refresh.isEnabled({ timeout: 700 }).catch(() => false)) await refresh.click();
      return await page.getByText(closed, { exact: true }).isVisible();
    }, { timeout: 15_000, intervals: [400, 750, 1200] }).toBe(true);

    const share = await page.getByLabel("Verified receipt link").inputValue();
    const clean = await browser.newContext();
    const seller = await clean.newPage();
    await seller.goto(share);
    await expect(seller.getByText(closed, { exact: true })).toBeVisible();
    await expect(seller.getByText(holdAndSoldFixtureV1.reservations[index].receipt.closingTxHash, { exact: true })).toBeVisible();
    await seller.reload();
    await expect(seller.getByText(closed, { exact: true })).toBeVisible();
    await expect(seller.getByText("Closing network fee")).toBeVisible();
    if (action === "refund") {
      await expect(seller.getByText("Amount refunded").locator("..")).toContainText("30 tADA");
      await expect(seller.getByText("Platform fee", { exact: true }).locator("..")).toContainText("0 tADA");
      await expect(seller.getByText(/Seller receives|Seller received|Seller fee/)).toHaveCount(0);
      await expect(seller.getByText(buyer, { exact: true })).toBeVisible();
    } else {
      await expect(seller.getByText("Seller received").locator("..")).toContainText("28 tADA");
      await expect(seller.getByText("Seller fee on sale").locator("..")).toContainText("2 tADA");
      await expect(seller.getByText(platformAddress, { exact: true })).toBeVisible();
    }
    await clean.close();
  });
}

test("a spent output without proof of settlement never enables signing", async ({ page }) => {
  const receipt = holdAndSoldFixtureV1.reservations[0].receipt;
  await page.goto("/reservation#hsr1=yaci:" + encodeURIComponent(receipt.ref) + ":" + "f".repeat(64));
  await expect(page.getByText("Output spent", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /Prepare (payment release|refund)/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Refresh status" })).toBeEnabled();
});

test("accepts a raw reference and rejects a mismatched network", async ({ page }) => {
  const { ref } = holdAndSoldFixtureV1.reservations[0].receipt;
  await page.goto("/reservation");
  const field = page.getByLabel("Reservation link or reference");
  await field.fill("#hsr1=preprod:" + encodeURIComponent(ref));
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("different network");
  await field.fill(ref);
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  await expect(page.getByText("Reservation confirmed", { exact: true })).toBeVisible();
});
