import { expect, test, type Page } from "@playwright/test";

async function wallet(page: Page, id: "test" | "lace" = "test") {
  await page.context().addInitScript((id) => {
    const config = new URL(location.href).searchParams.get("case");
    const state = window as unknown as {
      cardano: unknown; requests: number; signatures: number; approve(): void;
    };
    state.requests = 0;
    state.signatures = 0;
    // Lace starts each document disconnected, even when the site still has access.
    let enabled = id !== "lace";
    state.cardano = { [id]: {
      name: "Session wallet",
      supportedExtensions: [{ cip: 142 }],
      isEnabled: async () => {
        if (config === "error") throw new Error("Extension disconnected");
        return enabled && config !== "revoked";
      },
      enable: async () => {
        state.requests++;
        if (config === "declined") throw { code: -3 };
        if (config === "pending") await new Promise<void>((resolve) => { state.approve = resolve; });
        enabled = true;
        return {
          getNetworkId: async () => config === "mainnet" ? 1 : 0,
          getChangeAddress: async () => "60" + (config === "changed" ? "12" : "34").repeat(28),
          cip142: { getNetworkMagic: async () => config === "preview" ? 2 : 1 },
          signData: async () => { state.signatures++; },
          signTx: async () => { state.signatures++; },
          submitTx: async () => { state.signatures++; },
        };
      },
    } };
  }, id);
}

const origin = "http://127.0.0.1:4183";
const connected = (page: Page) => page.getByRole("banner").getByRole("button", { name: /^Connected wallet test[.]{3}[a-z0-9]{4}$/ });
const disconnected = (page: Page) => page.getByRole("banner").getByRole("button", { name: "Connect wallet" });

async function authorize(page: Page, query = "", id: "test" | "lace" = "test") {
  await wallet(page, id);
  await page.goto(origin + "/" + query);
  await disconnected(page).click();
  await page.getByRole("dialog").getByRole("button", { name: "Session wallet" }).click();
}

test("shows the wallet status and the last four address characters in the header", async ({ page }) => {
  await authorize(page);
  const button = connected(page);
  await expect(button).toBeVisible();
  await page.mouse.move(0, 0);
  await expect(button).toHaveCSS("background-color", "rgb(224, 246, 233)");
  await expect(page.locator(".network i")).toHaveCSS("background-color", "rgb(22, 133, 81)");
  const label = await button.innerText();
  await button.click();
  const dialog = page.getByRole("dialog");
  const address = await dialog.locator("code").first().innerText();
  expect(address).toMatch(/^addr_test1[a-z0-9]+$/);
  expect(label).toBe("test..." + address.slice(-4));
  await dialog.getByRole("button", { name: "Disconnect", exact: true }).click();
  await page.mouse.move(0, 0);
  await expect(disconnected(page)).toHaveCSS("background-color", "rgb(243, 244, 246)");
  await expect(page.locator(".network i")).toHaveCSS("background-color", "rgb(118, 120, 129)");
});

test("restores a verified wallet on reload, navigation and another tab, and disconnects all tabs", async ({ page, browser }) => {
  test.setTimeout(90_000);
  await authorize(page);
  await expect(connected(page)).toBeVisible();
  await page.reload();
  await expect(connected(page)).toBeVisible();
  await page.getByRole("link", { name: "Purchases & sales" }).click();
  await expect(connected(page)).toBeVisible();
  const tab = await page.context().newPage();
  await tab.goto(origin + "/reservation");
  await expect(connected(tab)).toBeVisible({ timeout: 15_000 });
  expect(await tab.evaluate(() => JSON.stringify(sessionStorage))).not.toContain("34".repeat(28));
  const isolated = await browser.newContext();
  const stranger = await isolated.newPage();
  await wallet(stranger);
  await stranger.goto(origin);
  await expect(disconnected(stranger)).toBeVisible();
  await isolated.close();
  await connected(tab).click();
  await tab.getByRole("button", { name: "Disconnect", exact: true }).click();
  await expect(disconnected(page)).toBeVisible();
  await expect(disconnected(tab)).toBeVisible();
  await page.reload();
  await expect(disconnected(page)).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { requests: number }).requests)).toBe(0);
});

