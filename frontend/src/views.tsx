import { Camera, CheckCircle2, LockKeyhole, CircleHelp, Timer, Link2, ListFilter, Share as ShareIcon } from "lucide-react";
import { OfferLoading, OfferPage } from "./OfferPage";
import type { Market } from "./Marketplace";
import { Photo } from "./Photos";
import { ListingWindow, periodLabel, publicDays, useListingWindow } from "./ListingWindow";
import { findPublicListing, listingExpiry, publishListing, saveUnlistedLink, saveUnlistedPhoto } from "./marketplaceClient";
import { Badge } from "./Icons";
import { useCallback, useEffect, useRef, useState } from "react";
import { FormNotice, requiredField, ValidatedForm, type Warn } from "./FormFeedback";
import {
  encodeOfferFragment, imageHash, offerPayloadHex, ProtocolError,
  type FeeTerms, type OfferStatus, type OfferImage, type OfferTerms, type Receipt, type ReservationQuery, type SignedOffer,
} from "hold-and-sold-off-chain";
import { ShowInSold } from "./ShowInSold";
import { RelistItem, type RelistDraft } from "./Relist";
import { keepUnlisted, rememberListing, rememberPublicItem, rememberSigningTime } from "./listingPreview";
import { listingsPath, OfferShare } from "./OfferShare";
import { readReservationLayout, useReservationLayout } from "./reservationLayout";
import { WalletReservations } from "./WalletReservations";
import { Alert, Facts, PaymentAddresses, Row, Share, Skeleton, Switch, SwitchHint, type WalletContext } from "./ui";
import { network, queryReceipt, simulated, verifyOffer } from "./runtime";
import { dateTime, publicOfferPath, readReceipt, receiptFragment, shareUrl, tada, toLovelace } from "./links";
import { chain, chainTime, checkWalletFunds, currentTerms, indexedFee, preprodPayer, walletReservations } from "./preprod";
import { fixture } from "./fixture";
import { preparePhoto, photoInfo, type PreparedPhoto } from "./photo";
import { humanError, statuses } from "./status";
import { canClose, checkIdentity, ownsAddress, signOffer, type ConnectedWallet } from "./wallet";

const errorLink = "Could not open the listing. Copy the entire link or ask the seller to share it again.";

function Heading({ title, subtitle }: { title: string; subtitle: string }) {
  return <div className="intro"><h1>{title}</h1><p>{subtitle}</p></div>;
}

function Terms({ principal, commission, duration }: { principal: bigint; commission: bigint; duration?: number }) {
  return <Facts>
    <Row label="Price">{tada(principal)}</Row>
    <Row label="Seller fee">{tada(commission)}</Row>
    <Row label="Seller receives" strong>{tada(principal - commission)}</Row>
    {duration !== undefined && <Row label="Reservation period">{duration ? duration / 60_000 + " min" : "Choose a period"}</Row>}
  </Facts>;
}

