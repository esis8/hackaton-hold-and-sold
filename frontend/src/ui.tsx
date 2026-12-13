import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { pubKeyAddress, serializeAddressObj } from "@meshsdk/core";
import type { ReservationDatum } from "hold-and-sold-off-chain";
import type { ConnectedWallet } from "./wallet";

export type Notice = {
  title: string;
  message: string;
  danger?: boolean;
  action?: { label: string; href: string };
};

export type WalletContext = {
  notify(notice: Notice): void;
  wallet?: ConnectedWallet;
  restoring: boolean;
  selectedPreprod: boolean;
  setPublishing(active: boolean): void;
  openWallet(): void;
  walletError(error: unknown): boolean;
};

export function Skeleton({ width = "100%", height = "1em" }: { width?: string; height?: string }) {
  return <span className="skeleton" aria-hidden="true" style={{ width, height }} />;
}

export function Switch({ checked, onChange, disabled, children }: {
  checked: boolean; onChange(value: boolean): void; disabled?: boolean; children: ReactNode;
}) {
  return <label className="toggle">
    <span>{children}</span>
    <input type="checkbox" role="switch" checked={checked} disabled={disabled}
      onChange={event => onChange(event.target.checked)} />
  </label>;
}

// Both explanations size the same grid cell, even when only one is visible.
export function SwitchHint({ checked, on, off }: { checked: boolean; on: string; off: string }) {
  return <small className="switch-hint">
    <span aria-hidden={!checked}>{on}</span>
    <span aria-hidden={checked}>{off}</span>
  </small>;
}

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

export function Modal({ className, titleId, descriptionId, dismiss, children }: {
  className: string;
  titleId: string;
  descriptionId?: string;
  dismiss(): void;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const panel = dialog.current!;
    panel.showModal();
    return () => panel.close();
  }, []);

  return <dialog ref={dialog} className={className} aria-labelledby={titleId} aria-describedby={descriptionId}
    onCancel={event => {
      if (event.target !== event.currentTarget) return;
      event.preventDefault();
      dismiss();
    }}
    onClick={event => { if (event.target === event.currentTarget) dismiss(); }}>
    {children}
  </dialog>;
}

export function NoticeDialog({ notice, dismiss, children }: {
  notice: Notice;
  dismiss(): void;
  children?: ReactNode;
}) {
  const { title, message, danger, action } = notice;
  const titleId = useId();
  const descriptionId = useId();
  return <Modal className="notice-dialog" titleId={titleId} descriptionId={descriptionId} dismiss={dismiss}>
    <div className="form">
      <h2 id={titleId}>{title}</h2>
      <Alert danger={danger}><span id={descriptionId}>{message}</span></Alert>
      <div className="buttons">
        <button type="button" className={action || children ? "secondary" : undefined} onClick={dismiss}>Close</button>
        {action && <a className="button" href={action.href}>{action.label}</a>}
        {children}
      </div>
    </div>
  </Modal>;
}

export function useLinkCopy(value: string) {
  const [result, setResult] = useState<{ value: string; copied: boolean }>();
  const input = useRef<HTMLInputElement>(null);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setResult({ value, copied: true });
    } catch {
      setResult({ value, copied: false });
    }
  }
  const copied = result?.value === value ? result.copied : undefined;
  useLayoutEffect(() => {
    if (copied === false) {
      input.current?.focus();
      input.current?.select();
    }
  }, [copied, result]);
  useEffect(() => {
    if (!copied) return;
    const timeout = window.setTimeout(() => setResult(undefined), 2000);
    return () => window.clearTimeout(timeout);
  }, [copied, result]);
  const message = copied === undefined ? "" : copied ? "Link copied." : "Use your browser’s copy command.";
  return { input, copy, copied, message };
}

export function Share({ label, value, id = "share-link" }: { label: string; value: string; id?: string }) {
  const { input, copy, copied, message } = useLinkCopy(value);
  return <div className="share">
    <label htmlFor={id}>{label}</label>
    <div className="inline-control">
      <input ref={input} id={id} value={value} readOnly onFocus={(event) => event.currentTarget.select()} />
      <button type="button" className="secondary" data-copied={!!copied} onClick={copy}>
        {copied ? "Link copied" : "Copy link"}
      </button>
    </div>
    <span className={copied === false ? "manual-copy" : "sr"} role="status">{message}</span>
  </div>;
}
