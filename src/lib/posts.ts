import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { PROVIDERS, validateDraft, type ProviderId } from "@/lib/providers/rules";
import type { Channel, Media, Post } from "@/lib/types";

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, "Invalid id");

export const postInputSchema = z.object({
  title: z.string().trim().max(200).nullish(),
  content: z.string().max(70_000).default(""),
  mediaIds: z.array(uuid).max(20).default([]),
  channelIds: z.array(uuid).max(50).default([]),
  /** Per-channel text. Keys are channel ids. */
  overrides: z.record(z.string(), z.string().max(70_000)).default({}),
  /** draft: save only. schedule: publish at scheduledAt. now: publish right away. */
  mode: z.enum(["draft", "schedule", "now"]),
  scheduledAt: z.string().nullish(),
});

export type PostInput = z.input<typeof postInputSchema>;

export type SaveResult = { ok: true; postId: string; publishNow: boolean } | { ok: false; errors: string[] };

/**
 * Creates or updates a post and its per-channel targets. Works with either a
 * user-scoped client (RLS enforces membership) or the service client (the
 * caller has already authorized the workspace, for example via an API key).
 */
export async function savePost(
  db: SupabaseClient,
  args: { workspaceId: string; userId: string | null; input: PostInput; postId?: string },
): Promise<SaveResult> {
  const parsed = postInputSchema.safeParse(args.input);
  if (!parsed.success) {
    return { ok: false, errors: parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`) };
  }
  const input = parsed.data;
  const errors: string[] = [];
  const channelIds = [...new Set(input.channelIds)];
  const mediaIds = [...new Set(input.mediaIds)];

  let scheduledAt: Date | null = null;
  if (input.mode === "now") {
    scheduledAt = new Date();
  } else if (input.scheduledAt) {
    scheduledAt = new Date(input.scheduledAt);
    if (Number.isNaN(scheduledAt.getTime())) {
      return { ok: false, errors: ["The scheduled time is not a valid date."] };
    }
  }
  if (input.mode === "schedule") {
    if (!scheduledAt) errors.push("Pick a date and time to schedule this post.");
    else if (scheduledAt.getTime() < Date.now() - 60_000) errors.push("The scheduled time is in the past.");
  }
  if (input.mode !== "draft" && channelIds.length === 0) errors.push("Pick at least one channel.");

  let channels: Channel[] = [];
  if (channelIds.length > 0) {
    const { data, error } = await db
      .from("channels")
      .select("*")
      .eq("workspace_id", args.workspaceId)
      .in("id", channelIds);
    if (error) return { ok: false, errors: [error.message] };
    channels = (data ?? []) as Channel[];
    if (channels.length !== channelIds.length) errors.push("One or more channels were not found in this workspace.");
    for (const channel of channels) {
      if (channel.status !== "active" && input.mode !== "draft") {
        errors.push(`${channel.name} (${PROVIDERS[channel.provider].label}) needs to be reconnected first.`);
      }
    }
  }

  let media: Media[] = [];
  if (mediaIds.length > 0) {
    const { data, error } = await db.from("media").select("*").eq("workspace_id", args.workspaceId).in("id", mediaIds);
    if (error) return { ok: false, errors: [error.message] };
    const rows = (data ?? []) as Media[];
    media = mediaIds.flatMap((id) => rows.find((row) => row.id === id) ?? []);
    if (media.length !== mediaIds.length) errors.push("Some attached media was not found in this workspace.");
  }

  // Drafts can be saved in any state. Anything that will publish must pass each platform's rules.
  if (input.mode !== "draft") {
    for (const channel of channels) {
      const text = input.overrides[channel.id] ?? input.content;
      const issues = validateDraft(channel.provider as ProviderId, {
        content: text,
        title: input.title,
        media: media.map((item) => ({ mime_type: item.mime_type, size_bytes: Number(item.size_bytes) })),
      });
      for (const issue of issues) {
        if (issue.level === "error") errors.push(`${channel.name} (${PROVIDERS[channel.provider].label}): ${issue.message}`);
      }
    }
  }

  if (errors.length > 0) return { ok: false, errors: [...new Set(errors)] };

  const fields = {
    title: input.title?.trim() || null,
    content: input.content,
    media_ids: media.map((item) => item.id),
    scheduled_at: scheduledAt ? scheduledAt.toISOString() : null,
  };

  let postId = args.postId;
  if (postId) {
    const { data: existing, error } = await db
      .from("posts")
      .select("id, status")
      .eq("id", postId)
      .eq("workspace_id", args.workspaceId)
      .maybeSingle();
    if (error) return { ok: false, errors: [error.message] };
    const current = existing as Pick<Post, "id" | "status"> | null;
    if (!current) return { ok: false, errors: ["Post not found."] };
    if (current.status !== "draft" && current.status !== "scheduled") {
      return { ok: false, errors: ["Only drafts and scheduled posts can be edited."] };
    }
    // Park it as a draft while targets are rewritten so the publisher cannot pick up a half-saved post.
    // The status filter makes this a no-op if the publisher claimed the post a moment ago.
    const parked = await db
      .from("posts")
      .update({ ...fields, status: "draft" })
      .eq("id", postId)
      .in("status", ["draft", "scheduled"])
      .select("id");
    if (parked.error) return { ok: false, errors: [parked.error.message] };
    if ((parked.data ?? []).length === 0) {
      return { ok: false, errors: ["This post has started publishing and can no longer be edited."] };
    }
    const cleared = await db.from("post_targets").delete().eq("post_id", postId);
    if (cleared.error) return { ok: false, errors: [cleared.error.message] };
  } else {
    const { data, error } = await db
      .from("posts")
      .insert({ ...fields, workspace_id: args.workspaceId, status: "draft", created_by: args.userId })
      .select("id")
      .single();
    if (error) return { ok: false, errors: [error.message] };
    postId = (data as { id: string }).id;
  }

  if (channels.length > 0) {
    const { error } = await db.from("post_targets").insert(
      channels.map((channel) => {
        const override = input.overrides[channel.id];
        return {
          post_id: postId,
          workspace_id: args.workspaceId,
          channel_id: channel.id,
          content_override: override !== undefined && override !== input.content ? override : null,
        };
      }),
    );
    if (error) return { ok: false, errors: [error.message] };
  }

  if (input.mode !== "draft") {
    const { error } = await db.from("posts").update({ status: "scheduled" }).eq("id", postId);
    if (error) return { ok: false, errors: [error.message] };
  }

  return { ok: true, postId: postId!, publishNow: input.mode === "now" };
}