export function Publish({ context, market, relist, template }: {
  context: WalletContext; market: Market; relist?: RelistDraft; template?: SignedOffer;
}) {
  const source = relist?.result;
  const previous = source?.offer ?? template;
  const minutes = (previous?.terms.reserveDurationMs ?? 0) / 60_000;
  const { snapshot, error: catalogError, retry } = market;
  const checkingProfile = context.restoring || Boolean(context.wallet && !snapshot && !catalogError);
  const profile = snapshot?.profiles.find(p => p.sellerAddress === context.wallet?.address);
  const [consent, setConsent] = useState("");
  const [uploaded, setUploaded] = useState(false);
  const [presentation, setPresentation] = useState<PreparedPhoto>();
  const [uploading, setUploading] = useState<"publish" | "retry">();
  const reader = useRef<AbortController | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const upload = useRef<AbortController | null>(null);
  useEffect(() => () => reader.current?.abort(), []);
  const publicOffer = Boolean(profile?.showListings && consent === profile.sellerAddress);
  const [title, setTitle] = useState(previous?.terms.title ?? "");
  const originalPrice = source?.principalLovelace ?? template?.terms.principalLovelace;
  const [price, setPrice] = useState(originalPrice ? tada(originalPrice).split(" ")[0].replaceAll(",", "") : "");
  const [duration, setDuration] = useState(relist || template ? minutes : 15);
  const [photo, setPhoto] = useState<OfferImage | undefined>(previous?.image);
  const detail = presentation ?? relist?.photo ?? photo;
  const [reviewing, setReviewing] = useState(false);
  const [processing, setProcessing] = useState(false);
  const [working, setWorking] = useState("");
  const [link, setLink] = useState("");
  const [saveError, setSaveError] = useState("");
  const [sharing, setSharing] = useState<"ready" | "signed">();
  const showResult = Boolean(link) && uploading !== "publish";
  const windowLength = useListingWindow(publicOffer);
  const [signed, setSigned] = useState<SignedOffer>();
  const signedId = signed?.offerId;
  const publicLink = link && uploaded && publicOffer && signedId
    ? location.origin + publicOfferPath(signedId) : "";
  const [terms, setTerms] = useState<FeeTerms>();
  const [error, setError] = useState("");
  const [termsError, setTermsError] = useState("");
  const active = useRef(false);
  const estimatedPrice = (() => { try { return toLovelace(price); } catch { return 0n; } })();

  const refreshTerms = useCallback(async () => {
    if (simulated) return;
    try {
      setTermsError("");
      setTerms(await currentTerms());
    } catch (failure) {
      setTerms(undefined);
      setTermsError(humanError(failure, "Could not fetch the current fee."));
    }
  }, []);
  useEffect(() => { void refreshTerms(); }, [refreshTerms]);
  useEffect(() => {
    setLink("");
    setSaveError("");
    setSharing(undefined);
    setConsent("");
    setUploaded(false);
    return () => {
      upload.current?.abort();
      if (active.current || upload.current) context.setPublishing(false);
    };
  }, [context.wallet, context.setPublishing]);

  function editDraft() {
    setSaveError("");
    setReviewing(false);
    setSharing(undefined);
    if (link) setConsent("");
    setLink("");
    setUploaded(false);
    setError("");
  }

  async function saveLink(wallet: ConnectedWallet, fragment: string, offer: SignedOffer, signedAtMs?: number) {
    if (upload.current || relist?.signal.aborted) return;
    const request = new AbortController();
    upload.current = request;
    const signal = relist ? AbortSignal.any([request.signal, relist.signal]) : request.signal;
    const local = keepUnlisted(wallet, offer, fragment, signedAtMs);
    setSaveError("");
    setUploading("publish");
    setWorking("Sign again to save this Unlisted link for your other devices.");
    context.setPublishing(true);
    try {
      if (!active.current && !wallet.api.cip142) await checkWalletFunds(wallet, context.selectedPreprod);
      await saveUnlistedLink(wallet, fragment, signal);
      signal.throwIfAborted();
      keepUnlisted(wallet, offer, fragment, signedAtMs, true);
    } catch (failure) {
      if (relist?.signal.aborted || context.walletError(failure)) return;
      setSaveError("Saving across devices wasn’t confirmed. " +
        (local ? "The link is saved in this browser." : "Copy the link before leaving this page."));
    } finally {
      upload.current = null;
      if (!relist?.signal.aborted) context.setPublishing(false);
      setUploading(undefined);
      setWorking("");
    }
    setSharing("ready");
  }

  async function sendPhoto(wallet: ConnectedWallet, fragment: string, offer: SignedOffer) {
    if (!detail || upload.current || uploaded || relist?.signal.aborted) return;
    const request = new AbortController();
    upload.current = request;
    setError("");
    setUploading(active.current ? "publish" : "retry");
    context.setPublishing(true);
    setWorking(publicOffer ? "Sign once more to publish the offer and photo." : "Sign to upload the optimized photo for this link.");
    try {
      if (!wallet.api.cip142 && !active.current) await checkWalletFunds(wallet, context.selectedPreprod);
      request.signal.throwIfAborted();
      const save = publicOffer ? publishListing : saveUnlistedPhoto;
      await save(wallet, fragment, detail, request.signal, source?.previousOfferId, source?.fragment);
      request.signal.throwIfAborted();
      if (publicOffer) rememberPublicItem(wallet, offer.offerId);
      setUploaded(true);
      setSharing("ready");
    } catch (failure) {
      if (relist?.signal.aborted || context.walletError(failure)) return;
      const status = publicOffer ? "Public listing not confirmed." : "Photo upload not confirmed.";
      const explanation = request.signal.aborted ? "Upload canceled." :
        failure instanceof Error ? failure.message : "Check the request in your wallet.";
      context.notify({
        title: publicOffer ? "Marketplace" : "Unlisted offer", danger: true,
        message: status + " " + explanation + " Check the result before retrying. Your signed link still works with its thumbnail.",
      });
    } finally {
      upload.current = null;
      if (!relist?.signal.aborted) context.setPublishing(false);
      setUploading(undefined);
      setWorking("");
    }
  }

  async function publish(warn: Warn) {
    if (active.current || processing || link || context.restoring) return;
    if (!context.wallet) { context.openWallet(); return; }
    if (!terms || !windowLength.valid) return;
    const headline = title.trim().normalize("NFC");
    if (new TextEncoder().encode(headline).length > 120) return warn("#title", "Shorten the title to 120 bytes or less.");
    let principalLovelace: bigint;
    try {
      principalLovelace = toLovelace(price);
    } catch (failure) {
      return warn("#price", humanError(failure, "Enter a valid price in tADA."));
    }
    if (principalLovelace <= terms.feeLovelace) return warn("#price", "Enter a price above the seller fee of " + tada(terms.feeLovelace) + ".");
    if (!photo) return warn(".choose-image", "Choose a photo for your listing.");
    const wallet = context.wallet;
    active.current = true;
    context.setPublishing(true);
    setError("");
    setLink("");
    setWorking("Checking Preprod terms…");
    try {
      if (relist && !reviewing) {
        setReviewing(true);
        return;
      }
      await preprodPayer(wallet, context.selectedPreprod);
      const effectiveTerms = await currentTerms();
      setTerms(effectiveTerms);
      if (effectiveTerms.feeLovelace !== terms.feeLovelace || effectiveTerms.platformKeyHash !== terms.platformKeyHash) {
        setReviewing(false);
        throw new ProtocolError("terms_changed", "The fee or its recipient changed. Review the updated terms before signing.");
      }
      if (effectiveTerms.feeLovelace >= principalLovelace) {
        throw new ProtocolError("invalid_offer", "The price must exceed the fee of " + tada(effectiveTerms.feeLovelace) + ".");
      }
      const nonce = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");
      const createdAt = await chainTime();
      const payload: OfferTerms = {
        ...effectiveTerms, network, title: headline, nonce, sellerAddress: wallet.address, principalLovelace,
        expiresAtMs: listingExpiry(createdAt, publicOffer, windowLength.minutes),
        reserveDurationMs: duration * 60_000,
        settingsPolicyId: __PREPROD_SETTINGS__.policyId, imageSha256: imageHash(photo),
      };
      if (template && (template.terms.sellerAddress !== wallet.address ||
        await (await chain()).queryOfferStatus(template) !== "expired")) {
        throw new Error("Check the original listing. Only the seller can replace an expired offer.");
      }
      await relist?.recheck();
      relist?.signal.throwIfAborted();
      setWorking("Signature requested. Review the terms in your wallet.");
      const bytes = offerPayloadHex(payload);
      const signature = await signOffer(wallet, bytes, relist?.signal);
      const fragment = encodeOfferFragment(signature, photo);
      const signed = await verifyOffer(fragment);
      if (offerPayloadHex(signed.terms) !== bytes) {
        throw new ProtocolError("invalid_signature", "The wallet signed different terms from those shown.");
      }
      relist?.signal.throwIfAborted();
      if (signed.offerId === source?.previousOfferId) {
        throw new ProtocolError("invalid_offer", "The new offer must have a different ID.");
      }
      setSigned(signed);
      setLink(shareUrl(fragment, "/offer"));
      relist?.remember(fragment);
      rememberListing(signed, wallet, fragment);
      rememberSigningTime(wallet, signed.offerId, createdAt);
      if (publicOffer) await sendPhoto(wallet, fragment, signed);
      else await saveLink(wallet, fragment, signed, createdAt);
    } catch (failure) {
      if (relist?.signal.aborted || context.walletError(failure)) return;
      setError(humanError(failure, "Could not publish the listing. Check the photo, wallet and provider, then try again."));
    } finally {
      active.current = false;
      if (!relist?.signal.aborted) context.setPublishing(false);
      setWorking("");
    }
  }

  if (simulated) return <>
    <Heading title="Try Hold & Sold" subtitle="Open a signed sample offer or verify a simulated transaction receipt." />
    <div className="demo-grid">{fixture.reservations.map((item, index) =>
      <section className="panel" key={item.offerId}>
        <h2>{index === 0 ? "In-person sale" : "Refund after expiry"}</h2>
        <p className="muted">Listing price · {tada(BigInt(item.principalLovelace))}</p>
        <div className="demo-links">
          <a className="button" href={shareUrl(item.fragment, "/offer")}>Open sample offer</a>
          <a className="text-link" href={shareUrl(receiptFragment(item.receipt), "/reservation")}>Open final receipt</a>
        </div>
      </section>)}</div>
  </>;

  return <>
    {relist ? <p className="muted">{previous
      ? "Review the signed item details and current fee. Your previous receipt stays unchanged."
      : "We recovered the price from the refund. Add a title and photo, then choose a new reservation period."}</p>
      : <div className="sell-intro">
        <Heading title="List an item" subtitle="Create a signed link for a buyer, or publish the offer on your public profile." />
        <a className="button secondary" href={listingsPath}><ListFilter />My listings</a>
      </div>}
    <div className="columns">
      <ValidatedForm className="panel form" submit={publish}>
        <h2>{showResult && relist ? "New offer signed" : reviewing ? "Review new offer" : "Listing details"}</h2>
        <fieldset disabled={Boolean(working || (relist && (link || reviewing)))}>
          <div><label htmlFor="title">Title</label>
          <input id="title" {...requiredField("Enter an item title.")} value={title} maxLength={120} onChange={(event) => { setTitle(event.target.value); editDraft(); }} placeholder="e.g. Film camera" /></div>
          <div className="two-fields">
            <div><label htmlFor="price">Price in tADA</label>
              <input id="price" inputMode="decimal" {...requiredField("Enter a price.")} value={price} onChange={(event) => { setPrice(event.target.value); editDraft(); }} placeholder="30" /></div>
            <div><label htmlFor="duration">Reservation period</label>
              <select id="duration" {...requiredField("Choose a reservation period.")} value={duration || ""} onChange={(event) => { setDuration(Number(event.target.value)); editDraft(); }}>
                {!minutes && relist && <option value="" disabled>Choose a period</option>}
                {minutes > 0 && minutes !== 5 && minutes !== 15 && <option value={minutes}>{minutes} minutes</option>}
                <option value={15}>15 minutes</option><option value={5}>5 minutes</option>
              </select></div>
          </div>
          <div><label htmlFor="photo">Item photo</label>
          <input ref={picker} hidden id="photo" type="file" accept="image/jpeg,image/webp,image/png" onChange={async (event) => {
            const file = event.target.files?.[0];
            if (!file) return;
            event.target.value = "";
            reader.current?.abort();
            const request = new AbortController();
            reader.current = request;
            setProcessing(true);
            setError("");
            try {
              const result = await preparePhoto(file, "product", request.signal);
              if (request.signal.aborted) return;
              editDraft();
              setPhoto(result.thumbnail);
              setPresentation(result.photo);
            } catch (failure) {
              if (!request.signal.aborted) setError(failure instanceof Error ? failure.message : "Choose another photo.");
            } finally {
              if (reader.current === request) setProcessing(false);
            }
          }} />
          <button type="button" className="secondary choose-image" disabled={processing} onClick={()=>picker.current?.click()}>
            <Camera />{photo ? "Change item photo" : "Choose a photo"}
          </button>
          {processing ? <small>Optimizing on your device… <button type="button" className="text-link" onClick={()=>reader.current?.abort()}>Cancel</button></small>
            : <small>{presentation ? photoInfo(presentation) + (uploaded ? " · Uploaded" : " · Local preview") :
              photo ? (relist?.photo ? "Using the previous listing photo." : "Using the signed thumbnail. Choose a new photo for more detail.") :
              "JPEG, PNG or WebP up to 15 MB. We resize the photo on this device and strip camera metadata."}</small>}
          </div>
        </fieldset>
        {!showResult && <>
          <div className="visibility" aria-busy={checkingProfile}>
            {checkingProfile ? <div className="toggle">
              <span className="sr" role="status">Checking your public profile…</span>
              <span><Skeleton width="75%" height="1.45em" /><small><Skeleton width="48%" height="1.45em" /></small></span>
              <Skeleton width="44px" height="26px" />
            </div> : profile?.showListings ?
              <Switch checked={publicOffer} disabled={Boolean(working || reviewing)}
                onChange={checked => setConsent(checked ? profile.sellerAddress : "")}>
                Publish on Marketplace
                <small title={"@" + profile.username}>{publicOffer ? "Public" : "Unlisted"} · @{profile.username}</small>
              </Switch> :
              <div className="notice"><Link2/><span>Unlisted · {!context.wallet ? "Connect to check your public profile." : catalogError ?
                <>Marketplace unavailable. <button type="button" className="text-link" onClick={retry}>Retry</button></> :
                <a href="/profile">{profile ? "Manage your listing visibility" : "Create a public profile"}</a>}</span></div>}
          </div>
          <SwitchHint checked={publicOffer}
            on={"Public for " + publicDays + " days. Sign again to publish your photo, title, seller address, price and terms. Renew expired listings from your profile."}
            off="Anyone can forward this link. Sign twice to create it and save it privately across devices. Uploading a larger photo is optional." />
        </>}
        <ListingWindow value={windowLength} disabled={Boolean(working || reviewing || link)}
          signedExpiry={showResult ? signed?.terms.expiresAtMs : undefined} />
        <div className="address payout" aria-busy={context.restoring}><span>Payment address</span>
          <code>{context.restoring ? <><Skeleton /><Skeleton width="60%" /></> :
            context.wallet?.address ?? "Connect a wallet to see your payment address."}</code>
        </div>
        {working ? <FormNotice message={working} pending>
          {uploading && <button type="button" className="text-link" onClick={() => upload.current?.abort()}>
            {uploading === "publish" && !publicOffer ? "Cancel save" : "Cancel upload"}
          </button>}
        </FormNotice> : error ? <FormNotice message={error} dismiss={() => setError("")} /> :
          termsError && <FormNotice message={termsError}>
            <button type="button" className="text-link" onClick={() => void refreshTerms()}>Check fee</button>
          </FormNotice>}
        {!terms && !termsError && estimatedPrice > 0n && <div className="mobile-terms" aria-busy="true">
          <Skeleton width="65%" height="1.45em" /><Skeleton width="46%" height="1.45em" />
        </div>}
        {terms && estimatedPrice > terms.feeLovelace && <div className="mobile-terms">
          Seller fee on sale · {tada(terms.feeLovelace)}<strong>You receive {tada(estimatedPrice - terms.feeLovelace)}</strong>
        </div>}
        {relist && reviewing && !showResult && <>
          <p className="notice">{publicOffer ? "Public · Publish on Marketplace after a second signature." :
            "Unlisted · This item won’t appear in Marketplace or Sold. Anyone with the link can view and forward it."} The new offer stays open for {periodLabel(windowLength.minutes)}.</p>
          <button type="button" className="secondary" disabled={Boolean(working)} onClick={() => setReviewing(false)}>Edit details</button>
        </>}
        {!showResult && <button type="submit" disabled={Boolean(context.restoring || working || processing || (context.wallet && (!terms || !windowLength.valid)))}>
          {relist && !reviewing ? "Review new offer" : context.wallet ? (publicOffer ? "Sign and publish listing" : "Sign and create link") : "Connect wallet to list"}
        </button>}
        {showResult && <>
          {saveError && signed && !publicOffer && <div className="photo-action">
            <p>{saveError}</p>
            <button className="secondary" type="button" disabled={!!working} onClick={() => {
              if (context.wallet) void saveLink(context.wallet, new URL(link).hash, signed);
            }}>Retry saving link</button>
          </div>}
          {!uploaded && (presentation || relist?.photo || publicOffer) && <div className="photo-action">
            <p>{publicOffer ? "Check your storefront before retrying publication." : "The link already works with its thumbnail. Add the optimized photo without listing it in search."}</p>
            <button className="secondary" type="button" disabled={processing || Boolean(working)} onClick={()=>{
              if (context.wallet && signed) void sendPhoto(context.wallet, new URL(link).hash, signed);
            }}>{publicOffer ? "Sign and retry publication" : "Sign and upload photo"}</button>
          </div>}
          {publicLink ? <>
            <Share id="public-offer" label="Public offer link" value={publicLink} />
            <small>Share this short link for a preview. It works while your listing is public.</small>
            <details><summary>Portable signed link</summary>
              <Share id="portable-offer" label="Signed offer link" value={link} />
            </details>
          </> : <Share id={relist ? "new-offer" : undefined} label="Signed offer link" value={link} />}
          <div className="buttons">
            <button type="button" className="secondary" disabled={Boolean(working)} onClick={() => setSharing("signed")}>
              <ShareIcon />Share link
            </button>
            <a className="text-link" href={publicLink || link}>Open listing</a>
          </div>
        </>}
      </ValidatedForm>
      <aside className="panel summary">
        <Photo image={detail} title={title || "Listing preview"} />
        <div className="panel-body">
          <h2>{title.trim() || "Preview"}</h2>
          {terms && estimatedPrice > terms.feeLovelace
            ? <Terms principal={estimatedPrice} commission={terms.feeLovelace} duration={duration * 60_000} />
            : <Facts><Row label="Seller fee">{terms ? tada(terms.feeLovelace) : termsError ? "Not yet available" : <Skeleton width="5em" />}</Row></Facts>}
          <p className="muted">{windowLength.valid && <>{publicOffer ? "Public" : "Unlisted"} · {periodLabel(windowLength.minutes)} to reserve. </>}
            The reservation period starts when the transaction is built. Offer expiry won’t shorten it.</p>
        </div>
      </aside>
    </div>
    {sharing && showResult && signed && signed.terms.sellerAddress === context.wallet?.address &&
      <OfferShare dismiss={() => setSharing(undefined)} fresh={sharing === "ready"} saveError={saveError} item={{
        offer: signed, fragment: new URL(link).hash, storefront: publicLink ? profile?.username : undefined,
        status: sharing === "ready" ? "available" : "unknown",
      }} />}
  </>;
}

