import "server-only";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { publicEnv, serverEnv } from "@/lib/env";

let cached: SupabaseClient | undefined;

/**
 * Service-role client. Bypasses RLS, so every caller must do its own
 * authorization check first. Never import this from client components.
 */
export function createAdminClient(): SupabaseClient {
  cached ??= createClient(publicEnv.supabaseUrl, serverEnv.supabaseSecretKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return cached;
}
