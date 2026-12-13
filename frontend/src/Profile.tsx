import { Renewals } from "./Renewals";
import { publicOfferPath } from "./links";
import { useEffect, useRef, useState } from "react";
import { FormNotice, requiredField, ValidatedForm } from "./FormFeedback";
import { Check, Info, PackageOpen, Pencil, X } from "lucide-react";
import { Avatar, CatalogFeedback, type Market } from "./Marketplace";
import { CopyButton, Empty } from "./Icons";
import { savePublicProfile, usernameAvailable, type MarketListing, type PublicProfile, type PublicProfileInput } from "./marketplaceClient";
import { checkWalletFunds } from "./preprod";
import { preparePhoto, photoInfo, imageSource } from "./photo";
import { Alert, Modal, Skeleton, Switch, SwitchHint, type WalletContext } from "./ui";

const usernameFormat = /^[a-z0-9][a-z0-9._-]{1,28}[a-z0-9]$/;

function ProfileHeading({ title }: { title?: string }) {
  return <div className="intro"><h1>{title ?? <Skeleton width="12em" height="1.2em" />}</h1>
    <p>Buyers can find all your listings in one place. Your wallet signs the profile to confirm you control its address.</p>
  </div>;
}

export function Profile({ context, market }: { context: WalletContext; market: Market }) {
  const { wallet } = context;
  const { snapshot, error, retry } = market;
  if (context.restoring || (wallet && !snapshot && !error)) return <div aria-busy="true">
    <span className="sr" role="status">Loading your public profile…</span>
    <ProfileHeading />
    <div className="columns profile-columns">
      <div className="panel form">
        <div className="profile-photo"><span className="avatar"><Skeleton height="100%" /></span>
          <Skeleton width="45%" height="3em" /></div>
        {["Display name", "Username", "Area", "About you"].map(label => <div key={label}>
          <Skeleton width="7em" height="24px" /><Skeleton height={label === "About you" ? "90px" : "48px"} />
          {label === "Username" && <Skeleton width="60%" />}
        </div>)}
        <Skeleton height="64px" /><Skeleton height="64px" /><Skeleton height="50px" />
      </div>
      <aside className="preview"><h2>How buyers see it</h2>
        <div className="panel">
          <div className="profile-photo"><span className="avatar"><Skeleton height="100%" /></span><Skeleton width="50%" height="2em" /></div>
          <Skeleton height="100px" /><Skeleton width="65%" />
        </div>
      </aside>
    </div>
  </div>;
  if (!wallet) return <Empty title="Your public profile">
    <p>Connect a Preprod wallet to create or edit your profile. You can still sell by unlisted link without a profile.</p>
    <button type="button" onClick={context.openWallet}>Connect to manage profile</button>
  </Empty>;
  if (!snapshot) return <CatalogFeedback error={error} retry={retry} />;
  const profile = snapshot.profiles.find(p => p.sellerAddress === wallet.address);
  const items = snapshot.listings.filter(row => row.profile.sellerAddress === wallet.address);
  return <Editor key={wallet.address} context={context} profile={profile} items={items} refresh={retry}/>;
}

