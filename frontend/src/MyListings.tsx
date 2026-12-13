import { useEffect, useId, useRef, useState } from "react";
import {
  Check, Clock3, CloudDownload, CloudUpload, Ellipsis, Globe, Link2, ListFilter, Pencil, Plus, ReceiptText, RefreshCw, Share, Wallet, X,
} from "lucide-react";
import type { OfferStatus, SignedOffer } from "hold-and-sold-off-chain";
import { Badge, labels } from "./Icons";
import { dateTime, receiptFragment, shareUrl } from "./links";
import { keepUnlisted, rememberListing, savedSellerOffers } from "./listingPreview";
import { saveUnlistedLink, syncUnlistedLinks } from "./marketplaceClient";
import type { Market } from "./Marketplace";
import {
  amount, CopyOffer, offerLink, OfferLinkField, OfferShare, offerTime, remaining, useListingClock, type SellerItem,
} from "./OfferShare";
import { imageSource } from "./photo";
import { chain, checkWalletFunds, walletReservations } from "./preprod";
import { Alert, Modal, Skeleton, useLinkCopy, type WalletContext } from "./ui";
import { Publish } from "./views";
import { checkIdentity } from "./wallet";

type Filter = "all" | OfferStatus;
const filters: Filter[] = ["all", "available", "reserved", "expired", "sold", "unknown"];

// Public offers are verified by loadMarketplace. Signed links never leave this tab during lookup.
function useSellerItems({ wallet, walletError }: WalletContext, { snapshot, error }: Market, restored: SellerItem[]) {
  const [items, setItems] = useState<SellerItem[]>();
  const [warning, setWarning] = useState("");
  useEffect(() => {
    if (!wallet || (!snapshot && !error)) return;
    const request = new AbortController();
    const { signal } = request;
    async function read() {
      if (!wallet) return;
      await checkIdentity(wallet);
      const publicItems = (snapshot?.listings ?? []).filter(row => row.profile.showListings &&
        row.profile.sellerAddress === wallet.address && row.offer.terms.sellerAddress === wallet.address)
        .map(row => ({ ...row, storefront: row.profile.username }));
      const published = new Set(publicItems.map(item => item.offer.offerId));
      const saved = await savedSellerOffers(wallet, signal).catch(() => undefined);
      signal.throwIfAborted();
      const savedById = new Map(restored.map(entry => [entry.offer.offerId, entry]));
      for (const entry of saved ?? []) {
        const synced = entry.synced || savedById.has(entry.offer.offerId);
        savedById.set(entry.offer.offerId, { ...entry, synced, status: "unknown" });
      }
      const local = [...savedById.values()].filter(entry => !published.has(entry.offer.offerId));
      const states = local.length ? await chain().then(app =>
        app.queryOfferStatuses(local.map(entry => entry.offer), signal)).catch(() => undefined) : undefined;
      signal.throwIfAborted();
      await checkIdentity(wallet);
      if (signal.aborted) return;
      const other: SellerItem[] = local.map((entry, index) =>
        ({ ...entry, ...states?.results[index], status: states?.results[index]?.status ?? "unknown" }));
      setItems([...publicItems, ...other].sort((a: SellerItem, b: SellerItem) =>
        (b.publishedAtMs ?? b.signedAtMs ?? 0) - (a.publishedAtMs ?? a.signedAtMs ?? 0)));
      setWarning(error ? "Marketplace unavailable. Some listings may be missing." :
        !saved ? "This browser could not read your saved links." :
        local.length && !states ? "Some offers could not be checked on Preprod." : "");
    }
    setWarning("");
    void read().catch(failure => {
      if (signal.aborted || walletError(failure)) return;
      setItems(undefined);
      setWarning("Could not verify this wallet. Please reconnect and try again.");
    });
    return () => request.abort();
  }, [wallet, walletError, snapshot, error, restored]);
  return { items, warning };
}

function ListingTime({ item, now }: { item: SellerItem; now: number }) {
  const { status, reservedUntilMs, publishedAtMs, signedAtMs } = item;
  const { expiresAtMs, principalLovelace, feeLovelace } = item.offer.terms;
  const start = publishedAtMs ?? signedAtMs;
  const left = expiresAtMs - now;
  if (status === "sold") return <p className="item-time paid"><Check />Sold · you received {amount(principalLovelace - feeLovelace)} tADA</p>;
  if (status === "reserved") return <p className="item-time"><Clock3 />{reservedUntilMs && reservedUntilMs > now
    ? "Reserved · buyer can pay until " + offerTime(reservedUntilMs, now) : "Reserved · check the reservation"}</p>;
  if (status === "unknown") return <p className="item-time"><Clock3 />
    {left > 0 ? "Link expires in " + remaining(left) : "Link expired " + offerTime(expiresAtMs, now)} · status unverified
  </p>;
  return <div className={"item-timer" + (left <= 10 * 60000 ? " ending" : "")}>
    <p className="item-time"><Clock3 />
      <time dateTime={new Date(expiresAtMs).toISOString()} title={dateTime(expiresAtMs)}>
        {status === "expired" ? "Link expired " + offerTime(expiresAtMs, now) :
          "Open until " + offerTime(expiresAtMs, now) + " · " + remaining(left) + " left"}
      </time>
    </p>
    {status === "available" && start && start < expiresAtMs &&
      <span className="time-track" aria-hidden="true"><span style={{ width: Math.min(100, 100 * left / (expiresAtMs - start)) + "%" }} /></span>}
  </div>;
}

