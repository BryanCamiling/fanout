import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { decrypt, encrypt } from "@/lib/crypto";
import { PROVIDERS } from "@/lib/providers/rules";
import { ProviderError, RetryableError } from "@/lib/providers/server/http";
import { serverProviders } from "@/lib/providers/server/index";
import { createMediaItem } from "@/lib/providers/server/media-source";
import type { MediaItem, ServerProvider, Tokens } from "@/lib/providers/server/types";
import { backoffSeconds, MAX_ATTEMPTS, MAX_POLLS } from "@/lib/retry";
import { createAdminClient } from "@/lib/supabase/admin";
import type { Channel, Media, Post, PostTarget } from "@/lib/types";

export interface RunSummary {
  claimed: number;
  published: number;
  inProgress: number;
  retried: number;
  failed: number;
  staleFailed: number;
}

type Outcome = "published" | "inProgress" | "retried" | "failed";

const SIGNED_URL_SECONDS = 2 * 60 * 60;
const REFRESH_WINDOW_MS = 5 * 60 * 1000;

/**
 * Publishes everything that is due. Safe to run from several places at once
 * (cron, "publish now") because targets are claimed atomically in Postgres.
 */
export async function runPublisher(options: { postId?: string; budgetMs?: number } = {}): Promise<RunSummary> {
  const admin = createAdminClient();
  const started = Date.now();
  const budget = options.budgetMs ?? 240_000;
  const summary: RunSummary = { claimed: 0, published: 0, inProgress: 0, retried: 0, failed: 0, staleFailed: 0 };
  const refreshes = new Map<string, Promise<Tokens>>();

  const stale = await admin.rpc("fail_stale_targets");
  if (stale.error) throw new Error(`fail_stale_targets failed: ${stale.error.message}`);
  summary.staleFailed = (stale.data as number | null) ?? 0;

  while (Date.now() - started < budget) {
    const claim = await admin.rpc("claim_due_targets", { batch_size: 3, only_post: options.postId ?? null });
    if (claim.error) throw new Error(`claim_due_targets failed: ${claim.error.message}`);
    const targets = (claim.data ?? []) as PostTarget[];
    if (targets.length === 0) break;

    summary.claimed += targets.length;
    const outcomes = await Promise.all(targets.map((target) => processTarget(admin, target, refreshes)));
    for (const outcome of outcomes) summary[outcome] += 1;
  }
  return summary;
}

async function processTarget(
  admin: SupabaseClient,
  target: PostTarget,
  refreshes: Map<string, Promise<Tokens>>,
): Promise<Outcome> {
  let outcome: Outcome;
  try {
    outcome = await publishTarget(admin, target, refreshes);
  } catch (error) {
    outcome = await recordFailure(admin, target, error);
  }
  const rollup = await admin.rpc("refresh_post_status", { p_post: target.post_id });
  if (rollup.error) console.error("[publisher] refresh_post_status failed:", rollup.error.message);
  return outcome;
}

async function publishTarget(
  admin: SupabaseClient,
  target: PostTarget,
  refreshes: Map<string, Promise<Tokens>>,
): Promise<Outcome> {
  const [postResult, channelResult, secretResult] = await Promise.all([
    admin.from("posts").select("id, title, content, media_ids").eq("id", target.post_id).maybeSingle(),
    admin.from("channels").select("*").eq("id", target.channel_id).maybeSingle(),
    admin.from("channel_secrets").select("*").eq("channel_id", target.channel_id).maybeSingle(),
  ]);
  const loadError = postResult.error ?? channelResult.error ?? secretResult.error;
  if (loadError) throw new RetryableError(`Database read failed: ${loadError.message}`);

  const post = postResult.data as Pick<Post, "id" | "title" | "content" | "media_ids"> | null;
  const channel = channelResult.data as Channel | null;
  const secret = secretResult.data as { access_token_enc: string; refresh_token_enc: string | null } | null;

  if (!post) throw new Error("The post no longer exists.");
  if (!channel || channel.status === "disabled" || !secret) {
    throw new Error("This channel is disconnected. Reconnect it, then retry.");
  }

  const provider = serverProviders[channel.provider];
  if (!provider.isConfigured()) {
    throw new Error(`${PROVIDERS[channel.provider].label} credentials are not configured on this server.`);
  }

  let tokens: Tokens = {
    accessToken: decrypt(secret.access_token_enc),
    refreshToken: secret.refresh_token_enc ? decrypt(secret.refresh_token_enc) : null,
    expiresAt: channel.token_expires_at ? new Date(channel.token_expires_at) : null,
  };
  tokens = await ensureFreshTokens(admin, provider, channel, tokens, refreshes);

  const media = await loadMedia(admin, post.media_ids);
  const result = await provider.publish({
    text: target.content_override ?? post.content,
    title: post.title,
    media,
    channel: { externalId: channel.external_id, handle: channel.handle, meta: channel.meta ?? {} },
    tokens,
    state: target.state ?? {},
  });

  if (result.kind === "published") {
    await updateTarget(admin, target.id, {
      status: "published",
      external_id: result.externalId,
      external_url: result.url,
      published_at: new Date().toISOString(),
      error: null,
      locked_at: null,
      next_attempt_at: null,
      state: {},
    });
    return "published";
  }

  // Still processing on the platform side. Check again later without spending an attempt.
  const polls = target.polls + 1;
  if (polls >= MAX_POLLS) {
    throw new Error("The platform was still processing the media after repeated checks. Check the channel.");
  }
  await updateTarget(admin, target.id, {
    status: "pending",
    attempts: Math.max(target.attempts - 1, 0),
    polls,
    state: result.state,
    next_attempt_at: new Date(Date.now() + result.retryInSeconds * 1000).toISOString(),
    locked_at: null,
    error: null,
  });
  return "inProgress";
}

