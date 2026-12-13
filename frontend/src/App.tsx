import { Clock3, FlaskConical, Plus, Store, UserRound } from "lucide-react";
import { WalletDialog } from "./WalletDialog";
import { Marketplace } from "./Marketplace";
import { PhotoScope } from "./Photos";
import { Profile } from "./Profile";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ReservationQuery, SignedOffer } from "hold-and-sold-off-chain";
import { fixtureConfirmation, fixtureQuote, fixtureSend } from "./fixture";
import { dateTime, receiptFragment, shareUrl, tada } from "./links";
import { pendingFrom, readPending, savePending, type Action, type Quote } from "./operation";
import { accountId, disconnectWallet, previousWallet, rememberWallet, restoreWallet, savedWallet, watchSession } from "./walletSession";
import { chain, preprodPayer } from "./preprod";
import { network, queryReceipt, simulated, verifyOffer } from "./runtime";
import { Alert, Facts, PaymentAddresses, Row } from "./ui";
import { OfferView, Publish, ReceiptView } from "./views";
import { humanError } from "./status";
import { checkIdentity, extensions, signTransaction, WalletChanged, WrongWalletNetwork, type ConnectedWallet } from "./wallet";

const confirmLabels: Record<Action, string> = { reserve: "Reserve", release: "Release payment", refund: "Request a refund" };

