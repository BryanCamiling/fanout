import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { randomToken, sha256 } from "@/lib/crypto";
import { createAdminClient } from "@/lib/supabase/admin";

const PREFIX = "fo_";

export function generateApiKey(): { key: string; prefix: string; hash: string } {
  const key = `${PREFIX}${randomToken(32)}`;
  return { key, prefix: key.slice(0, 10), hash: sha256(key) };
}

export interface ApiContext {
  admin: SupabaseClient;
  workspaceId: string;
  keyId: string;
}

/** Resolves `Authorization: Bearer fo_...` to a workspace. Returns null when the key is unknown or revoked. */
export async function authenticateApiRequest(request: Request): Promise<ApiContext | null> {
  const header = request.headers.get("authorization") ?? "";
  const match = /^Bearer\s+(\S+)$/i.exec(header);
  const key = match?.[1];
  if (!key || !key.startsWith(PREFIX)) return null;

  const admin = createAdminClient();
  const { data } = await admin
    .from("api_keys")
    .select("id, workspace_id, revoked_at")
    .eq("key_hash", sha256(key))
    .maybeSingle();
  const row = data as { id: string; workspace_id: string; revoked_at: string | null } | null;
  if (!row || row.revoked_at) return null;

  // Best effort. A failed timestamp write should not fail the request.
  void admin.from("api_keys").update({ last_used_at: new Date().toISOString() }).eq("id", row.id).then(() => undefined);
  return { admin, workspaceId: row.workspace_id, keyId: row.id };
}

export function apiError(status: number, message: string, details?: string[]): Response {
  return Response.json({ error: { message, ...(details ? { details } : {}) } }, { status });
}
