import { after } from "next/server";
import { z } from "zod";
import { apiError, authenticateApiRequest } from "@/lib/api-auth";
import { savePost } from "@/lib/posts";
import { runPublisher } from "@/lib/publisher";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const POST_FIELDS =
  "id, title, content, media_ids, status, scheduled_at, created_at, updated_at, post_targets(id, channel_id, status, external_url, error, published_at)";

const bodySchema = z.object({
  content: z.string().default(""),
  title: z.string().nullish(),
  channel_ids: z.array(z.string()).default([]),
  media_ids: z.array(z.string()).default([]),
  /** Per-channel text, keyed by channel id. */
  overrides: z.record(z.string(), z.string()).default({}),
  /** ISO 8601 time. Leave out to publish right away. */
  scheduled_at: z.string().nullish(),
  /** Save without publishing. */
  draft: z.boolean().default(false),
});

export async function GET(request: Request) {
  const api = await authenticateApiRequest(request);
  if (!api) return apiError(401, "Invalid or missing API key.");

  const url = new URL(request.url);
  const limit = Math.min(Math.max(Number(url.searchParams.get("limit")) || 50, 1), 200);
  const status = url.searchParams.get("status");

  let query = api.admin
    .from("posts")
    .select(POST_FIELDS)
    .eq("workspace_id", api.workspaceId)
    .order("created_at", { ascending: false })
    .limit(limit);
  if (status) query = query.eq("status", status);

  const { data, error } = await query;
  if (error) return apiError(400, error.message);
  return Response.json({ data });
}

export async function POST(request: Request) {
  const api = await authenticateApiRequest(request);
  if (!api) return apiError(401, "Invalid or missing API key.");

  let json: unknown;
  try {
    json = await request.json();
  } catch {
    return apiError(400, "The request body must be JSON.");
  }
  const parsed = bodySchema.safeParse(json);
  if (!parsed.success) {
    return apiError(400, "Invalid request body.", parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`));
  }
  const body = parsed.data;

  const result = await savePost(api.admin, {
    workspaceId: api.workspaceId,
    userId: null,
    input: {
      title: body.title,
      content: body.content,
      channelIds: body.channel_ids,
      mediaIds: body.media_ids,
      overrides: body.overrides,
      scheduledAt: body.scheduled_at,
      mode: body.draft ? "draft" : body.scheduled_at ? "schedule" : "now",
    },
  });
  if (!result.ok) return apiError(422, "The post could not be saved.", result.errors);

  if (result.publishNow) {
    const postId = result.postId;
    after(async () => {
      try {
        await runPublisher({ postId });
      } catch (error) {
        console.error("[api] publish-now run failed:", error);
      }
    });
  }

  const { data } = await api.admin.from("posts").select(POST_FIELDS).eq("id", result.postId).single();
  return Response.json({ data }, { status: 201 });
}
