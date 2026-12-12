import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import {
  encodeOfferFragment, imageHash, offerPayloadHex, ProtocolError,
  type FeeTerms, type OfferStatus, type OfferImage, type OfferTerms, type Receipt, type ReservationQuery, type SignedOffer,
} from "hold-and-sold-off-chain";
import { rememberListing } from "./listingPreview";
import { WalletReservations } from "./WalletReservations";
import { Alert, Facts, PaymentAddresses, Row, Share, type WalletContext } from "./ui";
import { network, queryReceipt, simulated, verifyOffer } from "./runtime";
import { dateTime, readReceipt, receiptFragment, shareUrl, tada, toLovelace } from "./links";
import { chain, chainTime, currentTerms, indexedFee, preprodPayer, walletReservations } from "./preprod";
import { fixture } from "./fixture";
import { imageSource, thumbnail } from "./photo";
import { humanError, statuses } from "./status";
import { canClose, ownsAddress, signOffer, type ConnectedWallet } from "./wallet";

const errorLink = "Could not open the listing. Copy the entire link or ask the seller to share it again.";

function Heading({ title, subtitle }: { title: string; subtitle: string }) {
  return <div className="intro"><h1>{title}</h1><p>{subtitle}</p></div>;
}

function Photo({ image, title }: { image?: OfferImage; title: string }) {
  return <div className="photo">
    {image ? <img src={imageSource(image)} alt={title} /> : <div className="photo-empty"><span aria-hidden="true">+</span>Your photo will appear here</div>}
  </div>;
}

function Terms({ principal, commission, duration }: { principal: bigint; commission: bigint; duration?: number }) {
  return <Facts>
    <Row label="Price">{tada(principal)}</Row>
    <Row label="Seller fee">{tada(commission)}</Row>
    <Row label="Seller receives" strong>{tada(principal - commission)}</Row>
    {duration && <Row label="Reservation period">{duration / 60_000} min</Row>}
  </Facts>;
}

