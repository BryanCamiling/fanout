import { randomUUID } from "node:crypto";
import { z } from "zod";
import { apiError, authenticateApiRequest } from "@/lib/api-auth";
import { extensionFor, MAX_UPLOAD_BYTES } from "@/lib/media";
import { mediaKind } from "@/lib/providers/rules";

export const dynamic = "force-dynamic";

const bodySchema = z.object({
  mime_type: z.string().min(3).max(100),
  size_bytes: z.number().int().positive().max(MAX_UPLOAD_BYTES),
  alt_text: z.string().max(1000).nullish(),
});

/**
 * Registers a media item and returns a one-time upload URL. PUT the file
 * bytes to `upload.url`, then pass `id` in `media_ids` when creating a post.
 * Files go straight to storage, so serverless body limits do not apply.
 */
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
  if (mediaKind(body.mime_type) === "other") return apiError(400, "Only image/* and video/* files are supported.");

  const path = `${api.workspaceId}/${randomUUID()}${extensionFor(body.mime_type)}`;
  const signed = await api.admin.storage.from("media").createSignedUploadUrl(path);
  if (signed.error || !signed.data) return apiError(500, signed.error?.message ?? "Could not create an upload URL.");

  const { data, error } = await api.admin
    .from("media")
    .insert({
      workspace_id: api.workspaceId,
      storage_path: path,
      mime_type: body.mime_type,
      size_bytes: body.size_bytes,
      alt_text: body.alt_text ?? null,
    })
    .select("id, mime_type, size_bytes, created_at")
    .single();
  if (error) return apiError(500, error.message);

  return Response.json(
    {
      data: {
        ...data,
        upload: {
          method: "PUT",
          url: signed.data.signedUrl,
          headers: { "Content-Type": body.mime_type },
        },
      },
    },
    { status: 201 },
  );
}
