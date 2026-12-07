import { apiError, authenticateApiRequest } from "@/lib/api-auth";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const api = await authenticateApiRequest(request);
  if (!api) return apiError(401, "Invalid or missing API key.");

  const { data, error } = await api.admin
    .from("channels")
    .select("id, provider, name, handle, status, created_at")
    .eq("workspace_id", api.workspaceId)
    .order("created_at");
  if (error) return apiError(500, error.message);
  return Response.json({ data });
}