export function App() {
  const [wallet, setWallet] = useState<ConnectedWallet>();
  const [linkVersion, setLinkVersion] = useState(0);
  useEffect(() => {
    const changed = () => {
      setQuote(undefined);
      setError("");
      setLinkVersion(version => version + 1);
    };
    window.addEventListener("hashchange", changed);
    return () => window.removeEventListener("hashchange", changed);
  }, []);
  const [restoring, setRestoring] = useState(!simulated);
  const [publishing, setPublishing] = useState(false);
  const [walletMenu, setWalletMenu] = useState(false);
  const [selectedPreprod, setSelectedPreprod] = useState(false);
  const [walletMessage, setWalletMessage] = useState("");
  const [actions, setActions] = useState(() => extensions());
  const [quote, setQuote] = useState<Quote>();
  const [pending, setPending] = useState(() => readPending(network));
  const showPending = simulated || Boolean(wallet && pending?.account === accountId(wallet));
  const canRedirect = useRef(showPending);
  canRedirect.current = showPending;
  const [error, setError] = useState("");
  const [stage, setStage] = useState("");
  const [reconciling, setReconciling] = useState(false);
  const [progress, setProgress] = useState("");
  const occupied = useRef(false);
  const checking = useRef(false);
  const quotePanel = useRef<HTMLElement>(null);

  useEffect(() => {
    if (quote) quotePanel.current?.focus();
    else if (pending || stage || error) window.scrollTo({ top: 0 });
  }, [quote, pending, stage, error]);

  useEffect(() => {
    if (simulated) return;
    const controller = new AbortController();
    const { signal } = controller;
    let candidate: string | undefined;
    const timer = window.setTimeout(() => {
      controller.abort();
      rememberWallet();
      setWalletMessage("The wallet did not respond. Open your extension and reconnect.");
      setRestoring(false);
    }, 20_000);
    const stop = watchSession((account) => {
      if (account !== savedWallet()?.account && candidate !== account) return;
      controller.abort();
      window.clearTimeout(timer);
      rememberWallet();
      setWallet(undefined);
      setWalletMenu(false);
      setQuote(undefined);
      setSelectedPreprod(false);
      setRestoring(false);
      setWalletMessage("Wallet disconnected in another tab.");
    });
    void previousWallet().then(async (previous) => {
      if (!previous || signal.aborted) return;
      candidate = previous.account;
      const connected = await restoreWallet(previous, signal);
      if (signal.aborted) return;
      rememberWallet(connected, previous.selected);
      setWallet(connected);
      setSelectedPreprod(previous.selected);
    }).catch((failure: unknown) => {
      if (signal.aborted) return;
      rememberWallet();
      setWalletMessage(humanError(failure, "Could not restore wallet access. Open your extension and reconnect."));
    }).finally(() => {
      candidate = undefined;
      window.clearTimeout(timer);
      if (!signal.aborted) setRestoring(false);
    });
    return () => { controller.abort(); window.clearTimeout(timer); stop?.(); };
  }, []);

  const walletError = useCallback((event: unknown) => {
    if (event instanceof WalletChanged || event instanceof WrongWalletNetwork) {
      disconnectWallet();
      setWallet(undefined);
      setQuote(undefined);
      setSelectedPreprod(false);
      setWalletMessage(humanError(event, "Check your wallet connection."));
    }
  }, []);
  const openWallet = () => {
    if (restoring) return;
    setActions(extensions());
    setWalletMenu(true);
  };
  const shared = { wallet, selectedPreprod, setPublishing, openWallet, walletError };

  useEffect(() => {
    if (!wallet) return;
    let active = true;
    const check = () => {
      if (occupied.current || document.hidden) return;
      void checkIdentity(wallet).catch((failure: unknown) => {
        if (!active) return;
        walletError(failure);
        setWalletMessage(humanError(failure, "The wallet extension is not responding. Reconnect your wallet."));
      });
    };
    window.addEventListener("focus", check);
    const timer = window.setInterval(check, 8000);
    return () => {
      active = false;
      window.removeEventListener("focus", check);
      window.clearInterval(timer);
    };
  }, [wallet, walletError]);

  const reconcile = useCallback(async () => {
    if (restoring || !pending || checking.current || occupied.current) return;
    checking.current = true;
    setReconciling(true);
    try {
      const protocol = simulated ? undefined : await chain();
      const confirmation = protocol ? await protocol.queryConfirmation(pending.hash) : await fixtureConfirmation(pending.hash);
      if (confirmation.state !== "confirmed") {
        setProgress(confirmation.state === "pending"
          ? "The provider has not confirmed the transaction yet. Check again in a moment."
          : "Confirmation is uncertain. Check again when the provider responds.");
        return;
      }
      const result = await queryReceipt(pending.receipt, pending.offerId);
      const confirmed = pending.action === "reserve"
        ? Boolean(result.datum) && result.state !== "unknown"
        : result.state === (pending.action === "release" ? "released" : "refunded") && result.closingTxHash === pending.hash;
      if (!confirmed) {
        setProgress("The transaction is on-chain. The output and amounts still need verification.");
        return;
      }
      savePending();
      setPending(undefined);
      setProgress("");
      if (!canRedirect.current) return;
      const receipt = { ...pending.receipt, closingTxHash: result.closingTxHash };
      history.replaceState(null, "", shareUrl(receiptFragment(receipt), "/reservation"));
      location.reload();
    } catch (failure) {
      setProgress(humanError(failure, "The provider did not respond. Refresh when it is available again."));
    } finally {
      setReconciling(false);
      checking.current = false;
    }
  }, [pending, restoring]);

  useEffect(() => {
    if (!pending) return;
    void reconcile();
    const timer = window.setInterval(() => { if (!document.hidden) void reconcile(); }, 12_000);
    return () => window.clearInterval(timer);
  }, [pending, reconcile]);

  async function prepare(action: Action, input: { offer?: SignedOffer; reservation?: ReservationQuery }) {
    if (pending || quote || occupied.current) return;
    if (!simulated && !wallet) { openWallet(); return; }
    occupied.current = true;
    setError("");
    setStage("Checking terms and network fees…");
    try {
      if (simulated) {
        setQuote(fixtureQuote(action, input.offer, input.reservation));
        return;
      }
      if (!wallet) return;
      const payer = await preprodPayer(wallet, selectedPreprod);
      const protocol = await chain();
      if (action === "reserve") {
        const offer = await verifyOffer(location.hash);
        if (offer.offerId !== input.offer?.offerId || await protocol.queryOfferStatus(offer) !== "available") {
          setError("This offer is no longer available. Refresh its status before continuing.");
          return;
        }
      }
      const transaction = action === "reserve" ? await protocol.buildReserve(location.hash, payer)
        : action === "release" ? await protocol.buildRelease(input.reservation!.ref, payer)
        : await protocol.buildRefund(input.reservation!.ref, payer);
      setQuote({ ...transaction, action, walletAddress: wallet.address });
    } catch (failure) {
      walletError(failure);
      setError(humanError(failure, "Could not prepare the transaction. Refresh the status and check your provider.", action === "reserve"));
    } finally {
      setStage("");
      occupied.current = false;
    }
  }

  async function send() {
    if (!quote || pending || occupied.current) return;
    if (!quote.simulation && wallet?.address !== quote.walletAddress) {
      setError("Your account changed after you prepared the transaction. Prepare it again.");
      setQuote(undefined);
      return;
    }
    occupied.current = true;
    setError("");
    let attempt: ReturnType<typeof pendingFrom> | undefined;
    try {
      let signed = "";
      if (wallet && !quote.simulation) {
        await preprodPayer(wallet, selectedPreprod);
        setStage("Signature requested. Review and approve the transaction in your wallet.");
        signed = await signTransaction(wallet, quote.tx);
      } else {
        setStage("Simulating the signature…");
        await new Promise((resolve) => setTimeout(resolve, 350));
      }
      attempt = pendingFrom(quote, network, wallet && accountId(wallet));
      savePending(attempt);
      setStage("Submitting transaction…");
      const hash = quote.simulation ? fixtureSend(quote.txHash) : await wallet!.api.submitTx(signed);
      if (hash.toLowerCase() === attempt.hash) attempt = { ...attempt, submission: "sent" };
    } catch (failure) {
      walletError(failure);
      if (!attempt) setError(humanError(failure, "Could not sign. Check your wallet and try again."));
    } finally {
      if (attempt) {
        savePending(attempt);
        setPending(attempt);
      }
      setQuote(undefined);
      setStage("");
      occupied.current = false;
    }
  }

  const walletLabel = wallet
    ? wallet.address.replace(/^addr_/, "").slice(0, 4) + "..." + wallet.address.slice(-4)
    : restoring ? "Restoring wallet…" : "Connect wallet";
  const path = location.pathname;
  const viewingOffer = path === "/offer" || location.hash.startsWith("#hs1=");
  const viewingReceipt = path === "/reservation" || location.hash.startsWith("#hsr1=");
  const busy = Boolean(stage || pending || quote || restoring);

  const storefront = path.startsWith("/@") ? path.slice(2).toLowerCase() : undefined;
  const selling = path === "/sell" || simulated;
  const profile = path === "/profile";
  const route = viewingOffer ? "/offer" : viewingReceipt ? "/reservation" : selling ? "/sell" : profile ? "/profile" : "/";
  const links = [
    { href: "/", title: "Marketplace", short: "Market", Icon: Store },
    { href: "/sell", title: simulated ? "Examples" : "List an item", short: "Sell", Icon: Plus },
    { href: "/reservation", title: simulated || !wallet ? "Verify reservation" : "Purchases & sales", short: "History", Icon: Clock3 },
    { href: "/profile", title: "Your profile", short: "Profile", Icon: UserRound },
  ].filter(link=>!simulated || link.href==="/sell" || link.href==="/reservation");
  const mobileTitle = viewingOffer ? "Offer" : viewingReceipt ? "History" : storefront !== undefined ? "@" + storefront :
    links.find(link=>link.href===route)?.title;
  return <PhotoScope account={wallet?.address}>
    <a className="sr skip" href="#main-content" onClick={event => {
      event.preventDefault();
      document.getElementById("main-content")?.focus();
    }}>Skip to content</a>
    <header className="top">
      <div className="top-inner">
        <a className="brand" href="/" aria-label="Hold & Sold home">
          <picture><source media="(max-width: 959px)" srcSet="/mark.svg" /><img src="/hold-and-sold.svg" alt=""/></picture>
          <span>{mobileTitle}</span>
        </a>
        <nav className="segmented" aria-label="Main navigation">
          {links.filter(link=>link.href!=="/profile").map(link =>
            <a key={link.href} href={link.href} aria-current={route === link.href ? "page" : undefined}>{link.title}</a>)}
        </nav>
        <div className={wallet ? "top-actions connected" : "top-actions"}>
          <span className={simulated ? "network demo" : "network"}><FlaskConical />{simulated ? "Simulation" : "Preprod"}<i aria-hidden="true" /></span>
          {!simulated && <button type="button" className="wallet-button" aria-haspopup="dialog" aria-expanded={walletMenu}
            aria-label={wallet ? "Connected wallet " + walletLabel : undefined}
            disabled={Boolean(stage || publishing || restoring)} onClick={openWallet}>{walletLabel}</button>}
        </div>
      </div>
    </header>
    <nav className="bottom-nav" aria-label="Mobile navigation">
      {links.map(({href,short,Icon,title}) => <a key={href} href={href} aria-label={title}
        aria-current={route===href ? "page" : undefined}><Icon />{simulated ? title : short}</a>)}
    </nav>

    <main className="shell" id="main-content" tabIndex={-1}>
      {simulated && <div className="demo-banner">Simulation mode. Signatures, transaction hashes and statuses are examples. No funds move on Preprod.</div>}
      {walletMessage && <Alert danger>{walletMessage}</Alert>}
      {wallet && !wallet.api.cip142 && <label className="check">
        <input type="checkbox" checked={selectedPreprod} onChange={(event) => { setSelectedPreprod(event.target.checked); rememberWallet(wallet, event.target.checked); }} />
        I selected Preprod in my wallet extension. Hold & Sold will verify my UTxOs before signing.
      </label>}
      {error && <Alert danger>{error}</Alert>}
      {stage && <Alert>{stage}</Alert>}

      {pending && !showPending && !restoring && <Alert>A previous submission is being checked. Reconnect the submitting wallet to see details.</Alert>}
      {pending && showPending && <section className="panel pending" aria-label="Pending transaction">
        <div>
          <span className="tag amber">{pending.submission === "sent" ? "Submitted, awaiting confirmation" : "Submission status unknown"}</span>
          <p>{progress || "Checking for on-chain confirmation."}</p>
          <code>{pending.hash}</code>
          <small>Network fee · {tada(BigInt(pending.fee))}</small>
        </div>
        <button className="secondary" type="button" onClick={() => void reconcile()} disabled={reconciling}>{reconciling ? "Checking…" : "Check confirmation"}</button>
      </section>}

      {viewingOffer ? <OfferView key={linkVersion} wallet={wallet} openWallet={openWallet} disabled={busy} reserve={(offer) => void prepare("reserve", { offer })} />
        : viewingReceipt ? <ReceiptView key={linkVersion} wallet={wallet} walletError={walletError} disabled={busy}
          close={(action, reservation) => void prepare(action, { reservation })} />
        : selling ? <Publish context={shared} />
        : profile ? <Profile context={shared} />
        : <Marketplace address={wallet?.address} username={storefront} />}

      {quote && <aside ref={quotePanel} tabIndex={-1} className="panel quote" role="region" aria-label="Review transaction" aria-live="polite">
        <div>
          <h2>Review transaction</h2>
          <Facts>
            <Row label={quote.action === "refund" ? "Buyer receives" : "Reserved amount"}>{tada(quote.datum.principalLovelace)}</Row>
            <Row label={quote.action === "refund" ? "Platform fee" : "Seller fee"}>
              {tada(quote.action === "refund" ? 0n : quote.datum.feeLovelace)}
            </Row>
            {quote.action !== "refund" && <Row label="Seller receives">{tada(quote.datum.principalLovelace - quote.datum.feeLovelace)}</Row>}
            <Row label={quote.action === "refund" ? "Expired" : "Expires"}>{dateTime(quote.datum.deadlineMs)}</Row>
            <Row label="Network fee" strong>{tada(quote.networkFeeLovelace)}</Row>
          </Facts>
        </div>
        <PaymentAddresses datum={quote.datum} refund={quote.action === "refund"} />
        <div className="buttons">
          <button type="button" className="secondary" disabled={Boolean(stage)} onClick={() => setQuote(undefined)}>Cancel</button>
          <button type="button" disabled={Boolean(stage)} onClick={() => void send()}>{stage || ("Sign to " + confirmLabels[quote.action].toLowerCase())}</button>
        </div>
      </aside>}

      {walletMenu && <WalletDialog actions={actions} wallet={wallet} selectedPreprod={selectedPreprod} walletError={walletError} close={() => setWalletMenu(false)}
        disconnect={() => { disconnectWallet(); setWallet(undefined); setQuote(undefined); setSelectedPreprod(false); setWalletMenu(false); setWalletMessage("Wallet disconnected."); }}
        choose={(connected) => {
          rememberWallet(connected);
          setWalletMessage("");
          setWallet(connected);
          setQuote(undefined);
          setSelectedPreprod(false);
          setWalletMenu(false);
        }} />}
      {(viewingOffer || viewingReceipt || selling) && <footer><span>Hold &amp; Sold</span><span>{simulated ? "Simulation mode" : "Cardano Preprod · Test tADA"}</span></footer>}
    </main>
  </PhotoScope>;
}
