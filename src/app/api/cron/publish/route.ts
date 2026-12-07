import { timingSafeEqual } from "node:crypto";
import { serverEnv } from "@/lib/env";
import { runPublisher } from "@/lib/publisher";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

function authorized(request: Request): boolean {
  const given = Buffer.from(request.headers.get("authorization") ?? "");
  const expected = Buffer.from(`Bearer ${serverEnv.cronSecret}`);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/**
 * Publishes every due post. Call it once a minute from Vercel Cron, Supabase
 * pg_cron, n8n or any scheduler, with `Authorization: Bearer <CRON_SECRET>`.
 */
async function handle(request: Request): Promise<Response> {
  if (!authorized(request)) return Response.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const summary = await runPublisher();
    return Response.json({ ok: true, ...summary });
  } catch (error) {
    console.error("[cron] publisher run failed:", error);
    return Response.json({ ok: false, error: error instanceof Error ? error.message : "failed" }, { status: 500 });
  }
}

export { handle as GET, handle as POST };