function ReceiptAction({ item, context }: { item: SellerItem; context: WalletContext }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const sold = item.status === "sold";
  async function open() {
    const wallet = context.wallet;
    if (!wallet || controller.current) return;
    const request = new AbortController();
    controller.current = request;
    setBusy(true);
    try {
      const rows = await walletReservations(wallet, request.signal);
      const sale = rows.find(row => row.datum.offerId === item.offer.offerId && row.datum.seller === wallet.address &&
        (sold ? row.state === "released" : row.state === "reserved" || row.state === "refundable"));
      request.signal.throwIfAborted();
      if (sale) location.assign(shareUrl(receiptFragment({ version: 1, network: "preprod", ref: sale.ref,
        closingTxHash: sale.closingTxHash }), "/reservation"));
      else setFailed(true);
    } catch (failure) {
      if (!request.signal.aborted && !context.walletError(failure)) setFailed(true);
    } finally {
      controller.current = null;
      setBusy(false);
    }
  }
  return failed ? <a className="button secondary" href="/reservation">Check purchases &amp; sales</a> :
    <button type="button" className="secondary" disabled={busy} onClick={open}>
      {sold && <ReceiptText />}{busy ? "Checking…" : sold ? "View receipt" : "View reservation"}
    </button>;
}

function ListingCard({ item, now, context, replace, save }: {
  item: SellerItem; now: number; context: WalletContext; replace(offer: SignedOffer): void; save(item: SellerItem): void;
}) {
  const { offer, status, storefront, publishedAtMs, signedAtMs } = item;
  const { title, principalLovelace, reserveDurationMs, expiresAtMs } = offer.terms;
  const [panel, setPanel] = useState<"share" | "options" | "visibility">();
  const heading = useId();
  const link = offerLink(item);
  const copy = useLinkCopy(link);
  const active = status === "available" || (status === "unknown" && expiresAtMs > now);
  const stamp = publishedAtMs ?? signedAtMs;
  const close = () => setPanel(undefined);
  const visibility = storefront ? "Public" : item.previouslyPublic ? "Signed link" : "Unlisted";
  return <li className="owner-card" data-manual={copy.copied === false}>
    <div className="owner-details">
      <img loading="lazy" src={imageSource(offer.image)} alt="" />
      <div className="owner-description">
        <div className="owner-title"><h2><a href={link}>{title}</a></h2><Badge status={status} /></div>
        <span className="listing-visibility" data-public={!!storefront}>
          {storefront ? <Globe /> : <Link2 />}{visibility}<span>{storefront ? " · in marketplace" : item.previouslyPublic ? " · saved in this tab" : " · link only"}</span>
        </span>
        <div className="owner-price"><strong>{amount(principalLovelace)} <span>tADA</span></strong>{reserveDurationMs / 60000} min hold</div>
        <ListingTime item={item} now={now} />
      </div>
      {active && <div className="owner-link"><strong>Offer link</strong><OfferLinkField url={link} copy={copy} /></div>}
    </div>
    <div className="owner-actions">
      {active ? <>
        <CopyOffer copy={copy} />
        <button type="button" className="secondary share-item" aria-label="Share" onClick={() => setPanel("share")}><Share /><span>Share</span></button>
        <button type="button" className="secondary visibility-info" aria-label={"Listing visibility: " + visibility}
          aria-haspopup="dialog" onClick={() => setPanel("visibility")}>
          <i aria-hidden="true" data-public={!!storefront} /><span>{visibility}</span>
        </button>
      </> : status === "sold" || status === "reserved" ? <ReceiptAction item={item} context={context} /> :
        status === "expired" && !storefront && !item.previouslyPublic ?
          <button type="button" className="secondary" onClick={() => replace(offer)}><Pencil />Sign a new link</button> :
          status === "expired" ? <a className="button secondary" href="/profile#renewals"><Pencil />Manage expired listings</a> :
            <a className="button secondary" href={link}>Check availability</a>}
      <small className="owner-stamp">{status === "reserved" ? "Wait for payment before handing over" :
        status === "sold" ? "Payment confirmed on Preprod" : status === "expired" ? "Old link no longer accepts reservations" :
        stamp && <time title={dateTime(stamp)}>{publishedAtMs ? "Published " : "Signed "}{offerTime(stamp, now)}</time>}</small>
      <button type="button" className="secondary owner-more" aria-label={"More options for " + title}
        aria-haspopup="dialog" onClick={() => setPanel("options")}><Ellipsis /></button>
    </div>
    <span className={copy.copied === false ? "manual-copy" : "sr"} role="status">{copy.message}</span>
    {panel === "share" && <OfferShare item={item} dismiss={close} />}
    {(panel === "options" || panel === "visibility") && <Modal className="notice-dialog item-options" titleId={heading} dismiss={close}>
      <div className="form">
        <div className="heading-row"><h2 id={heading}>{panel === "options" ? title : "Listing visibility"}</h2>
          <button type="button" className="quiet" aria-label="Close" onClick={close}><X /></button></div>
        {panel === "options" ? <>
          <a className="button secondary" href={link}>Open listing</a>
          {storefront && <a className="button secondary" href={"/@" + storefront}>View on storefront</a>}
          {!storefront && !item.previouslyPublic && (item.synced ?
            <p className="muted">Saved across devices. Use Sync Unlisted with the same wallet to retrieve this link.</p> :
            <button type="button" className="secondary" onClick={() => { close(); save(item); }}>
              <CloudUpload />Save across devices
            </button>)}
          {status !== "expired" && <button type="button" onClick={() => setPanel("share")}>Share link</button>}
        </> : <>
          <p>{storefront ? "This item is public. You can hide all your marketplace listings in your profile. Existing signed links can still be forwarded." :
            "Anyone with this signed link can forward it. Publishing on Marketplace requires a public profile and a new authorization."}</p>
          <a className="button" href="/profile">{storefront ? "Manage storefront visibility" : "Your profile"}</a>
        </>}
      </div>
    </Modal>}
  </li>;
}

