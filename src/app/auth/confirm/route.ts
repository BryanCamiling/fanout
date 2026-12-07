import type { EmailOtpType } from "@supabase/supabase-js";
import { NextResponse, type NextRequest } from "next/server";
import { serverEnv } from "@/lib/env";
import { safeNext } from "@/lib/slug";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/** Landing route for Supabase confirmation emails (used in SaaS mode). */
export async function GET(request: NextRequest) {
  const query = request.nextUrl.searchParams;
  const next = safeNext(query.get("next"), "/");
  const supabase = await createClient();

  const tokenHash = query.get("token_hash");
  const type = query.get("type") as EmailOtpType | null;
  const code = query.get("code");

  let ok = false;
  if (tokenHash && type) {
    ok = !(await supabase.auth.verifyOtp({ type, token_hash: tokenHash })).error;
  } else if (code) {
    ok = !(await supabase.auth.exchangeCodeForSession(code)).error;
  }

  return NextResponse.redirect(`${serverEnv.appUrl}${ok ? next : "/login"}`);
}
