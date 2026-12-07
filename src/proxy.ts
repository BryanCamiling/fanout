import type { NextRequest } from "next/server";
import { updateSession } from "@/lib/supabase/session";

export async function proxy(request: NextRequest) {
  return updateSession(request);
}

export const config = {
  // Skip static assets and the machine-to-machine API routes, which do their own auth.
  matcher: ["/((?!_next/static|_next/image|favicon.ico|api/cron|api/v1|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)"],
};