const availability: Record<OfferStatus, string> = {
  available: "Available", reserved: "Reserved", sold: "Sold", expired: "Offer expired", unknown: "Availability unknown",
};

export function OfferView({ reserve, disabled, wallet, openWallet, market, walletError, fragment }: {
  fragment: string;
  walletError: WalletContext["walletError"];
  market: Market;
  openWallet(): void;
  reserve(offer: SignedOffer): void; disabled: boolean; wallet?: ConnectedWallet;
}) {
  const [offer, setOffer] = useState<SignedOffer>();
  const [status, setStatus] = useState<OfferStatus>();
  const [checking, setChecking] = useState(false);
  const [checkedAt, setCheckedAt] = useState(0);
  const [reviewer, setReviewer] = useState<ConnectedWallet>();
  const [participant, setParticipant] = useState<{
    wallet: ConnectedWallet; offer: SignedOffer; role: "buyer" | "seller";
  }>();
  const review = Boolean(wallet && wallet === reviewer);
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);
  useEffect(() => {
    const request = new AbortController();
    const { signal } = request;
    setChecking(true);
    setError("");
    void verifyOffer(fragment).then(async (value) => {
      if (signal.aborted) return;
      setOffer(value);
      try {
        const next = simulated ? "available" : await (await chain()).queryOfferStatus(value, signal);
        if (signal.aborted) return;
        setCheckedAt(Date.now());
        setStatus(next);
        if (next !== "available") setReviewer(undefined);
      } catch {
        if (!signal.aborted) {
          setStatus("unknown");
          setReviewer(undefined);
        }
      }
    }).catch((failure: unknown) => {
      if (!signal.aborted) setError(humanError(failure, errorLink, true));
    }).finally(() => {
      if (!signal.aborted) setChecking(false);
    });
    return () => request.abort();
  }, [attempt, fragment]);

  useEffect(() => {
    if (!wallet || !offer || !status || simulated || checking) return;
    const seller = ownsAddress(wallet, offer.terms.sellerAddress);
    if (status !== "reserved" && status !== "sold") {
      if (seller || (status === "available" && review)) rememberListing(offer, wallet, fragment);
      if (seller && location.hash === fragment && !findPublicListing(market.snapshot, offer)) {
        keepUnlisted(wallet, offer, fragment);
      }
      return;
    }
    const request = new AbortController();
    const { signal } = request;
    async function verifyParticipant(account: ConnectedWallet, item: SignedOffer) {
      if (seller) await checkIdentity(account);
      else {
        const rows = await walletReservations(account, signal);
        const { terms } = item;
        const current = rows.some(({ datum, state, role, closingTxHash }) =>
          role !== "seller" && datum.offerId === item.offerId && datum.seller === terms.sellerAddress &&
          datum.principalLovelace === terms.principalLovelace && datum.feeLovelace === terms.feeLovelace &&
          datum.platformKeyHash === terms.platformKeyHash &&
          (status === "sold" ? state === "released" && closingTxHash : state === "reserved" || state === "refundable"));
        if (!current) return;
      }
      if (signal.aborted) return;
      setParticipant({ wallet: account, offer: item, role: seller ? "seller" : "buyer" });
      rememberListing(item, account, fragment);
      if (seller && location.hash === fragment && !findPublicListing(market.snapshot, item)) {
        keepUnlisted(account, item, fragment);
      }
    }
    void verifyParticipant(wallet, offer).catch(failure => {
      if (!signal.aborted) walletError(failure);
    });
    return () => request.abort();
  }, [offer, wallet, status, review, checking, walletError, fragment]);

  if (error) return <div className="intro"><h1>Shared offer</h1><Alert danger>{error}</Alert></div>;
  if (!offer || !status) return <OfferLoading />;
  const refreshStatus = () => {
    setParticipant(undefined);
    market.refreshOffer();
    retry(n => n + 1);
  };
  const refresh = <button type="button" className="secondary" disabled={disabled || checking}
    onClick={refreshStatus}>{checking ? "Checking availability…" : "Refresh availability"}</button>;
  const seller = wallet && ownsAddress(wallet, offer.terms.sellerAddress);
  if (status === "reserved" || status === "sold") {
    const role = !checking && participant?.offer === offer && participant.wallet === wallet ? participant.role : undefined;
    return <OfferPage key={wallet?.address} fragment={fragment} market={market} offer={offer} outcome={status} role={role}
      checkedAt={checkedAt} checking={checking} connected={Boolean(wallet)} disabled={disabled}
      refresh={refreshStatus} review={openWallet} />;
  }
  if (!simulated && !seller && status !== "available") return <section className="panel form public-state">
    <div className={"state-symbol " + status}>{status === "expired" ? <Timer/> : <CircleHelp/>}</div>
    <h1>{availability[status]}</h1>
    {status === "expired" && <p className="muted">This link expired on {dateTime(offer.terms.expiresAtMs)}. Ask the seller for a new link.</p>}
    {status === "unknown" && <Alert danger>Offer signature verified. Availability could not be confirmed. Try again before reserving.</Alert>}
    {refresh}
  </section>;
  const { terms } = offer;
  const signature = <>
    <span className="tag green">Offer signature verified</span>
    <div className="address"><span>Signed payment address</span><code>{terms.sellerAddress}</code></div>
  </>;
  const details = <section className="panel form">
    <div className="heading-row"><h2>Reservation terms</h2>
      <Badge status={status}/>
    </div>
    {!simulated && status === "available" && signature}
    <Terms principal={terms.principalLovelace} commission={terms.feeLovelace} duration={terms.reserveDurationMs} />
    <Facts>
      <Row label="Offer expires">{dateTime(terms.expiresAtMs)}</Row>
      <Row label="Network fee">Calculated before signing</Row>
    </Facts>
    {status === "expired" ? <p className="muted">This signed link has expired.
      {seller && findPublicListing(market.snapshot, offer) && <> <a className="text-link" href="/profile#renewals">Manage expired listings</a></>}</p> :
      <p className="muted">The reservation period starts when the transaction is built. A later offer expiry won’t change the reservation deadline.</p>}
    <div className="buttons">
      {status === "available" && <button type="button" disabled={disabled || checking} onClick={() => reserve(offer)}>Prepare reservation</button>}
      {!simulated && refresh}
    </div>
  </section>;
  if (!simulated && status === "available") return <OfferPage key={wallet?.address} fragment={fragment} market={market} offer={offer} checkedAt={checkedAt}
    connected={Boolean(wallet)} checking={checking} disabled={disabled} refresh={refreshStatus}
    review={() => wallet ? setReviewer(wallet) : openWallet()}>
    {(review || seller) && details}
  </OfferPage>;
  return <>
    <Heading title={terms.title} subtitle="Check the price and payment address before preparing the reservation." />
    <div className="columns detail">
      <section className="panel summary">
        <Photo image={offer.image} fragment={simulated ? undefined : fragment} title={"Photo of " + terms.title} />
        <div className="panel-body">{signature}</div>
      </section>
      {details}
    </div>
  </>;
}

