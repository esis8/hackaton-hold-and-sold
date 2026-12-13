import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowRight, Check, CheckCircle2, RefreshCw, ChevronRight, LockKeyhole, Undo2 } from "lucide-react";
import type { SignedOffer } from "hold-and-sold-off-chain";
import { Badge, CopyButton } from "./Icons";
import { Avatar, Cards, type Market } from "./Marketplace";
import { findPublicListing } from "./marketplaceClient";
import { Photo } from "./Photos";
import { Facts, Row, Skeleton } from "./ui";
import { dateTime, publicOfferPath, tada } from "./links";

const time = new Intl.DateTimeFormat("en-US", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

function price(amount: bigint) {
  const [whole, fraction = ""] = tada(amount).split(" ")[0].split(".");
  return whole + "." + fraction.padEnd(2, "0");
}

function useAge(checkedAt: number) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const tick = () => { if (!document.hidden) setNow(Date.now()); };
    const timer = window.setInterval(tick, 1000);
    document.addEventListener("visibilitychange", tick);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", tick); };
  }, []);
  const age = Math.max(0, Math.floor((now - checkedAt) / 1000));
  return { now, age: age < 60 ? age + " s" : Math.floor(age / 60) + " min" };
}

function OfferTiming({ offer, checkedAt, checking, connected, disabled, review, refresh }: {
  offer: SignedOffer; checkedAt: number; checking: boolean; connected: boolean; disabled: boolean;
  review(): void; refresh(): void;
}) {
  const { now, age } = useAge(checkedAt);
  const { expiresAtMs, reserveDurationMs } = offer.terms;
  const end = new Date(expiresAtMs);
  const minutes = Math.ceil((expiresAtMs - now) / 60_000);
  const remaining = minutes >= 1440 ? Math.ceil(minutes / 1440) + (minutes === 1440 ? " day" : " days")
    : minutes >= 60 ? Math.floor(minutes / 60) + " h " + (minutes % 60) + " min" : minutes + " min";
  const day = end.toDateString() === new Date(now).toDateString() ? "today" :
    end.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  return <>
    <dl className="offer-times">
      <div><dt>Hold after you reserve</dt>
        <dd>{reserveDurationMs / 60_000} min<small>to meet and inspect</small></dd>
      </div>
      <div><dt>Offer open until</dt>
        <dd><time dateTime={end.toISOString()} title={dateTime(expiresAtMs)}>{time.format(end)} {day}</time>
          <small>{minutes > 0 ? remaining + " left to reserve" : "Check expiry on Preprod"}</small>
        </dd>
      </div>
    </dl>
    <div className="offer-actions">
      <button className="offer-review" type="button" disabled={disabled || checking} onClick={review}>
        {connected ? <>Review terms to reserve <ArrowRight /></> : "Connect wallet to review"}
      </button>
      <div className="offer-checked" aria-busy={checking}>
        {checking ? <span role="status">Checking availability…</span> :
          <span>Checked <span>on Preprod </span>{age} ago</span>}
        <button className="text-link" type="button" aria-label="Refresh availability"
          disabled={disabled || checking} onClick={refresh}>Refresh</button>
      </div>
    </div>
  </>;
}

type Unavailable = "reserved" | "sold";
type Participant = "buyer" | "seller";

function OfferOutcome({ status, role, offer, shop, checkedAt, checking, disabled, refresh }: {
  status: Unavailable; role?: Participant; offer: SignedOffer; shop?: string;
  checkedAt: number; checking: boolean; disabled: boolean; refresh(): void;
}) {
  const { principalLovelace, feeLovelace, reserveDurationMs, sellerAddress } = offer.terms;
  const { age } = useAge(checkedAt);
  const sold = status === "sold";
  const Icon = sold ? Check : LockKeyhole;
  const title = sold ? role === "buyer" ? "You bought this item" : role === "seller" ? "You sold this item" : "Sold"
    : role === "buyer" ? "Reserved for you" : role === "seller" ? "Your item is reserved" : "This item is reserved";
  return <>
    {role && <div className="offer-price">{price(principalLovelace)} <span>tADA</span></div>}
    <section className={"offer-outcome " + status}>
      <Icon aria-hidden="true" />
      <div><h2>{title}</h2>
        <p>{sold ? "Payment was confirmed on Preprod. This item can’t be reserved again."
          : "This offer can’t accept another reservation while the current one is open."}
          {role && <> <a href="/reservation">View purchases &amp; sales</a></>}</p>
      </div>
    </section>
    <section className="offer-summary">
      <div className="heading-row"><h2>Offer terms</h2><span className="tag green"><Check />Signature verified</span></div>
      <Facts>
        {role && <>
          <Row label="Price">{price(principalLovelace)} tADA</Row>
          <Row label="Seller fee">{price(feeLovelace)} tADA</Row>
          <Row label="Seller receives" strong>{price(principalLovelace - feeLovelace)} tADA</Row>
        </>}
        <Row label="Reservation period">{reserveDurationMs / 60_000} min</Row>
        <Row label="Offer link">{sold ? "Closed" : "In use"}</Row>
        {role && <Row label="Network fee">Paid by the buyer</Row>}
      </Facts>
    </section>
    {role && <div className="address offer-address">
      <div className="heading-row"><strong>Signed payment address</strong>
        <CopyButton label="Copy payment address" value={sellerAddress} /></div>
      <code>{sellerAddress}</code>
    </div>}
    <div className="offer-actions outcome-actions">
      <a className="button" href={shop ?? "/"}>{shop ? "See more from " + shop.slice(1) : "Browse marketplace"}</a>
      <div className="offer-checked" aria-busy={checking}>
        {checking ? <span role="status">Checking availability…</span> : <span>Checked {age} ago</span>}
        <button className="secondary" type="button" aria-label="Refresh availability"
          disabled={disabled || checking} onClick={refresh}><RefreshCw />Refresh<span> availability</span></button>
      </div>
    </div>
  </>;
}

