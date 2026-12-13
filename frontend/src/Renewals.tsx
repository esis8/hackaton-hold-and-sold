import { useEffect, useId, useRef, useState } from "react";
import { CalendarClock, CheckCircle2, X } from "lucide-react";
import { offerPayloadHex, type SignedOffer } from "hold-and-sold-off-chain";
import {
  loadExpiredListings, prepareRenewal, renewListing,
  type ExpiredListing, type MarketListing, type PublicProfile, type RenewalDraft,
} from "./marketplaceClient";
import { publicDays } from "./ListingWindow";
import { dateTime, publicOfferPath, tada } from "./links";
import { imageSource } from "./photo";
import { checkWalletFunds } from "./preprod";
import { checkIdentity } from "./wallet";
import { Alert, Facts, Modal, Row, Share, type WalletContext } from "./ui";

type Task = "load" | "review" | "renew";
const activity = {
  load: "Checking your wallet and loading expired listings…",
  review: "Checking availability and the current seller fee…",
  renew: "Checking the listing and requesting your signatures…",
};

export function Renewals({ context, profile, items, disabled, refresh }: {
  context: WalletContext; profile: PublicProfile; items: MarketListing[]; disabled: boolean; refresh(): void;
}) {
  const { wallet, setPublishing, selectedPreprod } = context;
  const titleId = useId();
  const request = useRef<AbortController | null>(null);
  const [open, setOpen] = useState(location.hash === "#renewals");
  const [list, setList] = useState<ExpiredListing[]>();
  const [draft, setDraft] = useState<RenewalDraft>();
  const [published, setPublished] = useState<SignedOffer>();
  const [busy, setBusy] = useState<Task>();
  const [error, setError] = useState("");

  useEffect(() => () => {
    if (request.current) {
      request.current.abort();
      setPublishing(false);
    }
  }, [wallet, setPublishing]);

  if (!wallet || wallet.address !== profile.sellerAddress || context.restoring) return null;
  const confirmed = Boolean(wallet.api.cip142 || selectedPreprod);
  // If the response was lost, a verified catalog entry with the exact signed nonce and terms confirms publication.
  const renewed = published ?? (draft && error ? items.find(row =>
    row.profile.showListings && offerPayloadHex(row.offer.terms) === offerPayloadHex(draft.terms))?.offer : undefined);

  function dismiss() {
    request.current?.abort();
    setOpen(false);
    setList(undefined);
    setDraft(undefined);
    setPublished(undefined);
    setError("");
    if (location.hash === "#renewals") history.replaceState(null, "", location.pathname);
  }

  async function run(task: Task, listing?: ExpiredListing) {
    if (!wallet || disabled || request.current || !confirmed || !profile.showListings) return;
    const controller = new AbortController();
    const { signal } = controller;
    request.current = controller;
    setBusy(task);
    setPublishing(true);
    setError("");
    try {
      if (wallet.api.cip142) await checkIdentity(wallet);
      else await checkWalletFunds(wallet, selectedPreprod);
      signal.throwIfAborted();

      if (task === "load") {
        setList(undefined);
        setDraft(undefined);
        const rows = await loadExpiredListings(wallet, signal);
        signal.throwIfAborted();
        setList(rows.filter(row => row.status === "expired" && row.profile.showListings &&
          row.profile.sellerAddress === wallet.address && row.offer.terms.sellerAddress === wallet.address));
      } else if (task === "review" && listing && list?.includes(listing)) {
        const next = await prepareRenewal(wallet, listing, signal);
        signal.throwIfAborted();
        setDraft(next);
      } else if (task === "renew" && draft) {
        const { offer } = await renewListing(wallet, draft, signal);
        signal.throwIfAborted();
        setPublished(offer);
        setList(current => current?.filter(row => row.offer.offerId !== draft.listing.offer.offerId));
        setDraft(undefined);
        refresh();
      }
    } catch (failure) {
      if (signal.aborted || context.walletError(failure)) return;
      const message = failure instanceof Error && failure.message !== "Failed to fetch" ? failure.message :
        "Could not verify the result. Check your connection and refresh the listings.";
      setError(message);
      if (task === "renew") refresh();
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(undefined);
        setPublishing(false);
      }
    }
  }

  const title = renewed ? "Listing renewed" : draft ? "Review renewal" : "Expired listings";
  const link = renewed && location.origin + publicOfferPath(renewed.offerId);
  return <>
    <section className="panel renewal-entry" id="renewals">
      <CalendarClock aria-hidden="true" />
      <div><h2>Expired listings</h2>
        <p>Renew a public listing for {publicDays} days, even if nobody reserved it.</p></div>
      <button type="button" className="secondary" aria-haspopup="dialog" disabled={disabled || Boolean(busy)}
        onClick={() => setOpen(true)}>Manage expired listings</button>
    </section>
    {open && <Modal titleId={titleId} dismiss={dismiss} className="relist-dialog renew-dialog">
      <div className="form">
        <div className="heading-row">
          <h2 id={titleId}>{title}</h2>
          <button type="button" className="quiet" aria-label="Close" onClick={dismiss}><X /></button>
        </div>
        {!profile.showListings ? <Alert>Enable marketplace listings and sign your profile update before renewing.</Alert> :
          !confirmed ? <Alert>Confirm Preprod in your wallet and select “I selected Preprod” before continuing.</Alert> :
          renewed && link ? <>
            <div className="notice"><CheckCircle2 /><span><strong>{renewed.terms.title}</strong> is public until {dateTime(renewed.terms.expiresAtMs)}.</span></div>
            <Share label="New public offer link" value={link} />
            <a className="button" href={link}>Open renewed listing</a>
          </> : draft ? <>
            <div className="renew-item">
              <img src={imageSource(draft.listing.offer.image)} alt="" />
              <div><strong>{draft.terms.title}</strong><small>Public · @{profile.username}</small></div>
            </div>
            <Facts>
              <Row label="Price">{tada(draft.terms.principalLovelace)}</Row>
              <Row label="Current seller fee">{tada(draft.terms.feeLovelace)}</Row>
              <Row label="You receive" strong>{tada(draft.terms.principalLovelace - draft.terms.feeLovelace)}</Row>
              <Row label="Reservation period">{draft.terms.reserveDurationMs / 60_000} min</Row>
              <Row label="Offer validity">{publicDays} days</Row>
              <Row label="New expiry"><time dateTime={new Date(draft.terms.expiresAtMs).toISOString()}>{dateTime(draft.terms.expiresAtMs)}</time></Row>
            </Facts>
            <p>Sign the new offer, then approve publication with the same photo, your seller address and these terms. Your old link stays expired.</p>
            <Alert>Both signatures authorize data only. No funds move.</Alert>
            <button type="button" disabled={Boolean(busy)} onClick={() => void run("renew")}>Sign and renew listing</button>
            {!busy && <button type="button" className="secondary" onClick={() => { setDraft(undefined); setError(""); }}>Back to expired listings</button>}
          </> : <>
            {!list ? <p>Sign a read request to see your expired public listings. This won’t publish anything or move funds.</p> :
              list.length ? <>
                <p>Check the price, fee and new expiry before renewing.</p>
                <ul className="renew-list">{list.map(item =>
                  <li className="renew-item" key={item.offer.offerId}>
                    <img src={imageSource(item.offer.image)} alt="" />
                    <div><strong>{item.offer.terms.title}</strong> · {tada(item.offer.terms.principalLovelace)}
                      <small>Expired {dateTime(item.offer.terms.expiresAtMs)}</small></div>
                    <button type="button" disabled={Boolean(busy)} onClick={() => void run("review", item)}>Renew listing</button>
                  </li>)}</ul>
              </> : <Alert>No public listings are eligible for renewal. Sold, reserved and already renewed listings are excluded.</Alert>}
            <button type="button" disabled={Boolean(busy)} className={list ? "secondary" : undefined}
              onClick={() => void run("load")}>{list ? "Sign to refresh listings" : "Sign to load expired listings"}</button>
          </>}
        {busy && <p role="status" className="muted">{activity[busy]}</p>}
        {error && !renewed && <Alert danger>{error}</Alert>}
      </div>
    </Modal>}
  </>;
}
