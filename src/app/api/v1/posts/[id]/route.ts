import { apiError, authenticateApiRequest } from "@/lib/api-auth";
import { isUuid } from "@/lib/slug";

export const dynamic = "force-dynamic";

const POST_FIELDS =
  "id, title, content, media_ids, status, scheduled_at, created_at, updated_at, post_targets(id, channel_id, status, external_url, error, published_at)";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const api = await authenticateApiRequest(request);
  if (!api) return apiError(401, "Invalid or missing API key.");
  const { id } = await context.params;
  if (!isUuid(id)) return apiError(404, "Post not found.");

  const { data, error } = await api.admin
    .from("posts")
    .select(POST_FIELDS)
    .eq("workspace_id", api.workspaceId)
    .eq("id", id)
    .maybeSingle();
  if (error) return apiError(500, error.message);
  if (!data) return apiError(404, "Post not found.");
  return Response.json({ data });
}

/** Deletes a draft or a scheduled post that has not started publishing. */
export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  const api = await authenticateApiRequest(request);
  if (!api) return apiError(401, "Invalid or missing API key.");
  const { id } = await context.params;
  if (!isUuid(id)) return apiError(404, "Post not found.");

  const { data, error } = await api.admin
    .from("posts")
    .delete()
    .eq("workspace_id", api.workspaceId)
    .eq("id", id)
    .in("status", ["draft", "scheduled"])
    .select("id");
  if (error) return apiError(500, error.message);
  if ((data ?? []).length === 0) {
    return apiError(409, "Post not found, or it has already started publishing.");
  }
  return Response.json({ data: { id, deleted: true } });
}