function ReservationGuide({ offer }: { offer: SignedOffer }) {
  const { principalLovelace, reserveDurationMs } = offer.terms;
  return <section className="offer-guide">
    <h2>What reserving means</h2>
    <ul>
      <li><LockKeyhole /><span><strong>Your {tada(principalLovelace)} is locked.</strong> The contract holds it until payment or refund.</span></li>
      <li><CheckCircle2 /><span><strong>You inspect first.</strong> Payment is released only when you approve it.</span></li>
      <li><Undo2 /><span><strong>Still unpaid after {reserveDurationMs / 60_000} min?</strong> You can request the full amount back.</span></li>
    </ul>
  </section>;
}

export function OfferLoading() {
  return <div className="offer-page" aria-busy="true">
    <span className="sr" role="status">Checking the signature and availability…</span>
    <div className="offer-crumbs"><Skeleton width="18em" /></div>
    <div className="offer-grid">
      <div><div className="offer-image"><Skeleton height="100%" /></div>
        <small className="offer-caption"><Skeleton width="75%" height="1.45em" /></small></div>
      <div className="offer-info">
        <div className="offer-heading"><Skeleton width="78%" height="1.15em" /></div>
        <div className="offer-price"><Skeleton width="4.5em" height="1.15em" /></div>
        <div className="offer-times"><Skeleton height="83px" /><Skeleton height="83px" /></div>
        <div className="offer-actions"><Skeleton height="54px" /><div className="offer-checked"><Skeleton width="12em" /></div></div>
        <Skeleton height="158px" /><Skeleton height="82px" />
      </div>
    </div>
  </div>;
}

export function OfferPage({ market, offer, fragment, children, outcome, role, ...timing }: {
  market: Market; offer: SignedOffer; fragment: string; children?: ReactNode; outcome?: Unavailable; role?: Participant;
  checkedAt: number; checking: boolean; connected: boolean; disabled: boolean;
  refresh(): void; review(): void;
}) {
  const { terms } = offer;
  const reviewPanel = useRef<HTMLDivElement>(null);
  const reviewing = Boolean(children);
  useEffect(() => {
    if (reviewing) reviewPanel.current?.focus();
  }, [reviewing]);
  // An unlisted link must not be associated with a storefront by address alone.
  const rows = market.snapshot?.listings.filter(row => row.profile.showListings && row.profile.sellerAddress === terms.sellerAddress) ?? [];
  const seller = findPublicListing(market.snapshot, offer)?.profile;
  const shop = seller && "/@" + seller.username;
  const more = rows.filter(row => row.offer.offerId !== offer.offerId &&
    (row.status === "available" || row.status === "reserved")).slice(0, 3);
  return <article className="offer-page">
    <nav className="offer-crumbs" aria-label="Breadcrumb">
      <a href="/">Marketplace</a>
      {seller && <a href={shop}>@{seller.username}</a>}
      <span aria-current="page">{terms.title}</span>
    </nav>
    <div className="offer-grid">
      <div>
        <div className="offer-image">
          <Photo image={offer.image} fragment={fragment} deferDetail={!reviewing} title={"Photo of " + terms.title} />
          <Badge status={outcome ?? "available"} />
          <CopyButton value={location.origin + (seller ? publicOfferPath(offer.offerId) : "/offer" + fragment)} label="Share offer" share iconOnly />
        </div>
        <small className="offer-caption">The seller included a signed thumbnail in the offer link.</small>
      </div>
      <div className="offer-info">
        <h1 className="offer-heading">{terms.title}</h1>
        {outcome ? <OfferOutcome offer={offer} status={outcome} role={role} shop={shop} {...timing} /> :
          reviewing ? <div ref={reviewPanel} tabIndex={-1} className="offer-terms">{children}</div> : <>
          <div className="offer-price">{price(terms.principalLovelace)} <span>tADA</span></div>
          <OfferTiming offer={offer} {...timing} />
          <ReservationGuide offer={offer} />
        </>}
        {seller && <a className="offer-seller" href={shop}>
          <Avatar profile={seller} />
          <div><strong>{seller.displayName}</strong>
            <small>@{seller.username}{seller.area && " · " + seller.area} · {rows.filter(row => row.status === "sold").length} sold
              {" · "}{rows.filter(row => row.status === "available").length} for sale</small>
            {(!outcome || role) && <small>Signed by <code>{terms.sellerAddress.slice(0, 14)}…{terms.sellerAddress.slice(-5)}</code></small>}
          </div>
          <ChevronRight />
        </a>}
        {!market.snapshot && !market.error && <Skeleton height="82px" />}
      </div>
    </div>
    {seller && more.length > 0 && <section className="offer-more">
      <div className="heading-row"><h2>More from @{seller.username}</h2><a href={shop}>See all</a></div>
      <Cards items={more} compact />
    </section>}
  </article>;
}