function walletCalls(page: Page) {
  return page.evaluate(() => {
    const { requests, signatures } = window as unknown as { requests: number; signatures: number };
    return { requests, signatures };
  });
}

test("restores Lace once per page and respects an explicit disconnect", async ({ page }) => {
  await authorize(page, "", "lace");
  await expect(connected(page)).toBeVisible();
  await page.reload();
  await expect(connected(page)).toBeVisible();
  expect(await walletCalls(page)).toEqual({ requests: 1, signatures: 0 });
  await page.getByRole("link", { name: "Purchases & sales" }).click();
  await expect(connected(page)).toBeVisible();
  expect(await walletCalls(page)).toEqual({ requests: 1, signatures: 0 });
  await connected(page).click();
  await page.getByRole("button", { name: "Disconnect", exact: true }).click();
  await expect(disconnected(page)).toBeVisible();
  await page.reload();
  await expect(disconnected(page)).toBeVisible();
  expect(await walletCalls(page)).toEqual({ requests: 0, signatures: 0 });
});

for (const scenario of ["declined", "preview", "changed"]) {
  test("clears the Lace session without retrying after " + scenario, async ({ page }) => {
    await authorize(page, "", "lace");
    await expect(connected(page)).toBeVisible();
    await page.goto(origin + "/?case=" + scenario);
    await expect(disconnected(page)).toBeVisible();
    expect(await walletCalls(page)).toEqual({ requests: 1, signatures: 0 });
    expect(await page.evaluate(() => sessionStorage.getItem("hold-and-sold/preprod/wallet-v1"))).toBeNull();
    await page.reload();
    await expect(disconnected(page)).toBeVisible();
    expect(await walletCalls(page)).toEqual({ requests: 0, signatures: 0 });
  });
}

for (const scenario of ["revoked", "error", "mainnet", "preview", "changed"]) {
  test("does not restore a wallet when access or identity changes: " + scenario, async ({ page }) => {
    await authorize(page);
    await expect(connected(page)).toBeVisible();
    await page.goto(origin + "/?case=" + scenario);
    await expect(disconnected(page)).toBeVisible();
    await expect(page.getByRole("alert").first()).toContainText(/wallet|reconnect|Preprod/i);
    const counters = await walletCalls(page);
    expect(counters.signatures).toBe(0);
    expect(counters.requests).toBe(["revoked", "error"].includes(scenario) ? 0 : 1);
    expect(await page.evaluate(() => sessionStorage.getItem("hold-and-sold/preprod/wallet-v1"))).toBeNull();
  });
}

test("closing the wallet prompt ignores a late authorization", async ({ page }) => {
  await authorize(page, "?case=pending");
  await expect(page.getByText(/Waiting for Session wallet/)).toBeVisible();
  await page.getByRole("button", { name: "Stop waiting" }).click();
  await page.evaluate(() => (window as unknown as { approve(): void }).approve());
  await expect(disconnected(page)).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem("hold-and-sold/preprod/wallet-v1"))).toBeNull();
});

test("a stalled authorization times out without retrying or accepting a late reply", async ({ page }) => {
  await page.clock.install();
  await authorize(page, "?case=pending");
  await page.clock.fastForward(61_000);
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText("No authorization received");
  await page.evaluate(() => (window as unknown as { approve(): void }).approve());
  expect(await page.evaluate(() => (window as unknown as { requests: number }).requests)).toBe(1);
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.getByRole("button", { name: "Close" }).click();
  await expect(disconnected(page)).toBeVisible();
});

test("declining access does not connect the wallet", async ({ page }) => {
  await authorize(page, "?case=declined");
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText("access was declined");
  await page.getByRole("button", { name: "Close" }).click();
  await expect(disconnected(page)).toBeVisible();
});
