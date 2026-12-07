import type { Metadata } from "next";
import Link from "next/link";
import { listMemberships, requireSession } from "@/lib/auth";
import { canCreateWorkspace, currentMode } from "@/lib/mode";
import { createAdminClient } from "@/lib/supabase/admin";
import { NewWorkspaceForm } from "./form";

export const metadata: Metadata = { title: "New workspace" };
export const dynamic = "force-dynamic";

export default async function NewWorkspacePage() {
  const session = await requireSession();
  const memberships = await listMemberships();
  const mode = currentMode();
  const allowed = await canCreateWorkspace(createAdminClient(), session.profile);
  const back = memberships[0];

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-md flex-col justify-center px-6 py-12">
      <p className="eyebrow mb-2">Fanout · {mode.label}</p>
      <h1 className="mb-2 text-3xl">New {mode.workspaceNoun}</h1>

      {allowed ? (
        <>
          <p className="mb-6 text-sm text-muted">
            {mode.id === "agency"
              ? "Create one workspace per client brand. Each keeps its own channels, posts and team."
              : "A workspace holds your connected channels, your posts and the people who work on them."}
          </p>
          <NewWorkspaceForm placeholder={mode.id === "agency" ? "Client or brand name" : "Team or brand name"} />
        </>
      ) : (
        <p className="notice notice-warn mt-4">
          {memberships.length === 0
            ? "Your account is not part of a workspace yet. Ask a workspace admin to send you an invite link."
            : "Only the instance admin can create workspaces here."}
        </p>
      )}

      <div className="mt-8 flex items-center justify-between text-sm text-muted">
        {back ? (
          <Link className="underline" href={`/w/${back.slug}`}>
            Back to {back.name}
          </Link>
        ) : (
          <span>{session.profile.email}</span>
        )}
        <form action="/auth/signout" method="post">
          <button className="cursor-pointer underline" type="submit">
            Sign out
          </button>
        </form>
      </div>
    </main>
  );
}
