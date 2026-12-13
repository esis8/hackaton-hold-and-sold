import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { RefreshCw, X } from "lucide-react";
import type { OfferImage, Receipt } from "hold-and-sold-off-chain";
import { findPublicListing, loadListingPhoto, prepareRelist, type RelistResult } from "./marketplaceClient";
import type { Market } from "./Marketplace";
import { rememberSellerLink, sellerLink } from "./listingPreview";
import { publicOfferPath, shareUrl } from "./links";
import { chain, checkWalletFunds } from "./preprod";
import { verifyOffer } from "./runtime";
import { humanError } from "./status";
import { Alert, Modal, Share, type WalletContext } from "./ui";
import { checkIdentity, type ConnectedWallet } from "./wallet";

export type RelistDraft = {
  result: RelistResult;
  photo?: OfferImage;
  signal: AbortSignal;
  recheck(): Promise<void>;
  remember(fragment: string): void;
};

const messages = {
  available: "Your listing is still available. Share the current link instead of creating another offer.",
  reserved: "This item has another reservation. Check Purchases & sales for updates.",
  sold: "This item has already sold. You can’t relist it from this receipt.",
  unknown: "We can’t confirm that the original offer has expired. Open its signed link with the seller wallet, then check again.",
};

async function currentReplacement(wallet: ConnectedWallet, id: string, signal: AbortSignal) {
  const fragment = sellerLink(wallet, "replacement/" + id);
  if (!fragment) return;
  const offer = await verifyOffer(fragment);
  if (offer.terms.sellerAddress !== wallet.address || offer.offerId === id) return;
  const status = await (await chain()).queryOfferStatus(offer, signal);
  if (status !== "expired") return { status, offer, fragment };
}

export function RelistItem({ context, market, wallet, receipt, offerId, disabled, children }: {
  context: WalletContext; market: Market; wallet: ConnectedWallet;
  receipt: Receipt; offerId: string; disabled: boolean;
  children(draft: RelistDraft): ReactNode;
}) {
  const [result, setResult] = useState<RelistResult>();
  const [draft, setDraft] = useState<RelistDraft>();
  const [error, setError] = useState("");
  const [open, setOpen] = useState(false);
  const [verified, setVerified] = useState<ConnectedWallet>();
  const request = useRef<AbortController | null>(null);
  const titleId = useId();

  const { selectedPreprod, walletError } = context;
  useEffect(() => {
    let current = true;
    const verify = wallet.api.cip142 ? checkIdentity(wallet) : checkWalletFunds(wallet, selectedPreprod);
    void verify.then(() => {
      if (current) setVerified(wallet);
    }).catch(failure => {
      if (current) walletError(failure);
    });
    return () => {
      current = false;
      request.current?.abort();
    };
  }, [wallet, selectedPreprod, walletError]);

  if (verified !== wallet) return null;
  function dismiss() {
    request.current?.abort();
    request.current = null;
    setDraft(undefined);
    setResult(undefined);
    setError("");
    setOpen(false);
  }

  async function start() {
    if (disabled || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    setOpen(true);
    setError("");
    setResult(undefined);

    async function check() {
      await checkIdentity(wallet);
      signal.throwIfAborted();
      const source = await prepareRelist(wallet, receipt, market.snapshot, signal, sellerLink(wallet, offerId));
      if (source.previousOfferId !== offerId || source.sellerAddress !== wallet.address) {
        throw new Error("The receipt no longer matches the connected seller.");
      }
      const replacement = source.status === "ready" && await currentReplacement(wallet, offerId, signal);
      await checkIdentity(wallet);
      signal.throwIfAborted();
      return replacement ? { ...source, ...replacement } : source;
    }

    try {
      if (!wallet.api.cip142) await checkWalletFunds(wallet, context.selectedPreprod);
      const source = await check();
      if (source.status === "ready") {
        const photo = source.offer && source.fragment
          ? await loadListingPhoto(source.fragment, AbortSignal.any([signal, AbortSignal.timeout(12_000)])).catch(() => undefined)
          : undefined;
        await checkIdentity(wallet);
        signal.throwIfAborted();
        setDraft({
          result: source, photo, signal,
          async recheck() {
            const latest = await check();
            if (latest.status !== "ready") {
              setDraft(undefined);
              setResult(latest);
              throw new Error(messages[latest.status]);
            }
          },
          remember(fragment) { rememberSellerLink(wallet, "replacement/" + offerId, fragment); },
        });
      }
      setResult(source);
    } catch (failure) {
      if (signal.aborted || context.walletError(failure)) return;
      setError(humanError(failure, messages.unknown));
    }
  }

  const available = result?.status === "available" && result.fragment;
  const currentLink = available && (result.offer && findPublicListing(market.snapshot, result.offer)
    ? location.origin + publicOfferPath(result.offer.offerId)
    : shareUrl(available, "/offer"));
  return <>
    <button className="relist-button" type="button" aria-haspopup="dialog" disabled={disabled}
      onClick={() => void start()}>Relist item</button>
    {open && <Modal titleId={titleId} dismiss={dismiss} className={"relist-dialog" + (draft ? " editing" : "")}>
      <div className="form">
        <div className="heading-row">
          <h2 id={titleId}>Relist item</h2>
          <button type="button" className="quiet" onClick={dismiss} aria-label="Close relisting"><X /></button>
        </div>
        {draft ? children(draft) : error || result ? <>
          <Alert danger={Boolean(error || result?.status === "unknown")}>
            {error || (result && result.status !== "ready" && messages[result.status])}
          </Alert>
          {currentLink && <>
            <Share id="current-offer" label="Current offer link" value={currentLink} />
            <a className="button" href={currentLink}>Open current offer</a>
          </>}
          {(error || result?.status === "unknown") && <button type="button" onClick={() => {
            request.current?.abort();
            request.current = null;
            void start();
          }}><RefreshCw />Check again</button>}
        </> : <p role="status">Checking the refund and current availability…</p>}
      </div>
    </Modal>}
  </>;
}
