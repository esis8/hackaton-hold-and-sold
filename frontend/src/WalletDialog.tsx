import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Check, ExternalLink, LoaderCircle, LogOut, TriangleAlert, UserRound, X } from "lucide-react";
import { CopyButton } from "./Icons";
import { checkWalletFunds } from "./preprod";
import { tada } from "./links";
import { humanError } from "./status";
import { Alert, Modal, type Notice, type WalletContext } from "./ui";
import { checkIdentity, connect, extensions, getPayer, type ConnectedWallet } from "./wallet";

export function WalletFeedback({ notice, action, disabled, reconnect, dismiss }: {
  notice: Notice; action: string; disabled: boolean; reconnect(): void; dismiss(): void;
}) {
  useEffect(() => {
    function escape(event: KeyboardEvent) {
      if (event.key === "Escape" && !event.defaultPrevented && !document.querySelector("dialog[open]")) dismiss();
    }
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [dismiss]);
  return <section className="wallet-feedback" aria-label="Wallet connection" data-warning={!!notice.danger}>
    <span aria-hidden="true">{notice.danger ? <TriangleAlert /> : <Check />}</span>
    <div role={notice.danger ? "alert" : "status"} aria-atomic="true">
      <strong>{notice.title}</strong>
      <p>{notice.message}</p>
    </div>
    <button type="button" className="secondary" disabled={disabled} onClick={reconnect}>{action}</button>
    <button type="button" className="quiet" aria-label="Close" onClick={dismiss}><X /></button>
  </section>;
}

function Balance({ wallet, selected }: { wallet: ConnectedWallet; selected: boolean }) {
  const [value, setValue] = useState("Checking…");
  useEffect(() => {
    if (!wallet.api.cip142 && !selected) { setValue("Select Preprod"); return; }
    let active = true;
    void getPayer(wallet).then(async ({ utxos }) => {
      const balance = utxos.reduce((total, item) =>
        total + BigInt(item.output.amount.find(asset=>asset.unit==="lovelace")?.quantity ?? "0"), 0n);
      await checkIdentity(wallet);
      if (active) setValue(tada(balance));
    }).catch(()=>{ if (active) setValue("Unavailable"); });
    return () => { active=false; };
  }, [wallet, selected]);
  return <strong title="Total of spendable wallet outputs">{value}</strong>;
}

export function WalletDialog({ actions, wallet, selectedPreprod, walletError, choose, disconnect, close }: {
  selectedPreprod: boolean;
  walletError: WalletContext["walletError"];
  actions: ReturnType<typeof extensions>;
  wallet?: ConnectedWallet;
  choose(wallet: ConnectedWallet): void;
  disconnect(): void;
  close(): void;
}) {
  const [output, setOutput] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [waiting, setWaiting] = useState<string>();
  const attempt = useRef<AbortController | null>(null);
  const cancel = () => { attempt.current?.abort(); close(); };
  useLayoutEffect(() => () => attempt.current?.abort(), []);
  return <Modal className="wallet-dialog" titleId="wallet-dialog-title" dismiss={cancel}>
    <div className="wallet-content">
    <div className="heading-row">
      {wallet && <span className="wallet-icon">{wallet.name[0].toUpperCase()}</span>}
      <div><h2 id="wallet-dialog-title">{wallet?.name ?? "Connect your wallet"}</h2>
        {wallet && <small className="connected-label">Connected · {wallet.api.cip142 || selectedPreprod ? "Preprod" : "Testnet"}</small>}</div>
      <button type="button" className="quiet" onClick={cancel} aria-label="Close"><X /></button>
    </div>
    {wallet && <>
      <div><div className="heading-row"><small>Payment address</small><CopyButton label="Copy" value={wallet.address}/></div>
        <code>{wallet.address}</code></div>
      <div className="wallet-facts">
        <div>Network <span className="network">{wallet.api.cip142 || selectedPreprod ? "Preprod" : "Unverified testnet"}</span></div>
        <div>Balance <Balance wallet={wallet} selected={selectedPreprod}/></div>
        <button type="button" className="text-link" disabled={busy} onClick={async () => {
        setBusy(true);
        setError("");
        setOutput(undefined);
        try {
          const { control } = await checkWalletFunds(wallet, selectedPreprod);
          const amount = control.output.amount.find(({ unit }) => unit === "lovelace");
          if (!amount) throw new Error("Missing lovelace amount.");
          setOutput(control.input.txHash + "#" + control.input.outputIndex + " · " + tada(BigInt(amount.quantity)));
        } catch (failure) {
          if (walletError(failure)) return;
          setError(humanError(failure, "Could not check the wallet. Reconnect and try again."));
        } finally {
          setBusy(false);
        }
      }}>Check Preprod funds<ExternalLink /></button>
      </div>
      {output && <p role="status">Verified unspent output<code>{output}</code></p>}
    </>}
    {!actions.length && <p className="muted">Open Hold &amp; Sold in a browser with a CIP-30 wallet extension and select Preprod in the wallet.</p>}
    {error && <Alert danger>{error}</Alert>}
    <div className="wallet-list">{wallet && <small>Switch wallet</small>}{actions.map(([key, extension]) =>
      waiting === key ? <div className="wallet-wait" key={key}>
        <LoaderCircle aria-hidden="true" />
        <div role="status">
          <strong title={extension.name}>Waiting for {extension.name}</strong>
          <small>Check your extension</small>
        </div>
        <button type="button" className="secondary" onClick={cancel}>Stop waiting</button>
      </div> :
      <button key={key} type="button" className="secondary" aria-label={extension.name}
        aria-pressed={wallet?.id===key} disabled={busy} onClick={async () => {
        const request = new AbortController();
        attempt.current = request;
        setBusy(true);
        setWaiting(key);
        setError("");
        const timeout = window.setTimeout(() => {
          if (request.signal.aborted) return;
          request.abort();
          setError("No authorization received. Close any pending request in your extension, unlock it and try again.");
          setWaiting(undefined);
          setBusy(false);
        }, 60_000);
        try {
          const connected = await connect(key, extension, request.signal);
          if (!request.signal.aborted) choose(connected);
        } catch (failure) {
          if (!request.signal.aborted) setError(humanError(failure, "Could not connect. Check your extension and try again."));
        } finally {
          window.clearTimeout(timeout);
          if (!request.signal.aborted) { setWaiting(undefined); setBusy(false); }
        }
      }}>
        <span className="wallet-icon">{extension.name[0].toUpperCase()}</span>
        {extension.name}<small>{wallet?.id===key ? "Connected" : "Installed"}</small>
      </button>)}</div>
    {wallet && <a className="button secondary wallet-profile" href="/profile"><UserRound />Your profile</a>}
    {wallet && <button className="disconnect" type="button" disabled={busy} onClick={disconnect}><LogOut />Disconnect</button>}
    <small className="center">We never ask for your recovery phrase. After disconnecting, you’ll stay disconnected until you connect again.</small>
    </div>
  </Modal>;
}