function ReceiptLookup({ initial, onSubmit }: { initial: string; onSubmit: (input: string) => void }) {
  const [value, setValue] = useState(initial);
  return <ValidatedForm className="panel lookup" submit={() => onSubmit(value)}>
    <label htmlFor="receipt">Reservation link or reference</label>
    <div className="inline-control">
      <input id="receipt" value={value} onChange={(event) => setValue(event.target.value)} {...requiredField("Paste a reservation link or reference.")} placeholder="txHash#index" />
      <button type="submit">Verify</button>
    </div>
  </ValidatedForm>;
}

function ReceiptLoading() {
  const [status, receipt] = readReservationLayout("receipt");
  const fields = receipt?.slice(0, -1) ?? [undefined, undefined, undefined];
  return <div className="receipt-layout waiting-receipt" aria-busy="true" aria-hidden="true">
    <section className="panel form">
      <h2>Transaction status</h2>
      <div className="waiting-description" style={{ height: status?.[0] }}>
        <Skeleton width="9em" height="24px" /><Skeleton width="88%" />
        {(status?.[0] ?? 76) > 60 && <Skeleton width="52%" />}
      </div>
      <div className="facts" style={{ height: status?.[1] }}>
        {[52, 38, 45, 36, 43].map(width => <div key={width}>
          <Skeleton width={width + "%"} /><Skeleton width="22%" />
        </div>)}
      </div>
      <div className="buttons" style={{ height: status?.[2] }}><Skeleton width="9em" height="44px" /></div>
      {status?.[3] && <Skeleton width="80%" height={status[3] + "px"} />}
    </section>
    <section className="panel form">
      <h2>Receipt</h2>
      {fields.map((height, index) => <div key={index} className="waiting-field" style={{ height }}>
        <Skeleton width="42%" /><Skeleton height="100%" />
      </div>)}
      <div className="waiting-field" style={{ height: receipt?.at(-1) }}>
        <Skeleton width="35%" />
        <div className="inline-control"><Skeleton height="100%" /><Skeleton width="7em" height="100%" /></div>
      </div>
    </section>
  </div>;
}

