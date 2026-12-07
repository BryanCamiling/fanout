import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ProviderTag, StatusBadge } from "@/components/badges";
import { AutoRefresh, LocalTime, SubmitButton } from "@/components/client";
import { requireWorkspace } from "@/lib/auth";
import { mediaKind, type ProviderId } from "@/lib/providers/rules";
import { MAX_ATTEMPTS } from "@/lib/retry";
import { isUuid } from "@/lib/slug";
import { canEdit, type Media, type Post, type PostTarget } from "@/lib/types";
import { deletePostAction, retryTargetAction, unschedulePostAction } from "../../actions";

export const metadata: Metadata = { title: "Post" };
export const maxDuration = 300;

type TargetRow = PostTarget & { channels: { provider: ProviderId; name: string; handle: string | null } | null };

export default async function PostPage({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params;
  const ctx = await requireWorkspace(slug);
  if (!isUuid(id)) notFound();
  const basePath = `/w/${ctx.workspace.slug}`;

  const { data: postRow } = await ctx.supabase
    .from("posts")
    .select("*")
    .eq("id", id)
    .eq("workspace_id", ctx.workspace.id)
    .maybeSingle();
  const post = postRow as Post | null;
  if (!post) notFound();

  const [{ data: targetRows }, { data: mediaRows }] = await Promise.all([
    ctx.supabase
      .from("post_targets")
      .select("*, channels(provider, name, handle)")
      .eq("post_id", post.id)
      .order("created_at"),
    post.media_ids.length > 0
      ? ctx.supabase.from("media").select("*").in("id", post.media_ids)
      : Promise.resolve({ data: [] as Media[] }),
  ]);
  const targets = (targetRows ?? []) as unknown as TargetRow[];
  const mediaById = new Map(((mediaRows ?? []) as Media[]).map((item) => [item.id, item]));
  const media = post.media_ids.flatMap((mediaId) => mediaById.get(mediaId) ?? []);
  const signed =
    media.length > 0
      ? await ctx.supabase.storage.from("media").createSignedUrls(media.map((item) => item.storage_path), 3600)
      : { data: [] };

  const editable = canEdit(ctx.role);
  const canChange = editable && (post.status === "draft" || post.status === "scheduled");

  return (
    <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_22rem]">
      <AutoRefresh active={post.status === "publishing"} />
      <article>
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <Link href={basePath} className="text-sm text-muted underline">
            ← Calendar
          </Link>
          <StatusBadge status={post.status} />
          <span className="text-sm text-muted">
            <LocalTime iso={post.scheduled_at} />
          </span>
        </div>

        {post.title ? <h1 className="mb-3 text-2xl">{post.title}</h1> : null}
        <div className="card px-5 py-4 text-base leading-relaxed whitespace-pre-wrap">
          {post.content || <span className="text-muted">(no text)</span>}
        </div>

        {media.length > 0 ? (
          <ul className="mt-4 grid gap-3 sm:grid-cols-3">
            {media.map((item, index) => {
              const url = signed.data?.[index]?.signedUrl;
              return (
                <li key={item.id} className="card h-40 overflow-hidden bg-wash">
                  {!url ? (
                    <span className="eyebrow flex h-full items-center justify-center">{mediaKind(item.mime_type)}</span>
                  ) : mediaKind(item.mime_type) === "image" ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={url} alt={item.alt_text ?? ""} className="h-full w-full object-cover" />
                  ) : (
                    <video src={url} className="h-full w-full object-cover" controls muted preload="metadata" />
                  )}
                </li>
              );
            })}
          </ul>
        ) : null}

        {editable ? (
          <div className="mt-6 flex flex-wrap gap-2">
            {canChange ? (
              <Link href={`${basePath}/compose?id=${post.id}`} className="btn">
                Edit
              </Link>
            ) : null}
            {editable && post.status === "scheduled" ? (
              <form action={unschedulePostAction}>
                <input type="hidden" name="slug" value={ctx.workspace.slug} />
                <input type="hidden" name="post_id" value={post.id} />
                <SubmitButton className="btn">Move to drafts</SubmitButton>
              </form>
            ) : null}
            {post.status !== "publishing" ? (
              <form action={deletePostAction}>
                <input type="hidden" name="slug" value={ctx.workspace.slug} />
                <input type="hidden" name="post_id" value={post.id} />
                <SubmitButton
                  className="btn btn-danger"
                  confirm="Delete this post from Fanout? Anything already published stays on the platform."
                >
                  Delete
                </SubmitButton>
              </form>
            ) : null}
          </div>
        ) : null}
      </article>

      <aside>
        <h2 className="label">Channels</h2>
        {targets.length === 0 ? (
          <p className="card px-3 py-4 text-sm text-muted">No channels selected yet.</p>
        ) : (
          <ul className="space-y-2">
            {targets.map((target) => (
              <li key={target.id} className="card px-3 py-2.5 text-sm">
                <div className="flex items-center gap-2">
                  {target.channels ? <ProviderTag provider={target.channels.provider} /> : null}
                  <span className="min-w-0 flex-1 truncate font-medium">{target.channels?.name ?? "Removed channel"}</span>
                  <StatusBadge status={post.status === "draft" ? "draft" : target.status} />
                </div>

                {target.content_override !== null ? (
                  <p className="mt-2 line-clamp-3 border-l-2 border-line pl-2 text-xs whitespace-pre-wrap text-muted">
                    {target.content_override}
                  </p>
                ) : null}

                {target.status === "published" ? (
                  <p className="mt-2 text-xs text-muted">
                    Published <LocalTime iso={target.published_at} />
                    {target.external_url ? (
                      <>
                        {" · "}
                        <a className="text-ink underline" href={target.external_url} target="_blank" rel="noreferrer">
                          View post
                        </a>
                      </>
                    ) : null}
                  </p>
                ) : null}

                {target.status === "pending" && target.error ? (
                  <p className="mt-2 text-xs text-warn">
                    Attempt {target.attempts} of {MAX_ATTEMPTS} failed and will be retried: {target.error}
                  </p>
                ) : null}
                {target.status === "pending" && target.polls > 0 && !target.error ? (
                  <p className="mt-2 text-xs text-muted">The platform is still processing the media.</p>
                ) : null}

                {target.status === "failed" ? (
                  <div className="mt-2 space-y-2">
                    <p className="text-xs text-bad">{target.error ?? "Publishing failed."}</p>
                    {editable ? (
                      <form action={retryTargetAction}>
                        <input type="hidden" name="slug" value={ctx.workspace.slug} />
                        <input type="hidden" name="target_id" value={target.id} />
                        <SubmitButton className="btn btn-sm" pendingLabel="Retrying…">
                          Retry
                        </SubmitButton>
                      </form>
                    ) : null}
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </aside>
    </div>
  );
}
