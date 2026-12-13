import { useEffect, useId, useState } from "react";
import { Check, Clock3, Copy, Info, Link2, Mail, Phone, Send, Share, X } from "lucide-react";
import type { OfferStatus, SignedOffer } from "hold-and-sold-off-chain";
import { Badge } from "./Icons";
import { dateTime, publicOfferPath, shareUrl, tada } from "./links";
import { imageSource } from "./photo";
import { chain } from "./preprod";
import { Modal, useLinkCopy } from "./ui";

export const listingsPath = "/sell?view=listings";

export type SellerItem = {
  offer: SignedOffer;
  fragment: string;
  status: OfferStatus;
  storefront?: string;
  synced?: boolean;
  previouslyPublic?: boolean;
  publishedAtMs?: number;
  signedAtMs?: number;
  reservedUntilMs?: number;
};

export function offerLink({ offer, fragment, storefront }: SellerItem) {
  return storefront ? location.origin + publicOfferPath(offer.offerId) : shareUrl(fragment, "/offer");
}

export function amount(value: bigint) {
  const [whole, fraction = ""] = tada(value).split(" ")[0].split(".");
  return whole + "." + fraction.padEnd(2, "0");
}

export function useListingClock() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const update = () => { if (!document.hidden) setNow(Date.now()); };
    const interval = window.setInterval(update, 1000);
    document.addEventListener("visibilitychange", update);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", update);
    };
  }, []);
  return now;
}

