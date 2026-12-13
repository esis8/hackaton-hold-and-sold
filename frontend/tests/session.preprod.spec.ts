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
const connected = (page: Page) => page.getByRole("banner").getByRole("button", { name: /^Connected wallet test[.]{3}[a-z0-9]{5}$/ });
const disconnected = (page: Page) => page.getByRole("banner").getByRole("button", { name: "Connect wallet" });

async function authorize(page: Page, query = "", id: "test" | "lace" = "test") {
  await wallet(page, id);
  await page.goto(origin + "/" + query);
  await disconnected(page).click();
  await page.getByRole("dialog").getByRole("button", { name: "Session wallet" }).click();
}

const notice = (page: Page) => page.getByRole("region", { name: "Wallet connection" });

async function closeNotice(page: Page) {
  await notice(page).getByRole("button", { name: "Close" }).click();
  await expect(notice(page)).toHaveCount(0);
}

test("shows the profile fallback and the last five address characters above the wallet menu", async ({ page }) => {
  await page.route("**/api/marketplace*", route => route.fulfill({ json: { profiles: [], listings: [] } }));
  await authorize(page);
  const button = connected(page);
  await expect(button).toBeVisible();
  await page.mouse.move(0, 0);
  await expect(button.locator(".avatar")).toHaveText("S");
  await expect(button.locator(".wallet-avatar")).toHaveCSS("border-top-color", "rgb(11, 124, 81)");
  await expect(button.locator(".wallet-avatar i")).toHaveCSS("background-color", "rgb(11, 124, 81)");
  const label = await button.locator(".wallet-address").innerText();
  await button.click();
  const dialog = page.getByRole("dialog");
  const address = await dialog.locator("code").first().innerText();
  expect(address).toMatch(/^addr_test1[a-z0-9]+$/);
  expect(label).toBe("test..." + address.slice(-5));
  await dialog.getByRole("button", { name: "Disconnect", exact: true }).click();
  await expect(notice(page).getByRole("status")).toContainText("Wallet disconnected");
  await expect(notice(page).getByRole("button", { name: "Connect again" })).toBeVisible();
  await closeNotice(page);
  await page.mouse.move(0, 0);
  await expect(disconnected(page)).toHaveCSS("background-color", "rgb(0, 107, 209)");
  await expect(disconnected(page).locator("svg")).toBeVisible();
  await expect(page.locator("header .wallet-avatar, header .network i")).toHaveCount(0);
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
  await expect(notice(page)).toContainText("Another tab ended this session.");
  await closeNotice(page);
  await closeNotice(tab);
  await expect(tab).toHaveURL(origin + "/");
  await expect(tab.getByRole("heading", { name: "Marketplace", exact: true })).toBeVisible();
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
  await closeNotice(page);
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
    await expect(notice(page).getByRole("alert")).toContainText(/wallet|reconnect|Preprod/i);
    await closeNotice(page);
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
    await expect(notice(page).getByRole("alert")).toContainText(/wallet|reconnect|Preprod/i);
    await closeNotice(page);
    await expect(disconnected(page)).toBeVisible();
    const counters = await walletCalls(page);
    expect(counters.signatures).toBe(0);
    expect(counters.requests).toBe(["revoked", "error"].includes(scenario) ? 0 : 1);
    expect(await page.evaluate(() => sessionStorage.getItem("hold-and-sold/preprod/wallet-v1"))).toBeNull();
  });
}

test("keeps the listing button labeled and disabled while restoring a wallet", async ({ page }) => {
  await page.route("**/api/marketplace*", route => route.fulfill({ json: { profiles: [], listings: [] } }));
  await authorize(page);
  await expect(connected(page)).toBeVisible();
  await page.goto(origin + "/sell?case=pending");
  await page.waitForFunction(() => typeof (window as unknown as { approve?: unknown }).approve === "function");
  const listing = page.getByRole("button", { name: "Connect wallet to list", exact: true });
  await expect(listing).toBeVisible();
  await expect(listing).toBeDisabled();
  await expect(listing.locator(".skeleton")).toHaveCount(0);
  await page.evaluate(() => (window as unknown as { approve(): void }).approve());
  await expect(page.getByRole("button", { name: "Sign and create link" })).toBeVisible();
  expect(await walletCalls(page)).toEqual({ requests: 1, signatures: 0 });
});

