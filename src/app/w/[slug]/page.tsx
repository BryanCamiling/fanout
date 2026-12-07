import Link from "next/link";
import { ProviderTag, StatusBadge } from "@/components/badges";
import { Calendar, type CalendarPost } from "@/components/calendar";
import { LocalTime } from "@/components/client";
import { requireWorkspace } from "@/lib/auth";
import type { ProviderId } from "@/lib/providers/rules";
import { canEdit, type PostStatus, type TargetStatus } from "@/lib/types";

interface PostRow {
  id: string;
  title: string | null;
  content: string;
  status: PostStatus;
  scheduled_at: string | null;
  updated_at: string;
  post_targets: Array<{ status: TargetStatus; channels: { provider: ProviderId; name: string } | null }>;
}

function providersOf(post: PostRow): ProviderId[] {
  return [...new Set(post.post_targets.flatMap((target) => (target.channels ? [target.channels.provider] : [])))];
}

function PostList({ title, empty, posts, basePath }: { title: string; empty: string; posts: PostRow[]; basePath: string }) {
  return (
    <section>
      <h2 className="mb-2 text-lg">{title}</h2>
      {posts.length === 0 ? (
        <p className="card px-4 py-6 text-sm text-muted">{empty}</p>
      ) : (
        <ul className="card divide-y divide-line">
          {posts.map((post) => (
            <li key={post.id}>
              <Link href={`${basePath}/posts/${post.id}`} className="flex items-center gap-3 px-4 py-3 hover:bg-wash/50">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm">{post.title || post.content || "(no text)"}</span>
                  <span className="mt-0.5 flex items-center gap-2 text-xs text-muted">
                    <LocalTime iso={post.scheduled_at} />
                    <span className="flex gap-1">
                      {providersOf(post).map((provider) => (
                        <ProviderTag key={provider} provider={provider} />
                      ))}
                    </span>
                  </span>
                </span>
                <StatusBadge status={post.status} />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export default async function WorkspaceHome({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ctx = await requireWorkspace(slug);
  const basePath = `/w/${ctx.workspace.slug}`;

  const [postsResult, channelsResult] = await Promise.all([
    ctx.supabase
      .from("posts")
      .select("id, title, content, status, scheduled_at, updated_at, post_targets(status, channels(provider, name))")
      .eq("workspace_id", ctx.workspace.id)
      .order("updated_at", { ascending: false })
      .limit(400),
    ctx.supabase
      .from("channels")
      .select("id", { count: "exact", head: true })
      .eq("workspace_id", ctx.workspace.id)
      .eq("status", "active"),
  ]);

  const posts = (postsResult.data ?? []) as unknown as PostRow[];
  const channelCount = channelsResult.count ?? 0;

  const calendarPosts: CalendarPost[] = posts
    .filter((post) => post.scheduled_at && post.status !== "draft")
    .map((post) => ({
      id: post.id,
      text: post.title || post.content,
      status: post.status,
      scheduledAt: post.scheduled_at!,
      providers: providersOf(post),
    }));

  const drafts = posts.filter((post) => post.status === "draft").slice(0, 8);
  const attention = posts.filter((post) => post.status === "failed" || post.status === "partial").slice(0, 8);
  const queue = posts
    .filter((post) => post.status === "scheduled" || post.status === "publishing")
    .sort((a, b) => (a.scheduled_at ?? "").localeCompare(b.scheduled_at ?? ""))
    .slice(0, 8);

  return (
    <div className="space-y-8">
      {postsResult.error ? <p className="notice notice-bad">Could not load posts: {postsResult.error.message}</p> : null}

      {channelCount === 0 ? (
        <div className="card flex flex-wrap items-center gap-4 px-5 py-4">
          <div className="min-w-0 flex-1">
            <p className="font-serif text-lg">Connect your first channel</p>
            <p className="text-sm text-muted">Posts publish to the social accounts you connect to this workspace.</p>
          </div>
          <Link href={`${basePath}/channels`} className="btn btn-primary">
            Go to channels
          </Link>
        </div>
      ) : null}

      <Calendar posts={calendarPosts} basePath={basePath} canCompose={canEdit(ctx.role)} />

      <div className="grid gap-8 lg:grid-cols-3">
        <PostList title="Up next" empty="Nothing is queued." posts={queue} basePath={basePath} />
        <PostList title="Drafts" empty="No drafts." posts={drafts} basePath={basePath} />
        <PostList title="Needs attention" empty="No failed posts." posts={attention} basePath={basePath} />
      </div>
    </div>
  );
}
