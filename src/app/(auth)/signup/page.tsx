import type { Metadata } from "next";
import Link from "next/link";
import { currentMode } from "@/lib/mode";
import { createAdminClient } from "@/lib/supabase/admin";
import { AuthForm } from "../auth-form";

export const metadata: Metadata = { title: "Create account" };
export const dynamic = "force-dynamic";

export default async function SignupPage({
  searchParams,
}: {
  searchParams: Promise<{ invite?: string; email?: string }>;
}) {
  const { invite, email } = await searchParams;
  const mode = currentMode();

  let isFirstUser = false;
  let setupError: string | null = null;
  try {
    const { count, error } = await createAdminClient().from("profiles").select("id", { count: "exact", head: true });
    if (error) setupError = "The database is not set up yet. Run the Supabase migration, then reload.";
    isFirstUser = !error && (count ?? 0) === 0;
  } catch (error) {
    setupError = error instanceof Error ? error.message : "Server configuration is incomplete.";
  }

  const closed = !mode.openSignup && !isFirstUser && !invite;

  return (
    <>
      <h1 className="mb-2 text-3xl">{isFirstUser ? "Set up Fanout" : "Create account"}</h1>
      {isFirstUser ? (
        <p className="mb-6 text-sm text-muted">
          You are the first person here, so this account becomes the instance admin ({mode.label} mode).
        </p>
      ) : (
        <div className="mb-6" />
      )}

      {setupError ? (
        <p className="notice notice-bad">{setupError}</p>
      ) : closed ? (
        <p className="notice notice-warn">
          Signups are closed on this instance. Ask a workspace admin to send you an invite link.
        </p>
      ) : (
        <AuthForm kind="signup" invite={invite} email={email} />
      )}

      <p className="mt-6 text-sm text-muted">
        Already have an account?{" "}
        <Link className="text-ink underline" href={invite ? `/login?next=/invite/${invite}` : "/login"}>
          Sign in
        </Link>
      </p>
    </>
  );
}
