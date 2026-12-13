import { useEffect, useRef, useState } from "react";
import {
  ArrowLeft, ChevronDown, Filter, PackageOpen, Pencil, RefreshCw, Search, UserRound, X,
} from "lucide-react";
import type { OfferStatus } from "hold-and-sold-off-chain";
import { AvatarImage } from "./Photos";
import { imageSource } from "./photo";
import { dateTime, publicOfferPath, tada, toLovelace } from "./links";
import { Alert, Skeleton } from "./ui";
import { Badge, CopyButton, Empty, labels } from "./Icons";
import { loadMarketplace, loadPublicListing, type MarketListing, type MarketplaceSnapshot, type PublicProfile, type PublicProfileInput } from "./marketplaceClient";

export function useMarket(enabled = true, live = false, publicId?: string) {
  const [snapshot, setSnapshot] = useState<MarketplaceSnapshot>();
  const [error, setError] = useState("");
  const [version, setVersion] = useState(0);
  const retry = () => setVersion(n => n + 1);
  const refreshOffer = () => {
    setSnapshot(undefined);
    retry();
  };
  useEffect(() => {
    if (!enabled) return;
    if (document.hidden) {
      if (live) return;
      const resume = () => { if (!document.hidden) setVersion(n => n + 1); };
      document.addEventListener("visibilitychange", resume);
      return () => document.removeEventListener("visibilitychange", resume);
    }
    const request = new AbortController();
    const timeout = window.setTimeout(() => {
      request.abort();
      setSnapshot(undefined);
      setError("The marketplace took too long to respond. Please try again.");
    }, 30_000);
    setError("");
    void loadMarketplace(request.signal).then(async data => {
      // A renewed listing gets its own URL. Older links must still resolve to the original signed dates.
      if (publicId && !data.listings.some(item => item.offer.offerId.startsWith(publicId))) {
        const original = await loadPublicListing(publicId, request.signal);
        if (original?.offer.offerId.startsWith(publicId)) data.listings.push(original);
      }
      if (!request.signal.aborted) setSnapshot(data);
    }).catch(failure => {
      if (request.signal.aborted) return;
      setSnapshot(undefined);
      setError(failure instanceof Error && failure.message !== "Failed to fetch"
        ? failure.message : "Check your connection and try again.");
    }).finally(() => window.clearTimeout(timeout));
    return () => { request.abort(); window.clearTimeout(timeout); };
  }, [version, enabled, live, publicId]);
  useEffect(() => {
    if (!live || !enabled) return;
    const refresh = () => { if (!document.hidden) setVersion(n => n + 1); };
    const timer = window.setInterval(refresh, 60_000);
    document.addEventListener("visibilitychange", refresh);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", refresh); };
  }, [enabled, live]);
  return { snapshot, error, retry, refreshOffer };
}

export type Market = ReturnType<typeof useMarket>;

export function CatalogFeedback({ error, retry }: Pick<Market, "error" | "retry">) {
  return <Empty title="Marketplace unavailable">
    <p role="alert">{error}</p>
    <div className="buttons"><button type="button" onClick={retry}><RefreshCw />Try again</button>
      <a href="/sell" className="button secondary">Create an unlisted link</a></div>
  </Empty>;
}

export function Avatar({ profile }: { profile: PublicProfileInput & { sellerAddress?: string } }) {
  const first = Array.from(profile.displayName.trim() || profile.username || "")[0];
  const color = profile.username ? profile.username.charCodeAt(0) % 5 : 0;
  return <span className="avatar" data-color={color} aria-hidden="true">
    <AvatarImage profile={profile} fallback={first?.toUpperCase() || <UserRound />} />
  </span>;
}

const time = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

function Timing({ item }: { item: MarketListing }) {
  const { reserveDurationMs, expiresAtMs } = item.offer.terms;
  const deadline = item.status === "available" ? expiresAtMs : item.reservedUntilMs;
  const until = deadline && <time title={dateTime(deadline)} dateTime={new Date(deadline).toISOString()}>{time.format(deadline)}</time>;
  if (item.status === "available") return <>{reserveDurationMs / 60_000} min hold · <span className="time-label">open until </span>{until}</>;
  if (item.status === "reserved") return until ? <>Reserved until {until}</> : <>Reservation active</>;
  if (item.status === "sold") return <>Payment confirmed</>;
  if (item.status === "expired") return <>Offer expired</>;
  return <>Availability unverified</>;
}

