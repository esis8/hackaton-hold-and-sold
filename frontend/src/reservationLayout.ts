import { useLayoutEffect, useRef } from "react";

const keys = {
  history: "hold-and-sold/preprod/history-layout",
  receipt: "hold-and-sold/preprod/receipt-layout",
};
type View = keyof typeof keys;

// A pending resize can run after disconnect but before React removes the old panel.
let layoutSession: symbol | undefined = Symbol();

export function resetReservationLayouts(connected: boolean) {
  layoutSession = connected ? Symbol() : undefined;
  try {
    for (const key of Object.values(keys)) sessionStorage.removeItem(key);
  } catch {
    // Layout hints are optional when storage is disabled.
  }
}

// Retain only block heights for this tab. Never hydrate the UI with old transaction data.
export function readReservationLayout(view: View): (number | undefined)[][] {
  try {
    const { width, groups } = JSON.parse(sessionStorage.getItem(keys[view]) ?? "{}");
    if (Array.isArray(groups) && groups.length === 2 && groups.every(group =>
      Array.isArray(group) && group.length <= 100 && group.every(h => Number.isFinite(h) && h > 0 && h < 2000)
    )) {
      return width === window.innerWidth ? groups : groups.map(group => group.map(() => undefined));
    }
  } catch {
    // Use the first-visit placeholders.
  }
  return [];
}

export function useReservationLayout<T extends HTMLElement>(view: View, ready: boolean) {
  const panel = useRef<T>(null);
  const session = layoutSession;
  useLayoutEffect(() => {
    const root = panel.current;
    if (!ready || !root || !session) return;
    const sections = Array.from(root.querySelectorAll(":scope > section"));
    const selector = view === "history" ? ".reservation-item" : ":scope > :not(h2)";
    const measure = () => {
      if (session !== layoutSession || root !== panel.current || !root.isConnected || sections.length !== 2) return;
      const groups = sections.map(section =>
        Array.from(section.querySelectorAll(selector)).slice(0, 100).map(el => el.getBoundingClientRect().height));
      try {
        sessionStorage.setItem(keys[view], JSON.stringify({ width: window.innerWidth, groups }));
      } catch {
        // The verified content is usable without these measurements.
      }
    };
    measure();
    const observer = new ResizeObserver(measure);
    for (const section of sections) observer.observe(section);
    return () => observer.disconnect();
  }, [view, ready, session]);
  return panel;
}
