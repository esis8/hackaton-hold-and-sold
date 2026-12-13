import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex } from "@noble/hashes/utils";
import { resetReservationLayouts } from "./reservationLayout";
import { checkWalletFunds } from "./preprod";
import { connect, extensions, WalletChanged, type ConnectedWallet } from "./wallet";

export const sellerLinkPrefix = "hold-and-sold/preprod/seller-link/";
const sessionKey = "hold-and-sold/preprod/wallet-v1";
export type Session = { extension: string; account: string; selected: boolean; magic: boolean };

export function accountId(wallet: ConnectedWallet) {
  return bytesToHex(sha256(new TextEncoder().encode("preprod/" + wallet.addressHex)));
}

function validSession(value: Session | null): value is Session {
  return Boolean(value && typeof value.extension === "string" && typeof value.account === "string" &&
    /^[0-9a-f]{64}$/.test(value.account) && typeof value.selected === "boolean" && typeof value.magic === "boolean");
}

export function savedWallet(): Session | undefined {
  try {
    const value = JSON.parse(sessionStorage.getItem(sessionKey) ?? "null") as Session | null;
    if (validSession(value)) return value;
  } catch {
    // The user can still connect manually when browser storage is unavailable.
  }
}

export function rememberWallet(wallet?: ConnectedWallet, selected = false) {
  if (!wallet || savedWallet()?.account !== accountId(wallet)) {
    resetReservationLayouts(Boolean(wallet));
    try {
      for (const key of Object.keys(sessionStorage)) {
        if (key.startsWith(sellerLinkPrefix)) sessionStorage.removeItem(key);
      }
    } catch {
      // Session storage may be unavailable.
    }
  }
  try {
    if (!wallet) return sessionStorage.removeItem(sessionKey);
    const session: Session = {
      extension: wallet.id, account: accountId(wallet), selected, magic: Boolean(wallet.api.cip142),
    };
    sessionStorage.setItem(sessionKey, JSON.stringify(session));
  } catch {
    // Keep the live connection in memory only.
  }
}

function channel() {
  try { return new BroadcastChannel(sessionKey); } catch { return undefined; }
}

export function disconnectWallet() {
  const previous = savedWallet();
  rememberWallet();
  if (!previous) return;
  const bus = channel();
  bus?.postMessage({ type: "disconnect", account: previous.account });
  bus?.close();
}

export function watchSession(onDisconnect: (account: string) => void) {
  const bus = channel();
  if (!bus) return;
  bus.onmessage = ({ data }) => {
    if (data?.type === "disconnect" && typeof data.account === "string") onDisconnect(data.account);
    if (data?.type !== "request") return;
    const session = savedWallet();
    if (session) bus.postMessage({ type: "session", session });
  };
  return () => bus.close();
}

export async function previousWallet(): Promise<Session | undefined> {
  const saved = savedWallet();
  if (saved) return saved;
  const bus = channel();
  if (!bus) return;
  return new Promise((resolve) => {
    const finish = (session?: Session) => {
      window.clearTimeout(timer);
      bus.close();
      resolve(session);
    };
    const timer = window.setTimeout(() => finish(), 1_200);
    bus.onmessage = ({ data }) => {
      if (data?.type === "session" && validSession(data.session)) finish(data.session);
    };
    bus.postMessage({ type: "request" });
  });
}

export async function restoreWallet(saved: Session, signal: AbortSignal) {
  const find = () => extensions().find(([id]) => id === saved.extension)?.[1];
  let extension = find();
  for (let tries = 0; !extension && tries < 20; tries++) {
    signal.throwIfAborted();
    await new Promise((resolve) => setTimeout(resolve, 100));
    extension = find();
  }
  const enabled = await extension?.isEnabled?.();
  // Lace resets isEnabled on each page load. Only enable() can confirm the saved site's grant.
  const reconnectLace = saved.extension === "lace" && enabled === false;
  if (!extension || (!enabled && !reconnectLace)) {
    throw new WalletChanged("Wallet access is unavailable. Connect your wallet to review access.");
  }
  signal.throwIfAborted();
  const wallet = await connect(saved.extension, extension, signal);
  if (saved.account !== accountId(wallet) || saved.magic !== Boolean(wallet.api.cip142)) {
    throw new WalletChanged("Your wallet account or network changed. Review it and reconnect.");
  }
  if (!wallet.api.cip142) {
    await checkWalletFunds(wallet, true);
    signal.throwIfAborted();
  }
  return wallet;
}
