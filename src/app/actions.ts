"use server";

import { redirect } from "next/navigation";
import { requireSession } from "@/lib/auth";
import { randomToken, sha256 } from "@/lib/crypto";
import { canCreateWorkspace } from "@/lib/mode";
import { slugify } from "@/lib/slug";
import { createAdminClient } from "@/lib/supabase/admin";

export interface FormState {
  error?: string;
}

export async function createWorkspace(_previous: FormState, formData: FormData): Promise<FormState> {
  const session = await requireSession();
  const name = String(formData.get("name") ?? "").trim();
  if (name.length < 2 || name.length > 80) return { error: "Give the workspace a name between 2 and 80 characters." };

  const admin = createAdminClient();
  if (!(await canCreateWorkspace(admin, session.profile))) {
    return { error: "You do not have permission to create workspaces on this instance." };
  }

  // Slugs are unique. On a collision, retry with a short random suffix.
  const base = slugify(name);
  let workspace: { id: string; slug: string } | null = null;
  for (let attempt = 0; attempt < 4 && !workspace; attempt += 1) {
    const slug = attempt === 0 ? base : `${base}-${randomToken(3).toLowerCase().replace(/[^a-z0-9]/g, "x")}`;
    const { data, error } = await admin
      .from("workspaces")
      .insert({ name, slug, created_by: session.user.id })
      .select("id, slug")
      .single();
    if (!error && data) workspace = data as { id: string; slug: string };
    else if (error && error.code !== "23505") return { error: error.message };
  }
  if (!workspace) return { error: "Could not find a free address for that name. Try a different one." };

  const member = await admin
    .from("workspace_members")
    .insert({ workspace_id: workspace.id, user_id: session.user.id, role: "owner" });
  if (member.error) {
    await admin.from("workspaces").delete().eq("id", workspace.id);
    return { error: member.error.message };
  }
  redirect(`/w/${workspace.slug}/channels`);
}

export async function acceptInvite(_previous: FormState, formData: FormData): Promise<FormState> {
  const session = await requireSession();
  const token = String(formData.get("token") ?? "");
  const admin = createAdminClient();

  const { data } = await admin
    .from("invites")
    .select("id, workspace_id, email, role, expires_at, accepted_at, workspaces(slug)")
    .eq("token_hash", sha256(token))
    .maybeSingle();
  const invite = data as unknown as {
    id: string;
    workspace_id: string;
    email: string;
    role: string;
    expires_at: string;
    accepted_at: string | null;
    workspaces: { slug: string } | { slug: string }[] | null;
  } | null;

  if (!invite || invite.accepted_at || new Date(invite.expires_at) < new Date()) {
    return { error: "This invite is no longer valid. Ask for a new one." };
  }
  if (invite.email.toLowerCase() !== (session.user.email ?? "").toLowerCase()) {
    return { error: `This invite was sent to ${invite.email}. Sign in with that account to accept it.` };
  }

  const joined = await admin
    .from("workspace_members")
    .upsert(
      { workspace_id: invite.workspace_id, user_id: session.user.id, role: invite.role },
      { onConflict: "workspace_id,user_id", ignoreDuplicates: true },
    );
  if (joined.error) return { error: joined.error.message };
  await admin.from("invites").update({ accepted_at: new Date().toISOString() }).eq("id", invite.id);

  const workspace = Array.isArray(invite.workspaces) ? invite.workspaces[0] : invite.workspaces;
  redirect(workspace ? `/w/${workspace.slug}` : "/");
}