function LoadingCards({ shop = false }: { shop?: boolean }) {
  return <ul className="cards loading-cards" aria-hidden="true">
    {[0, 1, 2, 3].map(index => <li className="listing" key={index}>
      <div className="listing-image"><Skeleton height="100%" /></div>
      <div className="listing-body">
        <Skeleton width="76%" height="1.3em" />
        <Skeleton width="42%" height="1.65em" />
        <Skeleton width="88%" height="1.15em" />
      </div>
      {!shop && <div className="seller-link"><Skeleton width="20px" height="20px" /><Skeleton width="42%" /></div>}
    </li>)}
  </ul>;
}

export function Cards({ items, filterSeller, compact }: {
  items: MarketListing[]; filterSeller?: (name: string) => void; compact?: boolean;
}) {
  return <ul className="cards">
    {items.map(item => {
      const { offer, profile } = item;
      const seller = "@" + profile.username;
      return <li className="listing" key={offer.offerId}>
        <a className="listing-link" href={publicOfferPath(offer.offerId)}>
          <div className="listing-image">
            {offer.image ? <img loading="lazy" alt="" src={imageSource(offer.image)} /> : <PackageOpen />}
            <Badge status={item.status} />
          </div>
          <div className="listing-body">
            <h2 title={offer.terms.title}>{offer.terms.title}</h2>
            <strong>{tada(offer.terms.principalLovelace).split(" ")[0]} <span>tADA</span></strong>
            {!compact && <small><Timing item={item} /></small>}
          </div>
        </a>
        {filterSeller && <button type="button" className="seller-link" title={"Filter by " + seller}
          onClick={() => filterSeller(profile.username)}><Avatar profile={profile} /><span>{seller}</span></button>}
      </li>;
    })}
  </ul>;
}

function StatusTabs({ items, value, choose, shop = false, loading }: {
  items: MarketListing[]; value: string; choose(status: string): void; shop?: boolean; loading?: boolean;
}) {
  const statuses: OfferStatus[] = ["available", "reserved", "sold", "unknown"];
  return <div className={shop ? "tabs segmented" : "tabs"} role="group" aria-label="Availability">
    {!shop && <button type="button" aria-pressed={value === "all"} onClick={() => choose("all")}>All <span>{loading ? <Skeleton width="1ch" /> : items.length}</span></button>}
    {statuses.map(status => {
      const count = items.filter(item => item.status === status).length;
      if (!count && value !== status && (status === "unknown" || (!shop && status === "sold"))) return null;
      return <button key={status} type="button" aria-pressed={value === status} onClick={() => choose(status)}>
        {labels[status]} <span>{loading ? <Skeleton width="1ch" /> : count}</span>
      </button>;
    })}
  </div>;
}

function Storefront({ profile, rows, own }: { profile: PublicProfile; rows: MarketListing[]; own: boolean }) {
  const [status, choose] = useState<string>(() => rows.some(row => row.status === "available") ? "available" : rows[0]?.status ?? "available");
  const items = rows.filter(item => item.status === status);
  const address = profile.sellerAddress;
  return <>
    <a className="back" href="/"><ArrowLeft />Marketplace</a>
    <section className="panel store">
      <Avatar profile={profile} />
      <div className="seller-info">
        <h1>{profile.displayName}</h1>
        <div className="seller-meta"><strong>@{profile.username}</strong>{profile.area && <span>{profile.area}</span>}
          <span>Listing since {new Date(profile.createdAtMs).toLocaleDateString("en-US", {month:"short",year:"numeric"})}</span>
        </div>
        {profile.bio && <p>{profile.bio}</p>}
        <div className="signature"><span title={address}><Pencil />Signed by <code>{address.slice(0,14)}…{address.slice(-5)}</code></span>
          <CopyButton value={address} label="Copy seller address" /></div>
      </div>
      <div className="statistics">
        <dl>{(["available","reserved","sold"] as const).map(state => <div key={state}>
          <dt>{labels[state]}</dt><dd>{rows.filter(item=>item.status===state).length}</dd>
        </div>)}</dl>
        <CopyButton value={location.origin + "/@" + profile.username} label="Share profile" share />
        {own && <a className="text-link" href="/profile">Edit profile</a>}
      </div>
    </section>
    <p className="fine-print">Sold count comes from confirmed payments on Preprod. Profile details are written by the seller.</p>
    {profile.showListings ? <>
      <StatusTabs items={rows} value={status} choose={choose} shop />
      {items.length ? <Cards items={items} /> : <Empty title={"No " + status + " listings"}><a className="text-link" href="/">Browse marketplace</a></Empty>}
    </> : <Empty title="Listings are hidden"><p>This seller is not showing listings on their profile.</p></Empty>}
  </>;
}