export function offerTime(ms: number, now: number) {
  const date = new Date(ms);
  const today = date.toDateString() === new Date(now).toDateString();
  return date.toLocaleString("en-US", { month: today ? undefined : "short", day: today ? undefined : "numeric",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
}

export function remaining(ms: number) {
  const minutes = Math.ceil(ms / 60000);
  if (minutes < 60) return minutes + " min";
  if (minutes < 1440) return Math.floor(minutes / 60) + " h" + (minutes % 60 ? " " + minutes % 60 + " min" : "");
  const days = Math.floor(minutes / 1440);
  return days + (days === 1 ? " day" : " days");
}

export function OfferLinkField({ url, copy }: { url: string; copy: ReturnType<typeof useLinkCopy> }) {
  const { host, pathname, hash } = new URL(url);
  const domain = host.length > 18 ? host.slice(0, 8) + "…" + host.slice(-4) : host;
  const display = domain + (hash ? "/offer#hs1=…" : pathname.slice(0, 7) + "…") + url.slice(-6);
  return <div className="offer-url">
    <Link2 aria-hidden="true" />
    <input aria-label="Offer link" readOnly value={url} ref={copy.input}
      onFocus={event => event.currentTarget.select()} onClick={event => event.currentTarget.select()} />
    <code aria-hidden="true">{display}</code>
  </div>;
}

export function CopyOffer({ copy }: { copy: ReturnType<typeof useLinkCopy> }) {
  return <button type="button" className="copy-offer" data-copied={!!copy.copied} onClick={copy.copy}>
    {copy.copied ? <><Check />Link copied</> : <><Copy />Copy link</>}
  </button>;
}

function ShareOptions({ title, url, copy }: { title: string; url: string; copy: ReturnType<typeof useLinkCopy> }) {
  const link = encodeURIComponent(url);
  const subject = encodeURIComponent(title);
  const [fallback, setFallback] = useState(false);
  async function more() {
    if (navigator.share) {
      try { await navigator.share({ title, url }); return; }
      catch (error) { if (error instanceof Error && error.name === "AbortError") return; }
    }
    setFallback(true);
    await copy.copy();
  }
  return <div className="offer-channels">
    <strong>Share</strong>
    <div className="channel-grid">
      <a href={"https://wa.me/?text=" + link} target="_blank" rel="noopener noreferrer">
        <span className="whatsapp"><Phone /></span>WhatsApp
      </a>
      <a href={"https://t.me/share/url?url=" + link + "&text=" + subject} target="_blank" rel="noopener noreferrer">
        <span className="telegram"><Send /></span>Telegram
      </a>
      <a href={"mailto:?subject=" + subject + "&body=" + link}><span><Mail /></span>Email</a>
      <button type="button" onClick={more}><span><Share /></span>More…</button>
    </div>
    {fallback && copy.message && <small role="status">Device sharing is unavailable. {copy.message}</small>}
  </div>;
}

export function OfferShare({ item, fresh = false, dismiss, saveError }: {
  item: SellerItem; fresh?: boolean; dismiss(): void; saveError?: string;
}) {
  const heading = useId();
  const { offer, storefront, previouslyPublic } = item;
  const { title, principalLovelace, feeLovelace, reserveDurationMs, expiresAtMs } = offer.terms;
  const url = offerLink(item);
  const copy = useLinkCopy(url);
  const now = useListingClock();
  const expired = expiresAtMs <= now;
  const [checked, setChecked] = useState<OfferStatus>();
  useEffect(() => {
    if (item.status !== "unknown") return;
    const request = new AbortController();
    void chain().then(app => app.queryOfferStatus(offer, request.signal)).then(status => {
      if (!request.signal.aborted) setChecked(status);
    }).catch(() => { /* Keep unverified links shareable without claiming availability. */ });
    return () => request.abort();
  }, [item.status, offer]);
  const current = checked ?? item.status;
  const status = expired && current === "available" ? "expired" : current;
  return <Modal className="offer-share" titleId={heading} dismiss={dismiss}>
    <div className="offer-share-content">
      <div className="share-heading">
        <span className="share-success">{fresh ? <Check /> : <Share />}</span>
        <div>
          <h2 id={heading}>{fresh ? "Your offer link is ready" : "Share offer"}</h2>
          <p>{storefront ? "Signed and listed on your storefront." :
            previouslyPublic ? "This is the original signed link. Anyone can forward it." : "Unlisted. Anyone with this link can forward it."}
            {status === "available" && " Share it so a buyer can reserve the item."}</p>
        </div>
        <button type="button" className="quiet" aria-label="Close" onClick={dismiss}><X /></button>
      </div>
      <div className="share-summary">
        <img alt="" src={imageSource(offer.image)} />
        <div>
          <a href={url}>{title}</a>
          <strong>{amount(principalLovelace)} <span>tADA</span></strong>
          <small>{reserveDurationMs / 60000} min hold · {status === "sold" ? "you received" : "you receive"} {amount(principalLovelace - feeLovelace)}&nbsp;tADA</small>
        </div>
        <Badge status={status} />
      </div>
      <div className="offer-link-area">
        <div className="link-caption"><strong>Offer link</strong>
          <time title={dateTime(expiresAtMs)} dateTime={new Date(expiresAtMs).toISOString()}>
            <Clock3 />{status === "sold" ? "Sold" : status === "reserved" ? "Reserved" : expired ? "Expired" :
              (status === "available" ? "Open until " : "Expires ") + offerTime(expiresAtMs, now) + " · " + remaining(expiresAtMs - now)}
          </time>
        </div>
        <div className="link-controls"><OfferLinkField url={url} copy={copy} /><CopyOffer copy={copy} /></div>
        <small className="copy-feedback">
          <span aria-hidden="true">Paste it in any chat. Anyone with the link can see the item and its terms.</span>
          <span role="status">{copy.copied === false ? copy.message :
            (copy.copied ? "Paste it in any chat. " : "") + "Anyone with the link can see the item and its terms."}</span>
        </small>
      </div>
      {saveError && <p role="alert" className="alert danger">{saveError} Close this panel to retry.</p>}
      <ShareOptions url={url} title={title} copy={copy} />
      <div className="offer-advice"><Info /><p>
        {status === "available" && <><strong>Not reserved yet.</strong> You’ll see it in Purchases &amp; sales when a buyer locks the price. </>}
        {status === "sold" ? "Payment confirmed. Open Purchases & sales to view your receipt." : <>
          {expired && "This link is no longer open for new reservations. "}
          Don’t hand over the item until payment is confirmed.
        </>}
      </p></div>
      <div className="share-footer">
        <a className="button secondary" href="/sell">List another item</a>
        <a className="button" href={storefront ? "/@" + storefront : url}>{storefront ? "View on storefront" : "Open listing"}</a>
      </div>
    </div>
  </Modal>;
}
