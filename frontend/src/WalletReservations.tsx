import { useEffect, useState } from "react";
import type { WalletReservation } from "hold-and-sold-off-chain";
import { dateTime, receiptFragment, tada } from "./links";
import { readReservationLayout, useReservationLayout } from "./reservationLayout";
import { listingPreview } from "./listingPreview";
import { walletReservations } from "./preprod";
import { humanError, statuses } from "./status";
import { Alert, Skeleton, type WalletContext } from "./ui";
import type { ConnectedWallet } from "./wallet";

type Props = {
  wallet: ConnectedWallet;
  disabled: boolean;
  open(fragment: string): void;
  walletError: WalletContext["walletError"];
};

function LoadingRows({ heights = [undefined] }: { heights?: (number | undefined)[] }) {
  if (!heights.length) return <Skeleton width="15em" height="1.45em" />;
  return <ul aria-hidden="true">{heights.map((height, index) =>
    <li className="reservation-item waiting-item" key={index} style={{ height }}>
      <span className="item-placeholder"><Skeleton height="100%" /></span>
      <div className="item-summary">
        <Skeleton width="14em" height="1.15em" />
        <Skeleton width="10em" /><Skeleton width="12em" />
      </div>
      <div className="item-amount"><Skeleton width="5em" /><Skeleton width="8em" height="24px" /></div>
      <span className="waiting-action"><Skeleton height="44px" /></span>
    </li>
  )}</ul>;
}

function ReservationRow({ row, purchase, disabled, open, wallet }: Pick<Props, "disabled" | "open" | "wallet"> & {
  row: WalletReservation; purchase: boolean;
}) {
  const { datum, state, ref, closingTxHash } = row;
  const preview = listingPreview(datum.offerId, wallet);
  const other = purchase ? datum.seller : datum.buyer;
  const receipt = receiptFragment({ version: 1, network: "preprod", ref, closingTxHash });
  const status = statuses[state];
  return <li className="reservation-item">
    {preview ? <img src={preview.photo} alt="" /> : <span className="item-placeholder" aria-hidden="true"><img src="/mark.svg" alt="" /></span>}
    <div className="item-summary">
      <strong>{preview?.title ?? ("Reservation " + ref.slice(0, 10) + "…" + ref.slice(-7))}</strong>
      {!preview && <small>Photo and title not saved in this profile</small>}
      <small>{dateTime(row.createdAtMs)}</small>
      <small title={other}>{purchase ? "Seller" : "Buyer"} · {other.slice(0, 14)}…{other.slice(-9)}</small>
    </div>
    <div className="item-amount">
      <strong>{tada(datum.principalLovelace)}</strong>
      <span className={"tag " + status.tone}>{status.label}</span>
    </div>
    <button type="button" className="secondary" disabled={disabled} onClick={() => open(receipt)}>View receipt</button>
  </li>;
}

export function WalletReservations({ wallet, disabled, open, walletError }: Omit<Props, "wallet"> & { wallet?: ConnectedWallet }) {
  const [list, setList] = useState<WalletReservation[]>();
  const [attempt, retry] = useState(0);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!wallet) return;
    const request = new AbortController();
    const { signal } = request;
    setError("");
    setList(undefined);
    void walletReservations(wallet, signal).then((result) => {
      if (!signal.aborted) setList(result);
    }).catch((failure: unknown) => {
      if (signal.aborted) return;
      if (walletError(failure)) return;
      setError(humanError(failure, "Could not load all reservations. Check your connection and refresh."));
    });
    return () => request.abort();
  }, [wallet, attempt, walletError]);

  const loading = !list && !error;
  const panel = useReservationLayout<HTMLElement>("history", Boolean(wallet && list));
  const groups = loading ? readReservationLayout("history") : [];
  return <section ref={panel} className="panel lookup wallet-history" aria-label="Your reservations">
    <div className="heading-row">
      <h2>Your reservations</h2>
      <button type="button" className="secondary" disabled={loading || disabled}
        onClick={() => retry(n => n + 1)}>Refresh history</button>
    </div>
    {loading && <span role="status" className="sr">Checking purchases and sales on Preprod…</span>}
    {error && <Alert danger>{error}</Alert>}
    {!error && (["buyer", "seller"] as const).map((role, index) => {
      const purchase = role === "buyer";
      const label = purchase ? "Purchases" : "Sales";
      const items = list?.filter(row => row.role === role || row.role === "both");
      return <section key={role} aria-label={label} aria-busy={loading}>
        <h3>{label} <span>{items ? items.length.toLocaleString("en-US") : <Skeleton width="1ch" />}</span></h3>
        {!items || !wallet ? <LoadingRows heights={groups[index]} /> : items.length ? <ul>{items.map(row =>
          <ReservationRow wallet={wallet} key={row.ref} row={row} purchase={purchase} disabled={disabled} open={open} />)}
        </ul> : <p className="muted">No {label.toLowerCase()} for this wallet.</p>}
      </section>;
    })}
  </section>;
}
