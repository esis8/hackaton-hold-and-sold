import { Check, Copy, Info, LockKeyhole, Plus, Share, Timer, TriangleAlert } from "lucide-react";
import { useEffect, useState } from "react";
import type { OfferStatus } from "hold-and-sold-off-chain";

export const labels: Record<OfferStatus, string> = {
  available: "Available", reserved: "Reserved", sold: "Sold", expired: "Expired", unknown: "Unverified",
};

export function Badge({ status }: { status: OfferStatus }) {
  const Icon = { available: Plus, reserved: LockKeyhole, sold: Check, expired: Timer, unknown: TriangleAlert }[status];
  return <span className={"badge " + status}><Icon />{labels[status]}</span>;
}

export function CopyButton({ value, label, share = false, iconOnly = false }: { value: string; label: string; share?: boolean; iconOnly?: boolean }) {
  const [result, setResult] = useState("");
  useEffect(() => {
    if (!iconOnly || result !== "Copied") return;
    const timer = window.setTimeout(() => setResult(""), 2000);
    return () => window.clearTimeout(timer);
  }, [iconOnly, result]);
  async function copy() {
    setResult("");
    try {
      if (share && navigator.share) {
        await navigator.share({ url: value });
        return;
      }
      await navigator.clipboard.writeText(value);
      setResult("Copied");
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") return;
      setResult("manual");
    }
  }
  return <>
    <button className={"secondary copy " + (share ? "share-profile" : "")} type="button" onClick={() => void copy()}
      aria-label={result === "Copied" ? result : label}>
      {result === "Copied" ? <Check /> : share ? <Share /> : <Copy />}
      {!iconOnly && (result === "Copied" ? result : (share || label === "Copy") && label)}
    </button>
    {result === "manual" && <input aria-label={label + " manually"} readOnly value={value} onFocus={event => event.target.select()} />}
  </>;
}

export function Empty({ title, children }: { title: string; children: React.ReactNode }) {
  return <section className="panel empty"><Info /><h2>{title}</h2>{children}</section>;
}