test("connecting keeps the wallet row stable and never paints a blue background behind the avatar", async ({ page }) => {
  await page.route("**/api/marketplace*", route => route.fulfill({ json: { profiles: [], listings: [] } }));
  await wallet(page);
  await page.goto(origin + "/?case=pending");
  await disconnected(page).click();
  await page.evaluate(() => document.fonts.ready);

  const dialog = page.getByRole("dialog");
  const choice = dialog.getByRole("button", { name: "Session wallet" });
  const size = async (width: number) => {
    await page.setViewportSize({ width, height: 800 });
    return dialog.boundingBox();
  };
  const widths = [1280, 390, 320];
  const before = [];
  for (const width of widths) before.push(await size(width));
  await choice.click();
  const stop = dialog.getByRole("button", { name: "Stop waiting" });
  await expect(stop).toBeVisible();
  for (const [i, width] of widths.entries()) {
    expect(await size(width)).toEqual(before[i]);
    expect(await stop.evaluate(button => {
      const text = document.createRange();
      text.selectNodeContents(button);
      return text.getClientRects().length === 1 && button.scrollWidth <= button.clientWidth;
    })).toBe(true);
  }

  const firstFrame = await page.evaluate(() => new Promise<string>(resolve => {
    const observer = new MutationObserver(() => {
      const button = document.querySelector("header .connected button");
      if (!button) return;
      observer.disconnect();
      resolve(getComputedStyle(button).backgroundColor);
    });
    observer.observe(document.querySelector("header")!, { attributes: true, childList: true, subtree: true });
    (window as unknown as { approve(): void }).approve();
  }));
  expect(firstFrame).toBe("rgba(0, 0, 0, 0)");
  await expect(connected(page)).toBeVisible();
  expect(await walletCalls(page)).toEqual({ requests: 1, signatures: 0 });
});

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

test("a session warning preserves the viewport, dismisses with Escape and never reconnects automatically", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 400 });
  await page.route("**/api/marketplace*", route => route.fulfill({ json: { profiles: [], listings: [] } }));
  await authorize(page);
  await expect(connected(page)).toBeVisible();
  await expect(page.getByText("No listings yet")).toBeVisible();
  const search = page.getByRole("searchbox");
  await search.focus();
  await page.evaluate(async () => { await document.fonts.ready; window.scrollTo(0, 85); });
  const position = () => page.evaluate(() => {
    const { x, y, width } = document.querySelector("h1")!.getBoundingClientRect();
    return { x, y, width, scroll: window.scrollY };
  });
  const before = await position();
  expect(before.scroll).toBeGreaterThan(0);
  await page.evaluate(() => {
    const { cardano } = window as unknown as { cardano: { test: { isEnabled(): Promise<boolean> } } };
    cardano.test.isEnabled = async () => { throw { code: -4 }; };
    window.dispatchEvent(new Event("focus"));
  });
  await expect(notice(page).getByRole("alert")).toContainText("Your wallet account changed or disconnected. Reconnect your wallet.");
  await expect(page.locator("dialog[open]")).toHaveCount(0);
  await expect(page.locator("main > .alert")).toHaveCount(0);
  await expect(search).toBeFocused();
  expect(await position()).toEqual(before);
  await page.keyboard.press("Escape");
  await expect(notice(page)).toHaveCount(0);
  await expect(search).toBeFocused();
  expect(await position()).toEqual(before);
  expect(await walletCalls(page)).toEqual({ requests: 1, signatures: 0 });
});
