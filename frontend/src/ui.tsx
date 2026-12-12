import { useRef, useState, type ReactNode } from "react";
import { pubKeyAddress, serializeAddressObj } from "@meshsdk/core";
import type { ReservationDatum } from "hold-and-sold-off-chain";
import type { ConnectedWallet } from "./wallet";

export type WalletContext = {
  wallet?: ConnectedWallet;
  selectedPreprod: boolean;
  setPublishing(active: boolean): void;
  openWallet(): void;
  walletError(error: unknown): void;
};

export function Facts({ children }: { children: ReactNode }) {
  return <dl className="facts">{children}</dl>;
}

export function Row({ label, children, strong = false }: { label: string; children: ReactNode; strong?: boolean }) {
  return <div className={strong ? "strong" : undefined}><dt>{label}</dt><dd>{children}</dd></div>;
}

export function PaymentAddresses({ datum, refund }: { datum: ReservationDatum; refund: boolean }) {
  return <>
    <div className="address"><span>{refund ? "Refund address" : "Buyer address"}</span><code>{datum.buyer}</code></div>
    {!refund && <>
      <div className="address"><span>Seller address</span><code>{datum.seller}</code></div>
      <div className="address"><span>Platform fee address</span><code>{serializeAddressObj(pubKeyAddress(datum.platformKeyHash), 0)}</code></div>
    </>}
  </>;
}

export function Alert({ children, danger = false }: { children: ReactNode; danger?: boolean }) {
  return <div className={danger ? "alert danger" : "alert"} role={danger ? "alert" : "status"}>{children}</div>;
}

export function Share({ label, value }: { label: string; value: string }) {
  const control = useRef<HTMLInputElement>(null);
  const [message, setMessage] = useState("");
  return <div className="share">
    <label htmlFor="share-link">{label}</label>
    <div className="inline-control">
      <input ref={control} id="share-link" value={value} readOnly onFocus={(event) => event.currentTarget.select()} />
      <button type="button" className="secondary" onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setMessage("Link copied.");
        } catch {
          control.current?.focus();
          control.current?.select();
          setMessage("Use your browser’s copy command.");
        }
      }}>Copy link</button>
    </div>
    {message && <small role="status">{message}</small>}
  </div>;
}
