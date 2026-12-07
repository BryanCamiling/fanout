import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Composer, type ComposerChannel, type ComposerInitial } from "@/components/composer";
import { requireWorkspace } from "@/lib/auth";
import { MAX_UPLOAD_BYTES } from "@/lib/media";
import { isUuid } from "@/lib/slug";
import { canEdit, type Media, type Post } from "@/lib/types";

export const metadata: Metadata = { title: "Compose" };
// "Publish now" keeps working after the response is sent, so give it room.
export const maxDuration = 300;

export default async function ComposePage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ id?: string; date?: string }>;
}) {
  const { slug } = await params;
  const { id, date } = await searchParams;
  const ctx = await requireWorkspace(slug);
  const basePath = `/w/${ctx.workspace.slug}`;

  if (!canEdit(ctx.role)) {
    return <p className="notice notice-warn">You have view-only access to this workspace.</p>;
  }

  const { data: channelRows } = await ctx.supabase
    .from("channels")
    .select("id, provider, name, handle, status")
    .eq("workspace_id", ctx.workspace.id)
    .neq("status", "disabled")
    .order("provider")
    .order("name");
  const channels = (channelRows ?? []) as ComposerChannel[];

  const initial: ComposerInitial = {
    postId: null,
    title: "",
    content: "",
    channelIds: [],
    overrides: {},
    media: [],
    scheduledAt: null,
    presetDate: date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null,
  };

  if (id && isUuid(id)) {
    const { data: postRow } = await ctx.supabase
      .from("posts")
      .select("*")
      .eq("id", id)
      .eq("workspace_id", ctx.workspace.id)
      .maybeSingle();
    const post = postRow as Post | null;
    if (!post) redirect(basePath);
    if (post.status !== "draft" && post.status !== "scheduled") redirect(`${basePath}/posts/${post.id}`);

    const [{ data: targetRows }, { data: mediaRows }] = await Promise.all([
      ctx.supabase.from("post_targets").select("channel_id, content_override").eq("post_id", post.id),
      post.media_ids.length > 0
        ? ctx.supabase.from("media").select("*").in("id", post.media_ids)
        : Promise.resolve({ data: [] as Media[] }),
    ]);
    const targets = (targetRows ?? []) as Array<{ channel_id: string; content_override: string | null }>;
    const media = (mediaRows ?? []) as Media[];
    const ordered = post.media_ids.flatMap((mediaId) => media.find((item) => item.id === mediaId) ?? []);

    const signed =
      ordered.length > 0
        ? await ctx.supabase.storage.from("media").createSignedUrls(ordered.map((item) => item.storage_path), 3600)
        : { data: [] };

    initial.postId = post.id;
    initial.title = post.title ?? "";
    initial.content = post.content;
    initial.scheduledAt = post.scheduled_at;
    initial.channelIds = targets.map((target) => target.channel_id);
    initial.overrides = Object.fromEntries(
      targets.flatMap((target) => (target.content_override !== null ? [[target.channel_id, target.content_override]] : [])),
    );
    initial.media = ordered.map((item, index) => ({
      id: item.id,
      mimeType: item.mime_type,
      size: Number(item.size_bytes),
      previewUrl: signed.data?.[index]?.signedUrl ?? null,
      altText: item.alt_text ?? "",
    }));
  }

  return (
    <div>
      <p className="eyebrow mb-1">{ctx.workspace.name}</p>
      <h1 className="mb-6 text-3xl">{initial.postId ? "Edit post" : "New post"}</h1>
      <Composer slug={ctx.workspace.slug} channels={channels} initial={initial} maxUploadBytes={MAX_UPLOAD_BYTES} />
    </div>
  );
}