export function Publish({ context }: { context: WalletContext }) {
  const [title, setTitle] = useState("");
  const [price, setPrice] = useState("");
  const [duration, setDuration] = useState(15);
  const [photo, setPhoto] = useState<OfferImage>();
  const [working, setWorking] = useState("");
  const [link, setLink] = useState("");
  const [terms, setTerms] = useState<FeeTerms>();
  const [error, setError] = useState("");
  const [termsError, setTermsError] = useState("");
  const fileVersion = useRef(0);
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
  useEffect(() => { setLink(""); }, [context.wallet]);

  async function publish(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (active.current) return;
    if (!context.wallet) { context.openWallet(); return; }
    if (!terms) return;
    const wallet = context.wallet;
    active.current = true;
    context.setPublishing(true);
    setError("");
    setLink("");
    setWorking("Checking Preprod terms…");
    try {
      const headline = title.trim().normalize("NFC");
      if (!headline || new TextEncoder().encode(headline).length > 120) {
        throw new ProtocolError("invalid_offer", "The title must be between 1 and 120 bytes.");
      }
      if (!photo) throw new ProtocolError("invalid_offer", "Choose a photo for the listing.");
      const principalLovelace = toLovelace(price);
      await preprodPayer(wallet, context.selectedPreprod);
      const effectiveTerms = await currentTerms();
      setTerms(effectiveTerms);
      if (effectiveTerms.feeLovelace !== terms.feeLovelace || effectiveTerms.platformKeyHash !== terms.platformKeyHash) {
        throw new ProtocolError("terms_changed", "The fee or its recipient changed. Review the updated terms before signing.");
      }
      if (effectiveTerms.feeLovelace >= principalLovelace) {
        throw new ProtocolError("invalid_offer", "The price must exceed the fee of " + tada(effectiveTerms.feeLovelace) + ".");
      }
      const nonce = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");
      const payload: OfferTerms = {
        ...effectiveTerms, network, title: headline, nonce, sellerAddress: wallet.address, principalLovelace,
        expiresAtMs: await chainTime() + 60 * 60_000, reserveDurationMs: duration * 60_000,
        settingsPolicyId: __PREPROD_SETTINGS__.policyId, imageSha256: imageHash(photo),
      };
      setWorking("Signature requested. Review the terms in your wallet.");
      const bytes = offerPayloadHex(payload);
      const signature = await signOffer(wallet, bytes);
      const fragment = encodeOfferFragment(signature, photo);
      const signed = await verifyOffer(fragment);
      if (offerPayloadHex(signed.terms) !== bytes) {
        throw new ProtocolError("invalid_signature", "The wallet signed different terms from those shown.");
      }
      setLink(shareUrl(fragment, "/offer"));
      rememberListing(signed);
    } catch (failure) {
      context.walletError(failure);
      setError(humanError(failure, "Could not publish the listing. Check the photo, wallet and provider, then try again."));
    } finally {
      active.current = false;
      context.setPublishing(false);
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
    <Heading title="List an item" subtitle="Sign the offer and share the link so the buyer can reserve the item on Preprod." />
    <div className="columns">
      <form className="panel form" onSubmit={(event) => void publish(event)}>
        <h2>Listing details</h2>
        <fieldset disabled={Boolean(working)}>
          <label htmlFor="title">Title</label>
          <input id="title" required value={title} maxLength={120} onChange={(event) => { setTitle(event.target.value); setLink(""); }} placeholder="e.g. Film camera" />
          <div className="two-fields">
            <div><label htmlFor="price">Price in tADA</label>
              <input id="price" inputMode="decimal" required value={price} onChange={(event) => { setPrice(event.target.value); setLink(""); }} placeholder="30" /></div>
            <div><label htmlFor="duration">Reservation period</label>
              <select id="duration" value={duration} onChange={(event) => { setDuration(Number(event.target.value)); setLink(""); }}>
                <option value={15}>15 minutes</option><option value={5}>5 minutes</option>
              </select></div>
          </div>
          <label htmlFor="photo">Item photo</label>
          <input id="photo" type="file" accept="image/jpeg,image/webp,image/png" onChange={async (event) => {
            const version = ++fileVersion.current;
            const file = event.target.files?.[0];
            setLink("");
            setError("");
            setPhoto(undefined);
            if (!file) return;
            try {
              const result = await thumbnail(file);
              if (fileVersion.current === version) setPhoto(result);
            } catch (failure) {
              if (fileVersion.current === version) setError(humanError(failure, failure instanceof Error ? failure.message : "Choose another photo."));
            }
          }} />
          <small>The app compresses your photo to a thumbnail of up to 2 KiB for the offer link.</small>
        </fieldset>
        {context.wallet && <div className="address"><span>Payment address</span><code>{context.wallet.address}</code></div>}
        {termsError && <Alert danger>{termsError} <button type="button" className="text-link" onClick={() => void refreshTerms()}>Check fee</button></Alert>}
        {error && <Alert danger>{error}</Alert>}
        {working && <Alert>{working}</Alert>}
        <button type="submit" disabled={Boolean(working || (context.wallet && !terms))}>{context.wallet ? "Sign and create link" : "Connect wallet to list"}</button>
        {link && <>
          <Share label="Signed offer link" value={link} />
          <a className="text-link" href={link}>Open listing</a>
        </>}
      </form>
      <aside className="panel summary">
        <Photo image={photo} title={title || "Listing preview"} />
        <div className="panel-body">
          <h2>{title.trim() || "Preview"}</h2>
          {terms && estimatedPrice > terms.feeLovelace
            ? <Terms principal={estimatedPrice} commission={terms.feeLovelace} duration={duration * 60_000} />
            : <Facts><Row label="Seller fee">{terms ? tada(terms.feeLovelace) : "Not yet available"}</Row></Facts>}
          <p className="muted">The buyer has one hour to accept the offer. They can review the network fee before signing the reservation.</p>
        </div>
      </aside>
    </div>
  </>;
}

const availability: Record<OfferStatus, string> = {
  available: "Available", reserved: "Reserved", sold: "Sold", expired: "Offer expired", unknown: "Availability unknown",
};

export function OfferView({ reserve, disabled, wallet, openWallet }: {
  openWallet(): void;
  reserve(offer: SignedOffer): void; disabled: boolean; wallet?: ConnectedWallet;
}) {
  const [offer, setOffer] = useState<SignedOffer>();
  const [status, setStatus] = useState<OfferStatus>();
  const [reviewer, setReviewer] = useState<ConnectedWallet>();
  const review = Boolean(wallet && wallet === reviewer);
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);
  useEffect(() => {
    const request = new AbortController();
    const { signal } = request;
    setStatus(undefined);
    setError("");
    void verifyOffer(location.hash).then(async (value) => {
      if (signal.aborted) return;
      setOffer(value);
      try {
        const next = simulated ? "available" : await (await chain()).queryOfferStatus(value, signal);
        if (signal.aborted) return;
        setStatus(next);
      } catch {
        if (!signal.aborted) setStatus("unknown");
      }
    }).catch((failure: unknown) => {
      if (!signal.aborted) setError(humanError(failure, errorLink, true));
    });
    return () => request.abort();
  }, [attempt]);

  useEffect(() => {
    if (!wallet || !offer || !status || simulated) return;
    if (ownsAddress(wallet, offer.terms.sellerAddress) || (status === "available" && review)) {
      rememberListing(offer);
      return;
    }
    if (status === "available" || status === "unknown") return;
    const request = new AbortController();
    void walletReservations(wallet, request.signal).then((rows) => {
      if (!request.signal.aborted && rows.some(({ datum }) => datum.offerId === offer.offerId)) rememberListing(offer);
    }).catch(() => { /* A preview must never block the public status. */ });
    return () => request.abort();
  }, [offer, wallet, status, review]);

  if (!offer || !status) return <div className="intro"><h1>Shared offer</h1>
    {error ? <Alert danger>{error}</Alert> : <Alert>{offer ? "Checking availability…" : "Checking the signature and image…"}</Alert>}
  </div>;
  const refresh = <button type="button" className="secondary" disabled={disabled}
    onClick={() => retry(n => n + 1)}>Refresh availability</button>;
  const seller = wallet && ownsAddress(wallet, offer.terms.sellerAddress);
  if (!simulated && !seller && (!review || status !== "available")) return <section className="panel form public-state">
    <h1>{availability[status]}</h1>
    {status === "available" && (wallet
      ? <button type="button" disabled={disabled} onClick={() => setReviewer(wallet)}>Review terms</button>
      : <button type="button" disabled={disabled} onClick={openWallet}>Connect wallet to review</button>)}
    {status === "unknown" && <Alert danger>Offer signature verified. Availability could not be confirmed. Try again before reserving.</Alert>}
    {refresh}
  </section>;
  const { terms } = offer;
  return <>
    <Heading title={terms.title} subtitle="Check the price and payment address before preparing the reservation." />
    <div className="columns detail">
      <section className="panel summary">
        <Photo image={offer.image} title={"Photo of " + terms.title} />
        <div className="panel-body"><span className="tag green">Offer signature verified</span>
          <div className="address"><span>Signed payment address</span><code>{terms.sellerAddress}</code></div>
        </div>
      </section>
      <section className="panel form">
        <div className="heading-row"><h2>Reservation terms</h2>
          <span className={status === "available" ? "tag green" : "tag amber"}>{availability[status]}</span>
        </div>
        <Terms principal={terms.principalLovelace} commission={terms.feeLovelace} duration={terms.reserveDurationMs} />
        <Facts>
          <Row label="Offer expires">{dateTime(terms.expiresAtMs)}</Row>
          <Row label="Network fee">Calculated before signing</Row>
        </Facts>
        <p className="muted">Check availability with the seller. Someone may have already reserved the item using this link.</p>
        <div className="buttons">
          {status === "available" && <button type="button" disabled={disabled} onClick={() => reserve(offer)}>Prepare reservation</button>}
          {!simulated && refresh}
        </div>
      </section>
    </div>
  </>;
}

function ReceiptLookup({ initial, onSubmit }: { initial: string; onSubmit: (input: string) => void }) {
  const [value, setValue] = useState(initial);
  return <form className="panel lookup" onSubmit={(event) => { event.preventDefault(); onSubmit(value); }}>
    <label htmlFor="receipt">Reservation link or reference</label>
    <div className="inline-control">
      <input id="receipt" value={value} onChange={(event) => setValue(event.target.value)} required placeholder="txHash#index" />
      <button type="submit">Verify</button>
    </div>
  </form>;
}

export function ReceiptView({ wallet, walletError, disabled, close }: {
  wallet?: ConnectedWallet; disabled: boolean;
  walletError(error: unknown): void;
  close(action: "release" | "refund", reservation: ReservationQuery): void;
}) {
  const [receipt, setReceipt] = useState<Receipt>();
  const [res, setRes] = useState<ReservationQuery>();
  const [fee, setFee] = useState<bigint>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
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
    if (!location.hash) return;
    try {
      const target = readReceipt(location.hash, network);
      setReceipt(target);
      void refresh(target);
    } catch (failure) { setError(humanError(failure, "Paste a valid receipt.")); }
  }, [refresh]);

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

  return <>
    <Heading title="Verify a reservation" subtitle="Check a shared receipt or connect your wallet to see your purchases and sales." />
    {!simulated && wallet && !receipt && <WalletReservations key={wallet.addressHex} wallet={wallet}
      walletError={walletError} disabled={disabled || loading} open={lookup} />}
    {!simulated && wallet && receipt && <p className="receipt-back"><a className="text-link" href="/reservation">All purchases and sales</a></p>}
    <ReceiptLookup key={receipt?.ref ?? "manual"} initial="" onSubmit={lookup} />
    {error && <Alert danger>{error}</Alert>}
    {loading && <Alert>Checking reservation…</Alert>}
    {receipt && res && !participant && <section className="panel form public-state">
      <h2>{live ? "Reserved" : res.state === "released" ? "Sold" :
        res.state === "refunded" ? "Reservation closed without a sale" : "Status unknown"}</h2>
      <p className="muted">Only the buyer and seller can view receipt details here.</p>
      <button type="button" className="secondary" disabled={loading} onClick={() => void refresh(receipt)}>Refresh status</button>
    </section>}
    {receipt && error && !participant && <button type="button" className="secondary" disabled={loading}
      onClick={() => void refresh(receipt)}>Refresh status</button>}
    {receipt && participant && <div className="receipt-layout">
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
            {simulated ? tada(240000n) : fee !== undefined ? tada(fee) : "Not yet available"}
          </Row>
        </Facts>}
        <div className="buttons">
          <button type="button" className="secondary" disabled={loading} onClick={() => void refresh(receipt)}>Refresh status</button>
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
