import { useEffect, useId, useRef, useState } from "react";
import { X } from "lucide-react";
import type { OfferImage, Receipt, SignedOffer } from "hold-and-sold-off-chain";
import { loadListingPhoto, publishSold } from "./marketplaceClient";
import type { Market } from "./Marketplace";
import { sellerLink } from "./listingPreview";
import { maxLinkBytes, publicOfferPath, tada } from "./links";
import { Photo } from "./Photos";
import { checkWalletFunds } from "./preprod";
import { queryReceipt, verifyOffer } from "./runtime";
import { Alert, Modal, type WalletContext } from "./ui";
import { checkIdentity, ownsAddress, type ConnectedWallet } from "./wallet";

type Review = { offer: SignedOffer; fragment: string; photo: OfferImage };

export function ShowInSold({ context, market, wallet, receipt, offerId, disabled }: {
  context: WalletContext; market: Market; wallet: ConnectedWallet;
  receipt: Receipt; offerId: string; disabled: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [link, setLink] = useState("");
  const [review, setReview] = useState<Review>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [published, setPublished] = useState(false);
  const request = useRef<AbortController | null>(null);
  const titleId = useId();
  const profile = market.snapshot?.profiles.find(row => row.sellerAddress === wallet.address);
  const { setPublishing } = context;

  useEffect(() => () => {
    request.current?.abort();
    if (request.current) setPublishing(false);
    request.current = null;
  }, [wallet, setPublishing]);

  function dismiss() {
    request.current?.abort();
    request.current = null;
    setPublishing(false);
    setOpen(false);
    setBusy(false);
    setReview(undefined);
    setLink("");
    setError("");
  }

  async function check(offer: SignedOffer, signal: AbortSignal) {
    if (wallet.api.cip142) await checkIdentity(wallet);
    else await checkWalletFunds(wallet, context.selectedPreprod);
    signal.throwIfAborted();
    const { state, datum, closingTxHash } = await queryReceipt(receipt, offerId);
    const terms = offer.terms;
    if (state !== "released" || !closingTxHash || closingTxHash !== receipt.closingTxHash ||
        !datum || datum.offerId !== offerId || datum.seller !== wallet.address || ownsAddress(wallet, datum.buyer) ||
        datum.principalLovelace !== terms.principalLovelace || datum.feeLovelace !== terms.feeLovelace ||
        datum.platformKeyHash !== terms.platformKeyHash) {
      throw new Error("Could not verify the completed sale. Refresh the receipt and try again.");
    }
    await checkIdentity(wallet);
    signal.throwIfAborted();
  }

  async function proceed(value: string) {
    if (request.current || disabled || published || !profile?.showListings) return;
    const controller = new AbortController();
    const { signal } = controller;
    request.current = controller;
    setBusy(true);
    setError("");
    try {
      if (!review) {
        const fragment = new URL(value.trim(), location.origin).hash;
        const offer = fragment.startsWith("#hs1=") && await verifyOffer(fragment).catch(() => undefined);
        if (!offer || offer.offerId !== offerId || offer.terms.sellerAddress !== wallet.address) {
          throw new Error("Use the original signed offer link for this sale. Check that you copied the entire link.");
        }
        await check(offer, signal);
        const photo = await loadListingPhoto(fragment, AbortSignal.any([signal, AbortSignal.timeout(12_000)]));
        signal.throwIfAborted();
        setReview({ offer, fragment, photo: photo ?? offer.image });
        return;
      }

      setPublishing(true);
      await check(review.offer, signal);
      await publishSold(wallet, review.fragment, review.photo, signal);
      signal.throwIfAborted();
      setPublished(true);
      dismiss();
      market.retry();
      context.notify({
        title: "Marketplace", message: "Your completed sale is now public in Sold.",
        action: { label: "View listing", href: publicOfferPath(offerId) },
      });
    } catch (failure) {
      if (signal.aborted || context.walletError(failure)) return;
      setError(failure instanceof Error && failure.message !== "Failed to fetch" ? failure.message
        : "Could not confirm publication. Refresh the marketplace before trying again.");
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(false);
        if (review) setPublishing(false);
      }
    }
  }

  if (published) return null;
  return <>
    <button className="relist-button" type="button" aria-haspopup="dialog" disabled={disabled} onClick={() => {
      setOpen(true);
      const saved = sellerLink(wallet, offerId);
      if (saved) void proceed(saved);
    }}>Show in Sold</button>
    {open && <Modal titleId={titleId} dismiss={dismiss} className="relist-dialog sale-dialog">
      <div className="form">
        <div className="heading-row">
          <h2 id={titleId}>Show in Sold</h2>
          <button type="button" className="quiet" onClick={dismiss} aria-label="Close publication"><X /></button>
        </div>
        {!profile?.showListings ? <>
          <p>Enable marketplace listings on your public profile, then return to this receipt.</p>
          <a className="button" href="/profile">Open profile</a>
        </> : review ? <>
          <Photo image={review.photo} title={review.offer.terms.title} />
          <strong>{review.offer.terms.title} · {tada(review.offer.terms.principalLovelace)}</strong>
          {review.photo === review.offer.image && <small>Only the signed thumbnail is available for publication.</small>}
          <p>This publishes the photo and signed offer under @{profile.username}, including your seller address,
            price and terms. The buyer and receipt stay off the listing.</p>
          <Alert>Signing only publishes the sale. It won’t move funds or reopen the offer.</Alert>
          <button type="button" disabled={disabled || busy} onClick={() => void proceed("")}>
            {busy ? "Confirming publication…" : "Sign and show in Sold"}
          </button>
        </> : busy ? <p role="status">Checking the signed offer and payment…</p> : <>
          <p>Paste the original offer link you sent the buyer. We’ll match it to this payment before you sign.</p>
          <label>Signed offer link<input value={link} maxLength={maxLinkBytes} autoComplete="off" spellCheck={false}
            placeholder="https://…/offer#hs1=…" onChange={event => setLink(event.target.value)} /></label>
          <button type="button" disabled={disabled || !link.trim()} onClick={() => void proceed(link)}>Review sale</button>
        </>}
        {error && <Alert danger>{error}</Alert>}
      </div>
    </Modal>}
  </>;
}