async function ensureFreshTokens(
  admin: SupabaseClient,
  provider: ServerProvider,
  channel: Channel,
  tokens: Tokens,
  refreshes: Map<string, Promise<Tokens>>,
): Promise<Tokens> {
  if (!tokens.expiresAt || tokens.expiresAt.getTime() - Date.now() > REFRESH_WINDOW_MS) return tokens;
  if (!provider.refresh) {
    throw new ProviderError(`${PROVIDERS[channel.provider].label} access expired. Reconnect the channel.`, {
      provider: channel.provider,
      authFailed: true,
    });
  }

  // Two targets for one channel in the same run share a single refresh. This
  // matters for X, which invalidates a refresh token the moment it is used.
  let pending = refreshes.get(channel.id);
  if (!pending) {
    pending = (async () => {
      const next = await provider.refresh!(tokens);
      const saved = await admin
        .from("channel_secrets")
        .update({
          access_token_enc: encrypt(next.accessToken),
          refresh_token_enc: next.refreshToken ? encrypt(next.refreshToken) : null,
        })
        .eq("channel_id", channel.id);
      if (saved.error) throw new Error(`Could not save refreshed tokens: ${saved.error.message}`);
      await admin
        .from("channels")
        .update({ token_expires_at: next.expiresAt?.toISOString() ?? null, status: "active" })
        .eq("id", channel.id);
      return next;
    })();
    refreshes.set(channel.id, pending);
  }
  return pending;
}

async function loadMedia(admin: SupabaseClient, ids: string[]): Promise<MediaItem[]> {
  if (ids.length === 0) return [];
  const { data, error } = await admin.from("media").select("*").in("id", ids);
  if (error) throw new RetryableError(`Database read failed: ${error.message}`);
  const rows = (data ?? []) as Media[];
  const ordered = ids.map((id) => rows.find((row) => row.id === id));
  if (ordered.some((row) => !row)) throw new Error("Some attached media no longer exists.");

  const paths = ordered.map((row) => row!.storage_path);
  const signed = await admin.storage.from("media").createSignedUrls(paths, SIGNED_URL_SECONDS);
  if (signed.error) throw new RetryableError(`Could not sign media URLs: ${signed.error.message}`);

  return ordered.map((row, index) => {
    const url = signed.data[index]?.signedUrl;
    if (!url) throw new RetryableError(`Could not sign media URL for ${row!.storage_path}`);
    return createMediaItem({
      id: row!.id,
      mimeType: row!.mime_type,
      size: Number(row!.size_bytes),
      url,
      altText: row!.alt_text,
    });
  });
}

async function recordFailure(admin: SupabaseClient, target: PostTarget, error: unknown): Promise<Outcome> {
  const message = error instanceof Error ? error.message : String(error);
  const providerError = error instanceof ProviderError ? error : null;
  const retryable = providerError ? providerError.retryable : error instanceof RetryableError;

  if (providerError?.authFailed) {
    await admin.from("channels").update({ status: "needs_reauth" }).eq("id", target.channel_id);
  }

  if (retryable && target.attempts < MAX_ATTEMPTS) {
    await updateTarget(admin, target.id, {
      status: "pending",
      error: message,
      locked_at: null,
      next_attempt_at: new Date(Date.now() + backoffSeconds(target.attempts) * 1000).toISOString(),
    });
    return "retried";
  }

  console.error(`[publisher] target ${target.id} failed:`, message);
  await updateTarget(admin, target.id, { status: "failed", error: message, locked_at: null, next_attempt_at: null });
  return "failed";
}

async function updateTarget(admin: SupabaseClient, id: string, patch: Partial<PostTarget>): Promise<void> {
  const { error } = await admin.from("post_targets").update(patch).eq("id", id);
  if (error) {
    // Nothing else can record the result, so surface it loudly. fail_stale_targets cleans up later.
    console.error(`[publisher] could not update target ${id}:`, error.message);
  }
}
