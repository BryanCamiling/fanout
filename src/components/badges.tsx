import { PROVIDERS, type ProviderId } from "@/lib/providers/rules";
import type { ChannelStatus, PostStatus, TargetStatus } from "@/lib/types";

// Text tags instead of brand logos: readable, and no trademark artwork to ship.
const PROVIDER_TONES: Record<ProviderId, string> = {
  facebook: "bg-[#e3ebf7] text-[#1f4b8f]",
  instagram: "bg-[#f8e3ee] text-[#9c1f5c]",
  linkedin: "bg-[#e0eef5] text-[#0f5878]",
  x: "bg-[#e7e5e0] text-[#1c1a17]",
  tiktok: "bg-[#e0f3f1] text-[#0b5d57]",
  youtube: "bg-[#f9e2df] text-[#a3271f]",
};

export function ProviderTag({ provider, withLabel = false }: { provider: ProviderId; withLabel?: boolean }) {
  const info = PROVIDERS[provider];
  return (
    <span
      className={`inline-flex items-center rounded px-1.5 py-0.5 font-mono text-[11px] font-semibold ${PROVIDER_TONES[provider]}`}
      title={info.label}
    >
      {withLabel ? info.label : info.tag}
    </span>
  );
}

const STATUS_TONES: Record<string, string> = {
  draft: "border-line text-muted",
  scheduled: "border-ink/30 text-ink",
  pending: "border-ink/30 text-ink",
  publishing: "border-warn/40 text-warn",
  published: "border-ok/40 text-ok",
  active: "border-ok/40 text-ok",
  partial: "border-warn/40 text-warn",
  needs_reauth: "border-warn/40 text-warn",
  failed: "border-bad/40 text-bad",
  cancelled: "border-line text-muted",
  disabled: "border-line text-muted",
};

const STATUS_LABELS: Record<string, string> = {
  partial: "partly published",
  needs_reauth: "reconnect needed",
  disabled: "disconnected",
  pending: "queued",
};

export function StatusBadge({ status }: { status: PostStatus | TargetStatus | ChannelStatus }) {
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2 py-0.5 font-mono text-[11px] ${STATUS_TONES[status] ?? "border-line text-muted"}`}
    >
      {STATUS_LABELS[status] ?? status}
    </span>
  );
}