function Editor({ context, profile, items, refresh }: {
  refresh(): void;
  context: WalletContext; profile?: PublicProfile; items: MarketListing[];
}) {
  const wallet = context.wallet!;
  const [draft, setDraft] = useState<PublicProfileInput>(profile ?? {username:"", displayName:"", showListings:true});
  const [saved, setSaved] = useState<PublicProfile>();
  const original = saved ?? profile;
  const [done, setDone] = useState(false);
  const [error, setError] = useState("");
  const [working, setWorking] = useState(false);
  const [processing, setProcessing] = useState(false);
  const [photoDetails, setPhotoDetails] = useState("");
  const reader = useRef<AbortController | null>(null);
  const upload = useRef<AbortController | null>(null);
  useEffect(() => () => { reader.current?.abort(); upload.current?.abort(); }, []);
  const [check, setCheck] = useState({name:"", state:""});
  const [attempt, retry] = useState(0);
  const [confirming, setConfirming] = useState(false);
  const lock = useRef(false);
  const picker = useRef<HTMLInputElement>(null);
  const { username, displayName, area = "", bio = "", photo, showListings } = draft;
  const valid = usernameFormat.test(username);
  const status = !valid ? "" : username === original?.username ? "Yours" : check.name === username ? check.state : "Checking…";
  const ready = status === "Available" || status === "Yours";
  const link = "/@" + username;
  function update(input: Partial<PublicProfileInput>) {
    setDone(false);
    setError("");
    setDraft(current => ({...current, ...input}));
  }
  useEffect(() => {
    if (!valid || username === original?.username) return;
    const request = new AbortController();
    const checkName = () => {
      if (document.hidden || request.signal.aborted) return;
      document.removeEventListener("visibilitychange", checkName);
      void usernameAvailable(username,request.signal).then(ok => {
        if (!request.signal.aborted) setCheck({name:username, state:ok ? "Available" : "Taken"});
      }).catch(() => {
        if (!request.signal.aborted) setCheck({name:username, state:"Check failed"});
      });
    };
    const timer = window.setTimeout(() => {
      if (document.hidden) document.addEventListener("visibilitychange", checkName);
      else checkName();
    }, 350);
    return () => { document.removeEventListener("visibilitychange", checkName); window.clearTimeout(timer); request.abort(); };
  }, [username, valid, original?.username, attempt]);

  async function save() {
    if (lock.current || !ready || processing) return;
    lock.current = true;
    const request = new AbortController();
    upload.current = request;
    setWorking(true);
    context.setPublishing(true);
    setError("");
    setDone(false);
    try {
      if (!wallet.api.cip142) await checkWalletFunds(wallet, context.selectedPreprod);
      const result = await savePublicProfile(wallet, draft, request.signal);
      request.signal.throwIfAborted();
      setSaved(result);
      setDraft(result);
      setPhotoDetails("");
      setDone(true);
      context.notify({
        title: "Public profile", message: "Profile published.",
        action: { label: "View profile", href: "/@" + result.username },
      });
      refresh();
    } catch (failure) {
      if (context.walletError(failure)) return;
      context.notify({
        title: "Public profile", danger: true,
        message: request.signal.aborted ? "Request canceled. Check your public profile before trying again." :
          failure instanceof Error ? failure.message : "Profile signature was not completed. Review your wallet and try again.",
      });
    } finally {
      setConfirming(false);
      context.setPublishing(false);
      setWorking(false);
      lock.current = false;
      upload.current = null;
    }
  }
  function submit() {
    if (ready && !processing && !working && !done) setConfirming(true);
  }
  const visible = showListings ? items.filter(row => row.status === "available" || row.status === "reserved") : [];
  const action = original ? "Sign and update profile" : "Sign and publish profile";
  return <>
    <ProfileHeading title={original ? "Edit your public profile" : "Create your public profile"} />
    {original && <Renewals context={context} profile={original} items={items} disabled={working || confirming} refresh={refresh} />}
    <div className="columns profile-columns">
      <ValidatedForm className="panel form" submit={submit}>
        <fieldset disabled={working}>
          <div className="profile-photo"><Avatar profile={{...draft, sellerAddress:wallet.address}}/><div>
            <strong>Profile photo</strong><small>Optional · square crop up to 384 px and 40 KiB</small>
            <input type="file" accept="image/jpeg,image/png,image/webp" ref={picker} hidden aria-label="Profile photo"
              onChange={async event=>{
                const file = event.target.files?.[0];
                if (!file) return;
                event.target.value = "";
                const request = new AbortController();
                reader.current = request;
                setProcessing(true);
                try {
                  const result = await preparePhoto(file, "avatar", request.signal);
                  if (!request.signal.aborted) {
                    setPhotoDetails(photoInfo(result.photo));
                    update({ photo:result.photo, photoRef:undefined });
                  }
                } catch (failure) {
                  if (!request.signal.aborted) setError(failure instanceof Error ? failure.message : "Choose another photo.");
                } finally {
                  if (reader.current === request) setProcessing(false);
                }
              }}/>
            <button className="text-link" type="button" onClick={()=>picker.current?.click()} disabled={processing}>
              {processing ? "Processing…" : photo || draft.photoRef ? "Change photo" : "Upload photo"}</button>
            {processing && <button type="button" className="text-link" onClick={()=>reader.current?.abort()}>Cancel</button>}
            {(photo || draft.photoRef) && <button type="button" disabled={processing} className="text-link"
              onClick={()=>{ update({photo:undefined, photoRef:undefined}); setPhotoDetails(""); }}>Remove</button>}
            {photoDetails && <small>{photoDetails} · Preview only until you sign.</small>}
          </div></div>
          <label>Display name<input autoComplete="nickname" maxLength={60} {...requiredField("Enter a display name.")} value={displayName} onChange={e=>update({displayName:e.target.value})}/></label>
          <div><label htmlFor="username">Username</label>
            <div className={"handle " + (ready ? "valid" : "")}><span>@</span>
              <input id="username" {...requiredField("Choose a username.")} autoCapitalize="none" autoComplete="off" spellCheck={false} aria-describedby="handle-help"
                value={username} maxLength={30} onChange={e=>update({username:e.target.value.trim().replace(/^@/, "").toLowerCase()})} />
              <span role="status">{ready && <Check />}{status}</span>
            </div>
            <small id="handle-help">{!valid ? "Use 3–30 letters, numbers, dots, underscores or hyphens. Start and end with a letter or number." :
              status === "Taken" ? "Choose a different username." : location.host + link}</small>
            {status === "Check failed" && <button type="button" className="text-link" onClick={()=>retry(n=>n+1)}>Check again</button>}
          </div>
          <label>Area <span className="muted">(optional)</span><input maxLength={80} value={area} onChange={e=>update({area:e.target.value})}/></label>
          <div><div className="heading-row"><label htmlFor="bio">About you</label><small>{bio.length} / 160</small></div>
            <textarea id="bio" maxLength={160} rows={3} value={bio} onChange={e=>update({bio:e.target.value})} />
          </div>
          <Switch checked={showListings} onChange={checked => update({ showListings: checked })}>
            Show my listings in the marketplace
            <SwitchHint checked={showListings}
              on="Only offers you choose to publish appear on your profile and in search."
              off="Your profile stays public. Listings will be hidden until you turn this back on." />
          </Switch>
          <div className="notice"><Info /><span>Linked to <code>{wallet.address.slice(0,14)}…{wallet.address.slice(-5)}</code>.
            Your address and profile will be public. Don’t add phone numbers or your home address.</span></div>
          <button type="submit" disabled={!ready || processing || !displayName.trim() || done}><Pencil />{working ? "Waiting for wallet…" : action}</button>
        </fieldset>
        {error && <FormNotice message={error} dismiss={() => setError("")} />}
        {original && <div className="buttons"><a className="text-link" href={"/@" + original.username}>Open storefront</a>
          <CopyButton label="Share profile" share value={location.origin + "/@" + original.username}/></div>}
      </ValidatedForm>
      <aside className="preview"><h2>How buyers see it</h2>
        <div className="panel">
          <div className="profile-photo"><Avatar profile={{...draft, sellerAddress:wallet.address}}/><div><h3>{displayName || "Your name"}</h3>
            <span className="muted">@{username || "username"}{area && " · " + area}</span></div></div>
          {bio && <p>{bio}</p>}
          <div className="preview-items">{visible.slice(0,3).map(({offer})=>
            <a key={offer.offerId} href={publicOfferPath(offer.offerId)}>{offer.image && <img src={imageSource(offer.image)} alt={offer.terms.title}/>}</a>)}
            {!visible.length && <PackageOpen />}</div>
          <small>{!showListings ? "Your listings are hidden." : visible.length ? visible.length + (visible.length === 1 ? " active listing" : " active listings") :
            "Your public listings will appear here."}</small>
        </div>
      </aside>
    </div>
    {confirming && <Modal className="confirmation" titleId="confirm-profile-title" dismiss={() => {
      if (!working) setConfirming(false);
    }}>
      <div className="form"><div className="heading-row"><h2 id="confirm-profile-title">Confirm public profile</h2>
        {!working && <button type="button" className="quiet" aria-label="Close" onClick={() => setConfirming(false)}><X /></button>}</div>
        <p>Publish {displayName.trim()} as @{username} with this wallet address?</p><code>{wallet.address}</code>
        <p>{showListings ? "Previously published listings will be visible." : "All listings will be hidden."} {photo && "Your optimized photo will be uploaded. "}Your profile remains public. This data signature does not move funds.</p>
        {working ? <>
          <Alert>Waiting for wallet…</Alert>
          <button type="button" className="secondary" onClick={() => upload.current?.abort()}>Cancel request</button>
        </> : <div className="buttons">
          <button type="button" className="secondary" onClick={() => setConfirming(false)}>Cancel</button>
          <button type="button" onClick={() => void save()}>Confirm and sign</button>
        </div>}
      </div>
    </Modal>}
  </>;
}
