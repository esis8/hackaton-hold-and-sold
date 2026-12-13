import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { AlertCircle, LoaderCircle, X } from "lucide-react";

type Problem = { field: HTMLElement; message: string };
export type Warn = (selector: string, message: string) => void;

export function requiredField(message: string) {
  return { "aria-required": true, "data-required": message } as const;
}

function FieldHint({ problem }: { problem: Problem }) {
  const { field, message } = problem;
  const id = useId();
  const hint = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const bubble = hint.current!;
    const description = field.getAttribute("aria-describedby");
    field.setAttribute("aria-invalid", "true");
    field.setAttribute("aria-describedby", [description, id].filter(Boolean).join(" "));
    field.focus({ preventScroll: true });
    const bounds = field.getBoundingClientRect();
    const dialog = field.closest("dialog")?.getBoundingClientRect();
    const viewport = window.visualViewport;
    if (bounds.top < (dialog?.top ?? 0) + 86 || bounds.bottom > (dialog?.bottom ?? window.innerHeight) - 88) {
      field.scrollIntoView({ block: "center", inline: "nearest" });
    }

    function place() {
      const rect = field.getBoundingClientRect();
      const top = viewport?.offsetTop ?? 0;
      const bottom = top + (viewport?.height ?? window.innerHeight);
      const mobile = window.innerWidth < 700;
      const floor = bottom - (mobile ? 82 : 10);
      const ceiling = top + (mobile ? 85 : 10);
      // Prefer the space beside the label, keeping the next field readable.
      const label = field instanceof HTMLInputElement || field instanceof HTMLSelectElement ? field.labels?.[0] : null;
      const labelRight = label?.getBoundingClientRect().right ?? rect.left;
      const fitsBesideLabel = rect.right - bubble.offsetWidth > labelRight + 6;
      const above = rect.top - bubble.offsetHeight - 9 >= ceiling &&
        (fitsBesideLabel || rect.bottom + bubble.offsetHeight + 9 > floor);
      const left = Math.max(12, Math.min(rect.right - bubble.offsetWidth, document.documentElement.clientWidth - bubble.offsetWidth - 12));
      const anchor = rect.right - Math.min(rect.width / 2, 26);
      bubble.dataset.side = above ? "above" : "below";
      bubble.style.visibility = rect.bottom < ceiling || rect.top > floor ? "hidden" : "visible";
      bubble.style.left = left + "px";
      bubble.style.top = (above ? rect.top - bubble.offsetHeight - 9 : rect.bottom + 9) + "px";
      bubble.style.setProperty("--tip", Math.min(bubble.offsetWidth - 18, Math.max(18, anchor - left)) + "px");
    }

    place();
    const observer = new ResizeObserver(place);
    observer.observe(field);
    observer.observe(bubble);
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    viewport?.addEventListener("resize", place);
    viewport?.addEventListener("scroll", place);
    return () => {
      observer.disconnect();
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
      viewport?.removeEventListener("resize", place);
      viewport?.removeEventListener("scroll", place);
      field.removeAttribute("aria-invalid");
      if (description) field.setAttribute("aria-describedby", description);
      else field.removeAttribute("aria-describedby");
    };
  }, [problem, field, id]);

  return <div className="field-hint" id={id} role="alert" ref={hint}>
    <AlertCircle aria-hidden="true" /><span>{message}</span>
  </div>;
}

export function ValidatedForm({ children, className, submit }: {
  children: ReactNode; className: string; submit(warn: Warn): void;
}) {
  const [problem, setProblem] = useState<Problem>();
  return <form className={className} noValidate onSubmit={event => {
    event.preventDefault();
    const form = event.currentTarget;
    const empty = Array.from(form.querySelectorAll<HTMLInputElement | HTMLSelectElement>("[data-required]:enabled"))
      .find(control => !control.value.trim());
    if (empty) {
      setProblem({ field: empty, message: empty.dataset.required! });
      return;
    }
    setProblem(undefined);
    submit((selector, message) => {
      const field = form.querySelector<HTMLElement>(selector);
      if (field) setProblem({ field, message });
    });
  }} onInput={() => setProblem(undefined)}
    onBlur={event => { if (event.target === problem?.field) setProblem(undefined); }}
    onKeyDown={event => {
      if (problem && event.key === "Escape") {
        event.preventDefault();
        setProblem(undefined);
      }
    }}>
    {children}
    {problem && <FieldHint problem={problem} />}
  </form>;
}

// Render in the current form so feedback stays inside an open modal's focus and accessibility scope.
export function FormNotice({ message, pending, dismiss, children }: {
  message: string; pending?: boolean; dismiss?: () => void; children?: ReactNode;
}) {
  const [paused, setPaused] = useState(false);
  const notice = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const panel = notice.current!;
    const scope = panel.closest(".columns") ?? panel.closest("form");
    if (!scope) return;
    const controls = Array.from(scope.querySelectorAll("button[type=submit], .photo-action button, .summary .zoom"));
    function place() {
      const box = panel.getBoundingClientRect();
      const bottom = window.innerHeight - parseFloat(getComputedStyle(panel).bottom);
      // Start at the CSS inset each time. Clearing one control can bring the notice over another.
      let edge = bottom;
      const buttons = controls.map(control => control.getBoundingClientRect()).sort((a, b) => b.top - a.top);
      const gap = 4; // Keep the entrance animation and focus outlines clear of the controls.
      for (const button of buttons) {
        if (button.right > box.left - gap && button.left < box.right + gap &&
            button.bottom > edge - box.height - gap && button.top < edge + gap) {
          edge = button.top - 12;
        }
      }
      panel.style.marginBottom = (bottom - edge) + "px";
    }
    place();
    const observer = new ResizeObserver(place);
    observer.observe(panel);
    observer.observe(scope);
    controls.forEach(control => observer.observe(control));
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    return () => {
      observer.disconnect();
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
      panel.style.marginBottom = "";
    };
  }, [message]);
  useEffect(() => {
    if (!dismiss || paused) return;
    const timer = window.setTimeout(dismiss, 8500);
    return () => window.clearTimeout(timer);
  }, [dismiss, paused]);
  return <div ref={notice} className={"form-notice" + (pending ? "" : " danger")} role={pending ? "status" : "alert"}
    onMouseEnter={() => setPaused(true)} onMouseLeave={() => setPaused(false)}
    onFocus={() => setPaused(true)} onBlur={() => setPaused(false)}>
    {pending ? <LoaderCircle aria-hidden="true" /> : <AlertCircle aria-hidden="true" />}
    <div>{message}{children}</div>
    {dismiss && <button type="button" className="quiet" aria-label="Dismiss message" onClick={dismiss}><X /></button>}
  </div>;
}
