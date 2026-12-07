import type { Metadata } from "next";
import Link from "next/link";
import { getSession } from "@/lib/auth";
import { sha256 } from "@/lib/crypto";
import { createAdminClient } from "@/lib/supabase/admin";
import { AcceptInviteForm } from "./form";

export const metadata: Metadata = { title: "Invitation" };
export const dynamic = "force-dynamic";

export default async function InvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const session = await getSession();

  const { data } = await createAdminClient()
    .from("invites")
    .select("email, role, expires_at, accepted_at, workspaces(name)")
    .eq("token_hash", sha256(token))
    .maybeSingle();
  const invite = data as unknown as {
    email: string;
    role: string;
    expires_at: string;
    accepted_at: string | null;
    workspaces: { name: string } | { name: string }[] | null;
  } | null;

  const workspace = invite ? (Array.isArray(invite.workspaces) ? invite.workspaces[0] : invite.workspaces) : null;
  const valid = invite && !invite.accepted_at && new Date(invite.expires_at) > new Date();
  const signedInEmail = session?.user.email?.toLowerCase();

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-md flex-col justify-center px-6 py-12">
      <p className="eyebrow mb-2">Fanout</p>
      {!valid || !invite ? (
        <>
          <h1 className="mb-4 text-3xl">Invite not available</h1>
          <p className="notice notice-warn">
            This invite link has expired, was already used, or was revoked. Ask the workspace admin for a new one.
          </p>
        </>
      ) : (
        <>
          <h1 className="mb-2 text-3xl">Join {workspace?.name ?? "a workspace"}</h1>
          <p className="mb-6 text-sm text-muted">
            {invite.email} was invited as {invite.role === "admin" ? "an admin" : `a${invite.role === "editor" ? "n" : ""} ${invite.role}`}.
          </p>

          {!session ? (
            <div className="flex gap-3">
              <Link
                className="btn btn-primary"
                href={`/signup?invite=${encodeURIComponent(token)}&email=${encodeURIComponent(invite.email)}`}
              >
                Create account
              </Link>
              <Link className="btn" href={`/login?next=${encodeURIComponent(`/invite/${token}`)}`}>
                I already have one
              </Link>
            </div>
          ) : signedInEmail === invite.email.toLowerCase() ? (
            <AcceptInviteForm token={token} />
          ) : (
            <p className="notice notice-warn">
              You are signed in as {session.user.email}. Sign out and sign in as {invite.email} to accept.
            </p>
          )}
        </>
      )}
    </main>
  );
}
