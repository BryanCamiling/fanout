import { isCronAuthorized } from "@/lib/cron-auth";
import { serverEnv } from "@/lib/env";
import { runPublisher } from "@/lib/publisher";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

async function databaseSecret(): Promise<string | null> {
  const { data } = await createAdminClient()
    .from("instance_secrets")
    .select("value")
    .eq("key", "cron_secret")
    .maybeSingle();
  return (data as { value: string } | null)?.value ?? null;
}

/**
 * Publishes every due post. Call it once a minute with
 * `Authorization: Bearer <secret>`. See src/lib/cron-auth.ts for which
 * secrets are accepted, and docs/deployment.md for scheduler options.
 */
async function handle(request: Request): Promise<Response> {
  const allowed = await isCronAuthorized(request.headers.get("authorization"), serverEnv.cronSecret, databaseSecret);
  if (!allowed) return Response.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const summary = await runPublisher();
    return Response.json({ ok: true, ...summary });
  } catch (error) {
    console.error("[cron] publisher run failed:", error);
    return Response.json({ ok: false, error: error instanceof Error ? error.message : "failed" }, { status: 500 });
  }
}

export { handle as GET, handle as POST };