export function MyListings({ context, market }: { context: WalletContext; market: Market }) {
  const { wallet, restoring } = context;
  const [restored, setRestored] = useState<SellerItem[]>([]);
  const { items, warning } = useSellerItems(context, market, restored);
  const [sync, setSync] = useState<"read" | SellerItem>();
  const [working, setWorking] = useState(false);
  const [failure, setFailure] = useState("");
  const request = useRef<AbortController | null>(null);
  const syncTitle = useId();
  const { setPublishing, selectedPreprod } = context;
  useEffect(() => () => {
    if (request.current) {
      request.current.abort();
      setPublishing(false);
    }
  }, [setPublishing]);
  function dismiss() {
    request.current?.abort();
    setFailure("");
    setSync(undefined);
  }
  async function syncLinks() {
    if (!wallet || request.current || !sync) return;
    const controller = new AbortController();
    const { signal } = controller;
    request.current = controller;
    setWorking(true);
    setPublishing(true);
    setFailure("");
    try {
      if (!wallet.api.cip142) await checkWalletFunds(wallet, selectedPreprod);
      signal.throwIfAborted();
      const entries = sync === "read" ? await syncUnlistedLinks(wallet, signal) :
        await saveUnlistedLink(wallet, sync.fragment, signal).then(() => [sync]);
      signal.throwIfAborted();
      let persisted = true;
      for (const { offer, fragment } of entries) {
        rememberListing(offer, wallet, fragment);
        if (!keepUnlisted(wallet, offer, fragment, undefined, true)) persisted = false;
      }
      setRestored(previous => {
        const merged = new Map(previous.map(entry => [entry.offer.offerId, entry]));
        for (const { offer, fragment } of entries) {
          merged.set(offer.offerId, { offer, fragment, synced: true, status: "unknown" });
        }
        return [...merged.values()];
      });
      setFilter("all");
      setSync(undefined);
      context.notify({ title: sync === "read" ? "Unlisted offers synced" : "Link saved",
        message: !persisted ? "This browser couldn’t keep a local copy. Sync again after reconnecting." :
          sync !== "read" ? "Use Sync Unlisted on your other devices to retrieve this link." :
          entries.length ? "Your saved offers are now in My listings." : "There are no Unlisted links saved for this wallet yet." });
    } catch (error) {
      if (!signal.aborted && !context.walletError(error)) {
        setFailure(error instanceof Error && error.message !== "Failed to fetch" ? error.message : "Could not sync links. Try again.");
      }
    } finally {
      request.current = null;
      setWorking(false);
      setPublishing(false);
    }
  }
  const [filter, setFilter] = useState<Filter>("all");
  const [template, setTemplate] = useState<SignedOffer>();
  const now = useListingClock();
  const loading = restoring || Boolean(wallet && !items && !warning);
  const rows = (items ?? []).map(item => item.status === "available" && item.offer.terms.expiresAtMs <= now
    ? { ...item, status: "expired" as const } : item);
  const select = (key: Filter) => rows.filter(item => key === "all" || item.status === key);
  const visible = select(filter);
  const profile = market.snapshot?.profiles.find(entry => entry.sellerAddress === wallet?.address);
  if (template && template.terms.sellerAddress === wallet?.address) {
    return <Publish context={context} market={market} template={template} />;
  }
  return <div className="my-listings">
    <div className="owner-intro">
      <div><h1>My listings</h1>
        {(loading || !!rows.length) && <p className="muted">Your signed offers. Copy a link any time to share it again.</p>}
      </div>
      {wallet && <div className="owner-tools">
        <button className="secondary" type="button" aria-haspopup="dialog" onClick={() => setSync("read")} disabled={working}>
          <CloudDownload />Sync Unlisted
        </button>
        {!!rows.length && <a className="button" href="/sell"><Plus />List an item</a>}
      </div>}
    </div>
    {wallet && sync && <Modal className="notice-dialog" titleId={syncTitle} dismiss={dismiss}>
      <div className="form">
        <h2 id={syncTitle}>{sync === "read" ? "Sync Unlisted" : "Save across devices"}</h2>
        <p>{sync === "read" ? "Sign a read request to load this wallet’s saved Unlisted links, including expired offers, on this browser." :
          "Sign to save the Unlisted link and thumbnail for “" + sync.offer.terms.title + "” privately for your other devices."}</p>
        <small>This data signature won’t publish anything or move funds. Anyone with an offer link can forward it.</small>
        {!wallet.api.cip142 && !selectedPreprod && <Alert>Select Preprod in your wallet and confirm it on this page first.</Alert>}
        {failure && <Alert danger>{failure}</Alert>}
        <div className="buttons">
          <button type="button" className="secondary" onClick={dismiss}>Cancel</button>
          <button type="button" disabled={working || (!wallet.api.cip142 && !selectedPreprod)} onClick={syncLinks}>
            {working ? "Checking wallet…" : sync === "read" ? "Sign to sync" : "Sign to save"}
          </button>
        </div>
      </div>
    </Modal>}
    {warning && <div className="owner-warning"><Alert danger>{warning}
      <button type="button" className="text-link" onClick={market.refreshOffer}><RefreshCw />Try again</button></Alert></div>}
    {loading ? <div className="owner-loading" role="status" aria-label="Loading listings">
      <Skeleton width="26em" height="40px" />
      {[1,2].map(i => <div key={i} className="owner-card"><div className="owner-details">
        <Skeleton height="96px" /><div className="owner-description">
          <Skeleton width="13em" height="1.4em" /><Skeleton width="7em" /><Skeleton width="10em" /><Skeleton width="12em" />
        </div></div><div className="owner-actions"><Skeleton width="14em" height="40px" /></div></div>)}
    </div> : !wallet ? <section className="panel owner-empty">
      <Wallet /><h2>Connect your wallet to see your listings</h2>
      <button type="button" onClick={context.openWallet}>Connect wallet</button>
    </section> : !rows.length ? !warning && <section className="panel owner-empty">
      <ListFilter /><h2>You haven’t listed any items yet.</h2>
      <a className="button" href="/sell"><Plus />List an item</a>
    </section> : <>
      <div className="tabs segmented listing-filters" role="group" aria-label="Listing status">
        {filters.map(key => {
          const count = select(key).length;
          if (key === "unknown" && !count && filter !== key) return null;
          return <button key={key} type="button" aria-pressed={key === filter} onClick={() => setFilter(key)}>
            {key === "all" ? "All" : labels[key]} <span>{count}</span>
          </button>;
        })}
      </div>
      <ul className="owner-items">{visible.map(item =>
        <ListingCard key={item.offer.offerId} item={item} context={context} now={now} save={setSync} replace={offer => {
          setTemplate(offer);
          window.scrollTo({ top: 0 });
        }} />)}</ul>
      {!visible.length && <div className="panel owner-empty">No listings match this filter.</div>}
    </>}
    {wallet && !loading && (!!rows.length || profile) && <p className="owner-note">
      {!!rows.length && <>Public listings appear on Marketplace and your storefront. Unlisted links stay in this browser. On another device, connect the same wallet and choose Sync Unlisted.
        Anyone with a link can forward it. </>}{profile && <a href="/profile#renewals">Manage expired listings</a>}
    </p>}
  </div>;
}