const priceOptions = ["Any price", "Under 25", "25 to 50", "Over 50"];
const sortOptions = ["Newest first", "Price: low to high", "Price: high to low", "Ending soon"];

function Choice({ label, options, value, change }: {
  label: string; options: string[]; value: string; change(value: string): void;
}) {
  return <label className="choice"><span className="sr">{label}</span>
    <select aria-label={label} value={value} onChange={event => change(event.target.value)}>
      {options.map(option => <option key={option}>{option}</option>)}
    </select><ChevronDown /></label>;
}

function Browse({ market }: { market: Market }) {
  const { snapshot, error, retry } = market;
  const data = snapshot ?? { profiles: [], listings: [] };
  const listings = data.listings.filter(row => row.status !== "expired");
  const loading = !snapshot && !error;
  const [search, setSearch] = useState("");
  const [price, setPrice] = useState(priceOptions[0]);
  const [order, setOrder] = useState(sortOptions[0]);
  const [status, choose] = useState("all");
  const [seller, setSeller] = useState(() => new URLSearchParams(location.search).get("seller") || "");
  const filters = useRef<HTMLDialogElement>(null);
  const filterBar = useRef<HTMLDivElement>(null);
  const profile = data.profiles.find(p => p.username === seller);
  const query = search.toLowerCase().trim().replace(/^@/, "");
  const lower = toLovelace("25"), upper = toLovelace("50");
  const rows = listings.filter(({profile,offer:{terms}}) => {
    if (seller && profile.username !== seller) return false;
    if (![terms.title, profile.displayName, profile.username].some(v=>v.toLowerCase().includes(query))) return false;
    const amount = terms.principalLovelace;
    if (price === priceOptions[1]) return amount < lower;
    if (price === priceOptions[2]) return amount >= lower && amount <= upper;
    if (price === priceOptions[3]) return amount > upper;
    return true;
  });
  const items = rows.filter(row => status === "all" || row.status === status).sort((a,b)=>{
    const x = a.offer.terms, y = b.offer.terms;
    if (order === sortOptions[3]) return x.expiresAtMs - y.expiresAtMs;
    if (order === sortOptions[1] || order === sortOptions[2]) {
      const direction = order === sortOptions[1] ? 1 : -1;
      if (x.principalLovelace !== y.principalLovelace) return x.principalLovelace < y.principalLovelace ? -direction : direction;
    }
    return b.publishedAtMs - a.publishedAtMs;
  });
  function filterSeller(name: string) {
    setSeller(name);
    const url = new URL(location.href);
    if (name) url.searchParams.set("seller", name);
    else url.searchParams.delete("seller");
    history.replaceState(null, "", url);
    filterBar.current?.focus({ preventScroll:true });
    filterBar.current?.scrollIntoView({ block:"nearest" });
  }
  const priceControl =
    <Choice label="Price in tADA" options={priceOptions} change={setPrice} value={price}/>;
  const orderControl = <Choice label="Sort by" options={sortOptions} change={setOrder} value={order}/>;
  const count = items.length + (items.length === 1 ? " listing" : " listings");
  return <>
    <div className="market-tools">
      <label className="search"><Search /><input type="search" placeholder="Search items or sellers" aria-label="Search items or sellers"
        value={search} onChange={e=>setSearch(e.target.value)} /></label>
      <div className="desktop-choices">{priceControl}{orderControl}</div>
      <button className="secondary mobile-filter" type="button" aria-label="Filter and sort" aria-haspopup="dialog"
        data-active={price !== priceOptions[0] || order !== sortOptions[0]} onClick={()=>filters.current?.showModal()}><Filter /></button>
    </div>
    <dialog className="filter-dialog" ref={filters} aria-label="Filter and sort">
      <form method="dialog" className="form"><div className="heading-row"><h2>Filter and sort</h2><button aria-label="Close" className="quiet"><X /></button></div>
        <div>Price in tADA</div>{priceControl}<div>Sort by</div>{orderControl}
        <button>{snapshot ? "Show " + count : "Apply filters"}</button></form>
    </dialog>
    <div className="filter-bar" ref={filterBar} tabIndex={-1}>
      <StatusTabs items={rows} value={status} choose={choose} loading={!snapshot} />
      {seller && <div className="seller-filter">
        <button type="button" aria-label="Clear seller filter" onClick={()=>filterSeller("")}>
          {profile && <Avatar profile={profile}/>}<span>Seller: @{seller}</span><X />
        </button>
        {profile && <a href={"/@" + profile.username}>View profile</a>}
      </div>}
      <span role="status" className="result-count">{snapshot ? count : loading && <>
        <span className="sr">Loading marketplace…</span><Skeleton width="5em" /></>}</span>
    </div>
    <div className="market-results" aria-busy={loading}>
      {error ? <CatalogFeedback error={error} retry={retry} /> : loading ? <LoadingCards /> :
      items.length ? <Cards items={items} filterSeller={filterSeller}/> :
      !listings.length && !seller ? <Empty title="No listings yet"><p>Share your first signed offer with the marketplace.</p><a href="/sell" className="button">List an item</a></Empty> :
      <Empty title="No matching listings"><p>Try another item, seller or price range.</p>
        <button type="button" className="secondary" onClick={()=>{setSearch("");setPrice(priceOptions[0]);choose("all");filterSeller("");}}>Clear filters</button>
      </Empty>}
    </div>
    <p className="fine-print center">Listings come from public seller profiles. New public listings last 30 days. Sellers can renew them after expiry. Hold &amp; Sold doesn’t verify sellers or items.</p>
  </>;
}

