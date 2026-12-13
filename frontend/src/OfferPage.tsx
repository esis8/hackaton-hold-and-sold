import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowRight, CheckCircle2, ChevronRight, LockKeyhole, Undo2 } from "lucide-react";
import type { SignedOffer } from "hold-and-sold-off-chain";
import { Badge, CopyButton } from "./Icons";
import { Avatar, Cards, type Market } from "./Marketplace";
import { Photo } from "./Photos";
import { Skeleton } from "./ui";
import { dateTime, tada } from "./links";

const time = new Intl.DateTimeFormat("en-US", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

function price(amount: bigint) {
  const [whole, fraction = ""] = tada(amount).split(" ")[0].split(".");
  return whole + "." + fraction.padEnd(2, "0");
}

function OfferTiming({ offer, checkedAt, checking, connected, disabled, review, refresh }: {
  offer: SignedOffer; checkedAt: number; checking: boolean; connected: boolean; disabled: boolean;
  review(): void; refresh(): void;
}) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const tick = () => { if (!document.hidden) setNow(Date.now()); };
    const timer = window.setInterval(tick, 1000);
    document.addEventListener("visibilitychange", tick);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", tick); };
  }, []);
  const { expiresAtMs, reserveDurationMs } = offer.terms;
  const end = new Date(expiresAtMs);
  const minutes = Math.ceil((expiresAtMs - now) / 60_000);
  const age = Math.max(0, Math.floor((now - checkedAt) / 1000));
  const day = end.toDateString() === new Date(now).toDateString() ? "today" :
    end.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  return <>
    <dl className="offer-times">
      <div><dt>Hold after you reserve</dt>
        <dd>{reserveDurationMs / 60_000} min<small>to meet and inspect</small></dd>
      </div>
      <div><dt>Offer open until</dt>
        <dd><time dateTime={end.toISOString()} title={dateTime(expiresAtMs)}>{time.format(end)} {day}</time>
          <small>{minutes > 0 ? minutes + " min left to reserve" : "Check expiry on Preprod"}</small>
        </dd>
      </div>
    </dl>
    <div className="offer-actions">
      <button className="offer-review" type="button" disabled={disabled || checking} onClick={review}>
        {connected ? <>Review terms to reserve <ArrowRight /></> : "Connect wallet to review"}
      </button>
      <div className="offer-checked" aria-busy={checking}>
        {checking ? <span role="status">Checking availability…</span> :
          <span>Checked <span>on Preprod </span>{age < 60 ? age + " s" : Math.floor(age / 60) + " min"} ago</span>}
        <button className="text-link" type="button" aria-label="Refresh availability"
          disabled={disabled || checking} onClick={refresh}>Refresh</button>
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

export function OfferPage({ market, offer, children, ...timing }: {
  market: Market; offer: SignedOffer; children?: ReactNode;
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
  const rows = market.snapshot?.listings.filter(row => row.profile.sellerAddress === terms.sellerAddress) ?? [];
  const seller = rows.find(row => row.offer.offerId === offer.offerId)?.profile;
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
          <Photo image={offer.image} fragment={location.hash} deferDetail={!reviewing} title={"Photo of " + terms.title} />
          <Badge status="available" />
          <CopyButton value={location.origin + "/offer" + location.hash} label="Share offer" share iconOnly />
        </div>
        <small className="offer-caption">The seller included a signed thumbnail in the offer link.</small>
      </div>
      <div className="offer-info">
        <h1 className="offer-heading">{terms.title}</h1>
        {reviewing ? <div ref={reviewPanel} tabIndex={-1} className="offer-terms">{children}</div> : <>
          <div className="offer-price">{price(terms.principalLovelace)} <span>tADA</span></div>
          <OfferTiming offer={offer} {...timing} />
          <ReservationGuide offer={offer} />
        </>}
        {seller && <a className="offer-seller" href={shop}>
          <Avatar profile={seller} />
          <div><strong>{seller.displayName}</strong>
            <small>@{seller.username}{seller.area && " · " + seller.area} · {rows.filter(row => row.status === "sold").length} sold
              {" · "}{rows.filter(row => row.status === "available").length} for sale</small>
            <small>Signed by <code>{terms.sellerAddress.slice(0, 14)}…{terms.sellerAddress.slice(-5)}</code></small>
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
