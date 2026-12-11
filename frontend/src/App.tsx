import { useCallback, useEffect, useRef, useState } from "react";
import type { ReservationQuery, SignedOffer } from "hold-and-sold-off-chain";
import { fixtureConfirmation, fixtureQuote, fixtureSend } from "./fixture";
import { receiptFragment, shareUrl, tada } from "./links";
import { pendingFrom, readPending, savePending, type Action, type Quote } from "./operation";
import { chain, preprodPayer } from "./preprod";
import { network, queryReceipt, simulated } from "./runtime";
import { Alert, Facts, Row } from "./ui";
import { OfferView, Publish, ReceiptView } from "./views";
import { humanError } from "./status";
import { checkIdentity, connect, extensions, signTransaction, WalletChanged, WrongWalletNetwork, type ConnectedWallet } from "./wallet";

const confirmLabels: Record<Action, string> = { reserve: "Reservar", release: "Liberar pago", refund: "Solicitar reintegro" };

export function App() {
  const [wallet, setWallet] = useState<ConnectedWallet>();
  const [walletMenu, setWalletMenu] = useState(false);
  const [selectedPreprod, setSelectedPreprod] = useState(false);
  const [walletMessage, setWalletMessage] = useState("");
  const [actions, setActions] = useState(() => extensions());
  const [quote, setQuote] = useState<Quote>();
  const [pending, setPending] = useState(() => readPending(network));
  const [error, setError] = useState("");
  const [stage, setStage] = useState("");
  const [reconciling, setReconciling] = useState(false);
  const [progress, setProgress] = useState("");
  const occupied = useRef(false);
  const checking = useRef(false);
  const quotePanel = useRef<HTMLElement>(null);

  useEffect(() => {
    if (quote) quotePanel.current?.focus();
  }, [quote]);

  const walletError = useCallback((event: unknown) => {
    if (event instanceof WalletChanged || event instanceof WrongWalletNetwork) {
      setWallet(undefined);
      setQuote(undefined);
      setSelectedPreprod(false);
      setWalletMessage(humanError(event, "Revisá la conexión de la wallet."));
    }
  }, []);
  const openWallet = () => {
    setActions(extensions());
    setWalletMenu(true);
  };
  const shared = { wallet, selectedPreprod, openWallet, walletError };

  useEffect(() => {
    if (!wallet) return;
    let active = true;
    const check = () => {
      if (occupied.current || document.hidden) return;
      void checkIdentity(wallet).catch((failure: unknown) => {
        if (!active) return;
        walletError(failure);
        setWalletMessage(humanError(failure, "La extensión no responde. Volvé a conectar la wallet."));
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
    if (!pending || checking.current || occupied.current) return;
    checking.current = true;
    setReconciling(true);
    try {
      const protocol = simulated ? undefined : await chain();
      const confirmation = protocol ? await protocol.queryConfirmation(pending.hash) : await fixtureConfirmation(pending.hash);
      if (confirmation.state !== "confirmed") {
        setProgress(confirmation.state === "pending"
          ? "El proveedor aún no confirmó la transacción. Podés actualizar esta consulta."
          : "Confirmación ambigua. Volvé a consultar cuando el proveedor responda.");
        return;
      }
      const result = await queryReceipt(pending.receipt, pending.offerId);
      const confirmed = pending.action === "reserve"
        ? Boolean(result.datum) && result.state !== "unknown"
        : result.state === (pending.action === "release" ? "released" : "refunded") && result.closingTxHash === pending.hash;
      if (!confirmed) {
        setProgress("El hash aparece en cadena. Todavía falta verificar la salida y sus importes.");
        return;
      }
      savePending();
      setPending(undefined);
      setProgress("");
      const receipt = { ...pending.receipt, closingTxHash: result.closingTxHash };
      history.replaceState(null, "", shareUrl(receiptFragment(receipt), "/reserva"));
      location.reload();
    } catch (failure) {
      setProgress(humanError(failure, "El proveedor no respondió. Actualizá la consulta cuando vuelva a estar disponible."));
    } finally {
      setReconciling(false);
      checking.current = false;
    }
  }, [pending]);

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
    setStage("Consultando condiciones y costo de red…");
    try {
      if (simulated) {
        setQuote(fixtureQuote(action, input.offer, input.reservation));
        return;
      }
      if (!wallet) return;
      const payer = await preprodPayer(wallet, selectedPreprod);
      const protocol = await chain();
      const transaction = action === "reserve" ? await protocol.buildReserve(location.hash, payer)
        : action === "release" ? await protocol.buildRelease(input.reservation!.ref, payer)
        : await protocol.buildRefund(input.reservation!.ref, payer);
      setQuote({ ...transaction, action, walletAddress: wallet.address });
    } catch (failure) {
      walletError(failure);
      setError(humanError(failure, "No se pudo preparar la transacción. Actualizá el estado y revisá el proveedor."));
    } finally {
      setStage("");
      occupied.current = false;
    }
  }

  async function send() {
    if (!quote || pending || occupied.current) return;
    if (!quote.simulation && wallet?.address !== quote.walletAddress) {
      setError("Cambió la cuenta después de preparar la transacción. Preparala de nuevo.");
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
        setStage("Firma solicitada. Revisá y aprobá la transacción en tu wallet.");
        signed = await signTransaction(wallet, quote.tx);
      } else {
        setStage("Firmando en simulación…");
        await new Promise((resolve) => setTimeout(resolve, 350));
      }
      attempt = pendingFrom(quote, network);
      savePending(attempt);
      setStage("Enviando transacción…");
      const hash = quote.simulation ? fixtureSend(quote.txHash) : await wallet!.api.submitTx(signed);
      if (hash.toLowerCase() === attempt.hash) attempt = { ...attempt, submission: "sent" };
    } catch (failure) {
      walletError(failure);
      if (!attempt) setError(humanError(failure, "No se pudo firmar. Revisá la wallet e intentá de nuevo."));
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

  const path = location.pathname;
  const viewingOffer = path === "/oferta" || location.hash.startsWith("#hs1=");
  const viewingReceipt = path === "/reserva" || location.hash.startsWith("#hsr1=");
  const busy = Boolean(stage || pending || quote);

  return <>
    <header className="top">
      <div className="top-inner">
        <a className="brand" href="/" aria-label="Hold & Sold, inicio"><span className="brand-icon" aria-hidden="true">H<span>·</span>S</span>Hold &amp; Sold</a>
        <nav aria-label="Flujos">
          <a href="/" aria-current={!viewingReceipt && !viewingOffer ? "page" : undefined}>Publicar</a>
          <a href="/reserva" aria-current={viewingReceipt ? "page" : undefined}>Verificar reserva</a>
        </nav>
        <div className="top-actions">
          <span className={simulated ? "network demo" : "network"}><i />{simulated ? "Simulación" : "Preprod"}</span>
          {!simulated && <button type="button" className="secondary wallet-button" disabled={Boolean(stage)} onClick={openWallet}>{wallet?.name ?? "Conectar wallet"}</button>}
        </div>
      </div>
    </header>

    <main className="shell">
      {simulated && <div className="demo-banner">Modo simulación. Las firmas del ejemplo y los hashes son de prueba. Los estados no provienen de Preprod.</div>}
      {walletMessage && <Alert danger>{walletMessage}</Alert>}
      {wallet && !wallet.api.cip142 && <label className="check">
        <input type="checkbox" checked={selectedPreprod} onChange={(event) => setSelectedPreprod(event.target.checked)} />
        Seleccioné Preprod en la extensión. Se comprobarán los UTxOs antes de firmar.
      </label>}
      {error && <Alert danger>{error}</Alert>}
      {stage && <Alert>{stage}</Alert>}

      {pending && <section className="panel pending" aria-label="Envío pendiente">
        <div>
          <span className="tag amber">{pending.submission === "sent" ? "Enviada sin confirmar" : "Envío ambiguo"}</span>
          <p>{progress || "Consultando la confirmación en cadena."}</p>
          <code>{pending.hash}</code>
          <small>Costo de red · {tada(BigInt(pending.fee))}</small>
        </div>
        <button className="secondary" type="button" onClick={() => void reconcile()} disabled={reconciling}>{reconciling ? "Consultando…" : "Actualizar confirmación"}</button>
      </section>}

      {viewingOffer ? <OfferView disabled={busy} reserve={(offer) => void prepare("reserve", { offer })} />
        : viewingReceipt ? <ReceiptView wallet={wallet} disabled={busy}
          close={(action, reservation) => void prepare(action, { reservation })} />
        : <Publish context={shared} />}

      {quote && <aside ref={quotePanel} tabIndex={-1} className="panel quote" role="region" aria-label="Revisar transacción" aria-live="polite">
        <div>
          <h2>Revisá la transacción</h2>
          <Facts>
            <Row label="Principal">{tada(quote.datum.principalLovelace)}</Row>
            <Row label={quote.action === "refund" ? "Comisión de plataforma" : "Comisión del vendedor"}>
              {tada(quote.action === "refund" ? 0n : quote.datum.feeLovelace)}
            </Row>
            <Row label="Costo de red" strong>{tada(quote.networkFeeLovelace)}</Row>
          </Facts>
        </div>
        <div className="buttons">
          <button type="button" className="secondary" disabled={Boolean(stage)} onClick={() => setQuote(undefined)}>Cancelar</button>
          <button type="button" disabled={Boolean(stage)} onClick={() => void send()}>{stage || ("Firmar para " + confirmLabels[quote.action].toLowerCase())}</button>
        </div>
      </aside>}

      {walletMenu && <WalletDialog actions={actions} wallet={wallet} close={() => setWalletMenu(false)}
        disconnect={() => { setWallet(undefined); setQuote(undefined); setSelectedPreprod(false); setWalletMenu(false); setWalletMessage("Wallet desconectada."); }}
        choose={async (name, extension) => {
          setWalletMessage("");
          try {
            const connected = await connect(extension);
            setWallet(connected);
            setQuote(undefined);
            setSelectedPreprod(false);
            setWalletMenu(false);
          } catch (failure) {
            walletError(failure);
            throw new Error(humanError(failure, "La extensión rechazó la conexión con " + name + "."));
          }
        }} />}
      <footer><span>Hold &amp; Sold</span><span>{simulated ? "Entorno de simulación" : "Cardano Preprod · tADA de prueba"}</span></footer>
    </main>
  </>;
}

function WalletDialog({ actions, wallet, choose, disconnect, close }: {
  actions: ReturnType<typeof extensions>;
  wallet?: ConnectedWallet;
  choose(name: string, extension: ReturnType<typeof extensions>[number][1]): Promise<void>;
  disconnect(): void;
  close(): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { dialog.current?.showModal(); }, []);
  return <dialog ref={dialog} aria-labelledby="wallet-dialog-title" onCancel={close}>
    <div className="heading-row"><h2 id="wallet-dialog-title">{wallet ? "Wallet" : "Conectá tu wallet"}</h2>
      <button type="button" className="quiet" onClick={close} aria-label="Cerrar">×</button></div>
    {wallet && <><p className="muted">{wallet.name}</p><code>{wallet.address}</code></>}
    {!actions.length && <p className="muted">Abrí Hold &amp; Sold en un navegador con una extensión CIP-30 habilitada y seleccioná Preprod en la extensión.</p>}
    {error && <Alert danger>{error}</Alert>}
    <div className="wallet-list">{actions.map(([key, extension]) =>
      <button key={key} type="button" className="secondary" disabled={busy} onClick={async () => {
        setBusy(true);
        setError("");
        try { await choose(extension.name, extension); }
        catch (failure) { setError((failure as Error).message); }
        finally { setBusy(false); }
      }}>{extension.name}</button>)}</div>
    {wallet && <button className="quiet" type="button" onClick={disconnect}>Desconectar</button>}
  </dialog>;
}