export function Marketplace({ market, own, username, restoring }: {
  market: Market; own?: PublicProfile; username?: string; restoring: boolean;
}) {
  const { snapshot, error, retry } = market;
  if (username !== undefined) {
    if (error) return <CatalogFeedback error={error} retry={retry} />;
    if (!snapshot) return <div aria-busy="true" aria-label="Loading storefront">
      <a className="back" href="/"><ArrowLeft />Marketplace</a>
      <section className="panel store">
        <span className="avatar"><Skeleton height="100%" /></span>
        <div className="form"><Skeleton width="60%" height="2em" /><Skeleton width="38%" /><Skeleton /></div>
        <div className="form"><Skeleton height="3em" /><Skeleton height="44px" /></div>
      </section>
      <p className="fine-print"><Skeleton width="60%" /></p>
      <div className="tabs segmented"><Skeleton width="16em" height="32px" /></div>
      <LoadingCards shop />
    </div>;
    const profile = snapshot.profiles.find(p=>p.username === username);
    if (!profile) return <Empty title="Profile not found"><a href="/" className="text-link">Back to Marketplace</a></Empty>;
    return <Storefront profile={profile} own={profile===own}
      rows={snapshot.listings.filter(row => row.status !== "expired" && row.profile.sellerAddress === profile.sellerAddress)} />;
  }
  return <>
    <div className="intro market-intro">
      <div><h1>Marketplace</h1><p>Items people are selling now. Reserve one before you meet — you only pay after seeing it.</p></div>
      <a href="/profile" className="button secondary" aria-label={own ? "Your profile" : "Create public profile"}>
        {restoring || (!snapshot && !error) ? <Skeleton /> : <><UserRound />{own ? "Your profile" : "Create public profile"}</>}
      </a>
    </div>
    {snapshot?.listings.some(item => item.status === "unknown") && <Alert>Some listings could not be verified on Preprod.
      <button type="button" className="text-link" onClick={retry}>Refresh status</button></Alert>}
    <Browse market={market} />
  </>;
}
