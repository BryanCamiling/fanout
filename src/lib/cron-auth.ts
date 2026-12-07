import { timingSafeEqual } from "node:crypto";

function sameString(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/**
 * Decides whether a call to the publish endpoint is allowed. Two secrets are
 * accepted, both sent as `Authorization: Bearer <secret>`:
 *
 * 1. CRON_SECRET from the environment (Vercel Cron, n8n, curl).
 * 2. The "cron_secret" row in public.instance_secrets, which is what the
 *    Supabase pg_cron job sends. It is only looked up when the first check
 *    did not match and the header at least has the right shape.
 */
export async function isCronAuthorized(
  header: string | null,
  envSecret: string | undefined,
  loadDatabaseSecret: () => Promise<string | null>,
): Promise<boolean> {
  const match = /^Bearer (\S{16,200})$/.exec(header ?? "");
  const given = match?.[1];
  if (!given) return false;

  if (envSecret && sameString(given, envSecret)) return true;

  let stored: string | null = null;
  try {
    stored = await loadDatabaseSecret();
  } catch {
    return false;
  }
  return Boolean(stored) && sameString(given, stored!);
}
