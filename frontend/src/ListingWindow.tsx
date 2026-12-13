import { useEffect, useState } from "react";
import { CalendarClock } from "lucide-react";
import { DEFAULT_UNLISTED_MINUTES, MAX_UNLISTED_MINUTES, PUBLIC_VALIDITY_MS } from "./marketplaceClient";
import { dateTime } from "./links";

const units = { Minutes: 1, Hours: 60, Days: 1440 };
type Unit = keyof typeof units;
export const publicDays = PUBLIC_VALIDITY_MS / 86_400_000;

export function periodLabel(minutes: number) {
  if (minutes % units.Days === 0) return minutes / units.Days + (minutes === units.Days ? " day" : " days");
  if (minutes % units.Hours === 0) return minutes / units.Hours + (minutes === units.Hours ? " hour" : " hours");
  return minutes + (minutes === 1 ? " minute" : " minutes");
}

export function useListingWindow(isPublic: boolean) {
  const [amount, setAmount] = useState(String(DEFAULT_UNLISTED_MINUTES / units.Hours));
  const [unit, setUnit] = useState<Unit>("Hours");
  const minutes = isPublic ? PUBLIC_VALIDITY_MS / 60_000 : Number(amount) * units[unit];
  const valid = isPublic || (/^\d+$/.test(amount) && minutes >= 1 && minutes <= MAX_UNLISTED_MINUTES);
  return { amount, setAmount, unit, setUnit, isPublic, minutes, valid };
}

export function ListingWindow({ value, disabled, signedExpiry }: {
  value: ReturnType<typeof useListingWindow>; disabled: boolean; signedExpiry?: number;
}) {
  const { isPublic, amount, unit, setAmount, setUnit, minutes, valid } = value;
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (signedExpiry) return;
    const update = () => { if (!document.hidden) setNow(Date.now()); };
    update();
    const timer = window.setInterval(update, 30_000);
    document.addEventListener("visibilitychange", update);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", update); };
  }, [signedExpiry]);
  const end = signedExpiry ?? now + minutes * 60_000;
  return <div className="listing-window">
    <label htmlFor="offer-length">Offer validity</label>
    <div className="window-inputs">
      <input id="offer-length" value={isPublic ? publicDays : amount} disabled={disabled || isPublic}
        inputMode="numeric" aria-invalid={!valid} aria-describedby="offer-expiry"
        onChange={event => setAmount(event.target.value)} />
      <select aria-label="Offer validity unit" disabled={disabled || isPublic} value={isPublic ? "Days" : unit}
        onChange={event => setUnit(event.target.value as Unit)}>
        {Object.keys(units).map(name => <option key={name} value={name}>
          {!isPublic && Number(amount) === 1 ? name.slice(0, -1) : name}
        </option>)}
      </select>
    </div>
    <small id="offer-expiry" aria-live="polite">
      {valid ? <><CalendarClock /> <span>{signedExpiry ? "Expires" : "Estimated expiry"} · <time dateTime={new Date(end).toISOString()}>{dateTime(end)}</time></span></>
        : <span role="alert">Enter a whole number from 1 to {Math.floor(MAX_UNLISTED_MINUTES / units[unit]).toLocaleString("en-US")} {unit.toLowerCase()}.</span>}
    </small>
  </div>;
}
