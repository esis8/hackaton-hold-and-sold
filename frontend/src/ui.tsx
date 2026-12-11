import { useRef, useState, type ReactNode } from "react";
import type { ConnectedWallet } from "./wallet";

export type WalletContext = {
  wallet?: ConnectedWallet;
  selectedPreprod: boolean;
  openWallet(): void;
  walletError(error: unknown): void;
};

export function Facts({ children }: { children: ReactNode }) {
  return <dl className="facts">{children}</dl>;
}

export function Row({ label, children, strong = false }: { label: string; children: ReactNode; strong?: boolean }) {
  return <div className={strong ? "strong" : undefined}><dt>{label}</dt><dd>{children}</dd></div>;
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
          setMessage("Enlace copiado.");
        } catch {
          control.current?.focus();
          control.current?.select();
          setMessage("Usá el comando de copiar del navegador.");
        }
      }}>Copiar enlace</button>
    </div>
    {message && <small role="status">{message}</small>}
  </div>;
}