export function ReceiptView({ context, market, disabled, close, restoring }: {
  restoring: boolean;
  context: WalletContext; market: Market; disabled: boolean;
  close(action: "release" | "refund", reservation: ReservationQuery): void;
}) {
  const { wallet, walletError } = context;
  const [initial] = useState(() => {
    if (!location.hash) return {};
    try { return { receipt: readReceipt(location.hash, network) }; }
    catch (failure) { return { error: humanError(failure, "Paste a valid receipt.") }; }
  });
  const [receipt, setReceipt] = useState<Receipt | undefined>(initial.receipt);
  const [res, setRes] = useState<ReservationQuery>();
  const [fee, setFee] = useState<bigint>();
  const [error, setError] = useState(initial.error ?? "");
  const [loading, setLoading] = useState(Boolean(initial.receipt));
  const request = useRef(0);

  const refresh = useCallback(async (target: Receipt) => {
    const version = ++request.current;
    setError("");
    setLoading(true);
    setFee(undefined);
    try {
      const result = await queryReceipt(target);
      if (request.current !== version) return;
      setRes(result);
      if (result.datum && !simulated) {
        const txFee = await indexedFee(result.closingTxHash ?? target.ref.split("#")[0]);
        if (request.current === version) setFee(txFee);
      }
    } catch (failure) {
      if (request.current !== version) return;
      setRes(undefined);
      setError(humanError(failure, "The provider did not respond. Try again when it is available."));
    } finally {
      if (request.current === version) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (initial.receipt) void refresh(initial.receipt);
  }, [initial, refresh]);

  function lookup(input: string) {
    try {
      const target = readReceipt(input, network);
      history.replaceState(null, "", shareUrl(receiptFragment(target), "/reservation"));
      setReceipt(target);
      setRes(undefined);
      void refresh(target);
    } catch (failure) {
      request.current += 1;
      setLoading(false);
      setReceipt(undefined);
      setRes(undefined);
      setError(humanError(failure, "Paste a valid receipt."));
    }
  }

  const participant = simulated || Boolean(wallet && res?.datum &&
    (ownsAddress(wallet, res.datum.buyer) || ownsAddress(wallet, res.datum.seller)));
  const status = res ? statuses[res.state] : undefined;
  const live = res?.state === "reserved" || res?.state === "refundable";
  const allowed = Boolean(live && res?.datum && (simulated || canClose(wallet, res.datum)));
  const closed = res?.state === "refunded" || res?.state === "released";
  const refund = res?.state === "refundable" || res?.state === "refunded";

  const showHistory = !simulated && (wallet || restoring) && !receipt;
  const waiting = receipt && !error && (restoring || (loading && !res));
  const panel = useReservationLayout<HTMLDivElement>("receipt", Boolean(wallet && participant && res && !loading));
  return <>
    <Heading title={showHistory ? "Purchases & sales" : "Verify a reservation"} subtitle={wallet || restoring ? "Review your activity on Preprod or verify a shared receipt." : "Check a shared receipt or connect your wallet to see your purchases and sales."} />
    {showHistory && <WalletReservations key={wallet?.addressHex} wallet={wallet}
      walletError={walletError} disabled={disabled || loading} open={lookup} />}
    {!simulated && (wallet || restoring) && receipt && <p className="receipt-back"><a className="text-link" href="/reservation">All purchases and sales</a></p>}
    <ReceiptLookup key={receipt?.ref ?? "manual"} initial="" onSubmit={lookup} />
    {error && <Alert danger>{error}</Alert>}
    {(loading || waiting) && <span role="status" className="sr">Checking reservation…</span>}
    {waiting && (wallet || restoring || simulated) && <ReceiptLoading />}
    {waiting && !wallet && !restoring && !simulated && <section className="panel form public-state" aria-busy="true">
      <div className="state-symbol"><Skeleton height="100%" /></div>
      <Skeleton width="60%" height="1.7em" /><Skeleton /><Skeleton height="44px" />
    </section>}
    {receipt && res && !waiting && !participant && <section className="panel form public-state">
      <div className="state-symbol">{live ? <LockKeyhole/> : closed ? <CheckCircle2/> : <CircleHelp/>}</div>
      <h2>{live ? "Reserved" : res.state === "released" ? "Sold" :
        res.state === "refunded" ? "Reservation closed without a sale" : "Status unknown"}</h2>
      <p className="muted">Only the buyer and seller can view receipt details here.</p>
      <button type="button" className="secondary" disabled={loading} onClick={() => void refresh(receipt)}>Refresh status</button>
    </section>}
    {receipt && error && !participant && <button type="button" className="secondary" disabled={loading}
      onClick={() => void refresh(receipt)}>Refresh status</button>}
    {receipt && participant && !waiting && <div ref={panel} className="receipt-layout">
      <section className="panel form">
        <h2>Transaction status</h2>
        {status && <div><span className={"tag " + status.tone}>{status.label}</span><p>{status.description}</p></div>}
        {res?.datum && <Facts>
          <Row label="Reserved amount">{tada(res.datum.principalLovelace)}</Row>
          {refund ? <>
            <Row label="Platform fee">{tada(0n)}</Row>
            <Row label={closed ? "Amount refunded" : "Refund available"} strong>{tada(res.datum.principalLovelace)}</Row>
          </> : <>
            <Row label="Seller fee on sale">{tada(res.datum.feeLovelace)}</Row>
            <Row label={res.state === "released" ? "Seller received" : "Seller receives on sale"}>
              {tada(res.datum.principalLovelace - res.datum.feeLovelace)}
            </Row>
          </>}
          <Row label={refund ? "Expired" : "Reservation deadline"}>{dateTime(res.datum.deadlineMs)}</Row>
          <Row label={closed ? "Closing network fee" : "Reservation network fee"}>
            {simulated ? tada(240000n) : fee !== undefined ? tada(fee) : loading ? <Skeleton width="6em" /> : "Not yet available"}
          </Row>
        </Facts>}
        <div className="buttons">
          <button type="button" className="secondary" disabled={loading} onClick={() => void refresh(receipt)}>Refresh status</button>
          {!simulated && wallet && !context.restoring && res?.state === "refunded" && res.closingTxHash &&
            res.datum?.seller === wallet.address && !ownsAddress(wallet, res.datum.buyer) &&
            (wallet.api.cip142 || context.selectedPreprod) &&
            <RelistItem key={wallet.addressHex + receipt.ref} context={context} wallet={wallet} market={market}
              receipt={{ ...receipt, closingTxHash: res.closingTxHash }} offerId={res.datum.offerId}
              disabled={disabled || loading || (!market.snapshot && !market.error)}>
              {draft => <Publish context={context} market={market} relist={draft} />}
            </RelistItem>}
          {!simulated && wallet && !context.restoring && res?.state === "released" && res.closingTxHash &&
            res.datum?.seller === wallet.address && !ownsAddress(wallet, res.datum.buyer) &&
            (wallet.api.cip142 || context.selectedPreprod) && market.snapshot &&
            !market.snapshot.listings.some(row => row.offer.offerId === res.datum?.offerId) &&
            <ShowInSold key={wallet.addressHex + receipt.ref} context={context} wallet={wallet} market={market}
              receipt={{ ...receipt, closingTxHash: res.closingTxHash }} offerId={res.datum.offerId}
              disabled={disabled || loading} />}
          {allowed && res && <button type="button" disabled={disabled || loading}
            onClick={() => close(res.state === "refundable" ? "refund" : "release", res)}>
            {res.state === "refundable" ? "Prepare refund" : "Prepare payment release"}
          </button>}
        </div>
        {live && !allowed && <small>Only the buyer’s wallet can sign the closing transaction.</small>}
      </section>
      <section className="panel form">
        <h2>Receipt</h2>
        <div className="address"><span>Reservation reference</span><code>{receipt.ref}</code></div>
        {res?.datum && <PaymentAddresses datum={res.datum} refund={refund} />}
        {closed && res?.closingTxHash && <div className="address"><span>Confirmed closing transaction</span><code>{res.closingTxHash}</code></div>}
        {res?.datum && <Share label="Verified receipt link"
          value={shareUrl(receiptFragment({ ...receipt, closingTxHash: res.closingTxHash }), "/reservation")} />}
      </section>
    </div>}
  </>;
}
