"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { useFormStatus } from "react-dom";

export function SubmitButton({
  children,
  className = "btn btn-primary",
  pendingLabel,
  confirm,
}: {
  children: React.ReactNode;
  className?: string;
  pendingLabel?: string;
  /** Ask before submitting (used for destructive actions). */
  confirm?: string;
}) {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      className={className}
      disabled={pending}
      onClick={(event) => {
        if (confirm && !window.confirm(confirm)) event.preventDefault();
      }}
    >
      {pending && pendingLabel ? pendingLabel : children}
    </button>
  );
}

/** Renders a timestamp in the viewer's own time zone (after hydration, to avoid a server/client mismatch). */
export function LocalTime({ iso, style = "full" }: { iso: string | null; style?: "full" | "time" | "date" }) {
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    if (!iso) return;
    const date = new Date(iso);
    const options: Intl.DateTimeFormatOptions =
      style === "time"
        ? { hour: "numeric", minute: "2-digit" }
        : style === "date"
          ? { month: "short", day: "numeric", year: "numeric" }
          : { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" };
    setText(new Intl.DateTimeFormat(undefined, options).format(date));
  }, [iso, style]);

  if (!iso) return <span className="text-muted">Not scheduled</span>;
  return (
    <time dateTime={iso} suppressHydrationWarning>
      {text ?? "…"}
    </time>
  );
}

export function CopyField({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div>
      <span className="label">{label}</span>
      <div className="flex gap-2">
        <input className="input font-mono text-xs" readOnly value={value} onFocus={(event) => event.target.select()} />
        <button
          type="button"
          className="btn shrink-0"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(value);
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            } catch {
              // Clipboard access can be blocked. The field is selectable as a fallback.
            }
          }}
        >
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
    </div>
  );
}

/** Re-fetches the current page on an interval, for screens that show publishing progress. */
export function AutoRefresh({ active, seconds = 5 }: { active: boolean; seconds?: number }) {
  const router = useRouter();
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => router.refresh(), seconds * 1000);
    return () => clearInterval(timer);
  }, [active, seconds, router]);
  return null;
}
