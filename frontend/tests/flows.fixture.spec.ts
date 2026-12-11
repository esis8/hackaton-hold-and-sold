import { expect, test } from "@playwright/test";
import { holdAndSoldFixtureV1 } from "hold-and-sold-off-chain/fixture";

test("una oferta firmada abre en un segundo perfil sin wallet y detecta una imagen alterada", async ({ browser, page }) => {
  await page.goto("/");
  await page.getByRole("link", { name: "Abrir oferta de ejemplo" }).first().click();
  await expect(page.getByText("Firma de la oferta verificada")).toBeVisible();
  const clean = await browser.newContext();
  const recipient = await clean.newPage();
  await recipient.goto(page.url());
  await expect(recipient.getByText("Dirección de cobro firmada")).toBeVisible();
  await expect(recipient.getByText("28 tADA", { exact: true })).toBeVisible();
  const damaged = new URL(page.url());
  const [mime, photo, signed, key]: string[] = JSON.parse(Buffer.from(damaged.hash.slice(5), "base64url").toString("utf8"));
  const bytes = Buffer.from(photo, "base64url");
  bytes[bytes.length - 1] ^= 1;
  damaged.hash = "#hs1=" + Buffer.from(JSON.stringify([mime, bytes.toString("base64url"), signed, key])).toString("base64url");
  await recipient.goto(damaged.href);
  await recipient.reload();
  await expect(recipient.getByRole("alert")).toContainText(/imagen|datos de oferta/i);
  await expect(recipient.getByRole("button", { name: "Preparar reserva" })).toHaveCount(0);
  await clean.close();
});

for (const { index, action, stage, closed } of [
  { index: 0, action: "liberación", stage: "liberar pago", closed: "Pago confirmado" },
  { index: 1, action: "reintegro", stage: "solicitar reintegro", closed: "Reintegro confirmado" },
]) {
  test("confirmación tardía y comprobante portable de " + action, async ({ page, browser }) => {
    await page.goto("/");
    await page.getByRole("link", { name: "Abrir oferta de ejemplo" }).nth(index).click();
    await page.getByRole("button", { name: "Preparar reserva" }).click();
    await expect(page.getByText("0,24 tADA", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Firmar para reservar" }).click();
    await expect(page.getByText("Enviada sin confirmar", { exact: true })).toBeVisible();
    await expect(page.getByText("El proveedor aún no confirmó la transacción", { exact: false })).toBeVisible();
    await page.reload();
    const prepare = page.getByRole("button", { name: "Preparar " + action });
    await expect(prepare).toBeVisible({ timeout: 15_000 });
    await prepare.click();
    await page.getByRole("button", { name: "Firmar para " + stage }).click();
    await expect(page.getByText("Enviada sin confirmar", { exact: true })).toBeVisible();
    await expect.poll(async () => {
      if (await page.getByText(closed, { exact: true }).isVisible()) return true;
      const refresh = page.getByRole("button", { name: "Actualizar confirmación" });
      if (await refresh.isEnabled({ timeout: 700 }).catch(() => false)) await refresh.click();
      return await page.getByText(closed, { exact: true }).isVisible();
    }, { timeout: 15_000, intervals: [400, 750, 1200] }).toBe(true);

    const share = await page.getByLabel("Enlace del comprobante verificado").inputValue();
    const clean = await browser.newContext();
    const seller = await clean.newPage();
    await seller.goto(share);
    await expect(seller.getByText(closed, { exact: true })).toBeVisible();
    await expect(seller.getByText(holdAndSoldFixtureV1.reservations[index].receipt.closingTxHash, { exact: true })).toBeVisible();
    await seller.reload();
    await expect(seller.getByText(closed, { exact: true })).toBeVisible();
    await clean.close();
  });
}

test("una salida consumida sin evidencia de cierre nunca habilita una firma", async ({ page }) => {
  const receipt = holdAndSoldFixtureV1.reservations[0].receipt;
  await page.goto("/reserva#hsr1=yaci:" + encodeURIComponent(receipt.ref) + ":" + "f".repeat(64));
  await expect(page.getByText("Salida consumida", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /Preparar (liberación|reintegro)/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Actualizar estado" })).toBeEnabled();
});

test("acepta una referencia cruda y rechaza una red incompatible", async ({ page }) => {
  const { ref } = holdAndSoldFixtureV1.reservations[0].receipt;
  await page.goto("/reserva");
  const field = page.getByLabel("Enlace o referencia de reserva");
  await field.fill("#hsr1=preprod:" + encodeURIComponent(ref));
  await page.getByRole("button", { name: "Verificar", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("otra red");
  await field.fill(ref);
  await page.getByRole("button", { name: "Verificar", exact: true }).click();
  await expect(page.getByText("Reserva confirmada", { exact: true })).toBeVisible();
});
