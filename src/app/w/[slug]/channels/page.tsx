import type { Metadata } from "next";
import { ProviderTag, StatusBadge } from "@/components/badges";
import { LocalTime, SubmitButton } from "@/components/client";
import { requireWorkspace } from "@/lib/auth";
import { PROVIDERS, PROVIDER_IDS } from "@/lib/providers/rules";
import { callbackUrl, serverProviders } from "@/lib/providers/server/index";
import { canAdmin, type Channel } from "@/lib/types";
import { disconnectChannelAction, removeChannelAction } from "../actions";

export const metadata: Metadata = { title: "Channels" };

export default async function ChannelsPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ connected?: string; error?: string }>;
}) {
  const { slug } = await params;
  const { connected, error } = await searchParams;
  const ctx = await requireWorkspace(slug);
  const admin = canAdmin(ctx.role);

  const { data } = await ctx.supabase
    .from("channels")
    .select("*")
    .eq("workspace_id", ctx.workspace.id)
    .order("provider")
    .order("name");
  const channels = (data ?? []) as Channel[];

  return (
    <div className="space-y-10">
      <div>
        <p className="eyebrow mb-1">{ctx.workspace.name}</p>
        <h1 className="text-3xl">Channels</h1>
      </div>

      {connected ? (
        <p className="notice notice-ok" role="status">
          Connected {connected} {connected === "1" ? "channel" : "channels"}.
        </p>
      ) : null}
      {error ? (
        <p className="notice notice-bad" role="alert">
          {error}
        </p>
      ) : null}

      <section>
        <h2 className="mb-3 text-lg">Connected</h2>
        {channels.length === 0 ? (
          <p className="card px-4 py-6 text-sm text-muted">Nothing connected yet. Pick a platform below.</p>
        ) : (
          <ul className="card divide-y divide-line">
            {channels.map((channel) => (
              <li key={channel.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                <ProviderTag provider={channel.provider} />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">
                    {channel.name}
                    {channel.handle ? <span className="ml-2 font-normal text-muted">@{channel.handle}</span> : null}
                  </p>
                  <p className="text-xs text-muted">
                    {PROVIDERS[channel.provider].label} · connected <LocalTime iso={channel.created_at} style="date" />
                  </p>
                </div>
                <StatusBadge status={channel.status} />
                {admin ? (
                  <div className="flex gap-2">
                    {channel.status !== "active" ? (
                      <a className="btn btn-sm" href={`/api/oauth/${channel.provider}/start?w=${ctx.workspace.slug}`}>
                        Reconnect
                      </a>
                    ) : null}
                    {channel.status !== "disabled" ? (
                      <form action={disconnectChannelAction}>
                        <input type="hidden" name="slug" value={ctx.workspace.slug} />
                        <input type="hidden" name="channel_id" value={channel.id} />
                        <SubmitButton
                          className="btn btn-sm"
                          confirm={`Disconnect ${channel.name}? Stored access tokens are deleted and queued posts to it will fail.`}
                        >
                          Disconnect
                        </SubmitButton>
                      </form>
                    ) : (
                      <form action={removeChannelAction}>
                        <input type="hidden" name="slug" value={ctx.workspace.slug} />
                        <input type="hidden" name="channel_id" value={channel.id} />
                        <SubmitButton
                          className="btn btn-sm btn-danger"
                          confirm={`Remove ${channel.name} and its publishing history from this workspace?`}
                        >
                          Remove
                        </SubmitButton>
                      </form>
                    )}
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section>
        <h2 className="mb-3 text-lg">Add a channel</h2>
        {!admin ? <p className="notice notice-warn mb-3">Only workspace owners and admins can connect channels.</p> : null}
        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {PROVIDER_IDS.map((id) => {
            const info = PROVIDERS[id];
            const configured = serverProviders[id].isConfigured();
            return (
              <li key={id} className="card flex flex-col gap-3 p-4">
                <div className="flex items-center gap-2">
                  <ProviderTag provider={id} />
                  <span className="font-serif text-lg">{info.label}</span>
                </div>
                <p className="flex-1 text-sm text-muted">{info.blurb}</p>
                {configured ? (
                  admin ? (
                    <a className="btn btn-sm self-start" href={`/api/oauth/${id}/start?w=${ctx.workspace.slug}`}>
                      Connect {info.accountNoun}
                    </a>
                  ) : null
                ) : (
                  <details className="text-xs text-muted">
                    <summary className="cursor-pointer">Not configured on this server</summary>
                    <p className="mt-2">
                      Add this platform&apos;s app credentials to the environment (see docs/providers.md) and register
                      this redirect URL in its developer console:
                    </p>
                    <code className="mt-1 block font-mono break-all text-ink">{safeCallback(id)}</code>
                  </details>
                )}
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}

function safeCallback(id: (typeof PROVIDER_IDS)[number]): string {
  try {
    return callbackUrl(id);
  } catch {
    return `<APP_URL>/api/oauth/${id}/callback`;
  }
}
