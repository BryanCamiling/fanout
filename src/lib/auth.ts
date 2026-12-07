import "server-only";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import { notFound, redirect } from "next/navigation";
import { cache } from "react";
import { createClient } from "@/lib/supabase/server";
import type { Profile, Role, Workspace } from "@/lib/types";

export interface Session {
  supabase: SupabaseClient;
  user: User;
  profile: Profile;
}

export const getSession = cache(async (): Promise<Session | null> => {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;

  const { data } = await supabase
    .from("profiles")
    .select("id, email, full_name, is_instance_admin")
    .eq("id", user.id)
    .maybeSingle();
  const profile: Profile = (data as Profile | null) ?? {
    id: user.id,
    email: user.email ?? "",
    full_name: null,
    is_instance_admin: false,
  };
  return { supabase, user, profile };
});

export async function requireSession(): Promise<Session> {
  const session = await getSession();
  if (!session) redirect("/login");
  return session;
}

export interface Membership extends Workspace {
  role: Role;
}

export const listMemberships = cache(async (): Promise<Membership[]> => {
  const session = await requireSession();
  const { data } = await session.supabase
    .from("workspace_members")
    .select("role, workspaces(id, name, slug, created_at)")
    .eq("user_id", session.user.id);

  const rows = (data ?? []) as unknown as Array<{ role: Role; workspaces: Workspace | Workspace[] | null }>;
  return rows
    .flatMap((row) => {
      const workspace = Array.isArray(row.workspaces) ? row.workspaces[0] : row.workspaces;
      return workspace ? [{ ...workspace, role: row.role }] : [];
    })
    .sort((a, b) => a.name.localeCompare(b.name));
});

export interface WorkspaceContext extends Session {
  workspace: Workspace;
  role: Role;
}

/** Loads the workspace by slug and the caller's role in it. 404s for non-members. */
export async function requireWorkspace(slug: string): Promise<WorkspaceContext> {
  const session = await requireSession();
  const memberships = await listMemberships();
  const match = memberships.find((membership) => membership.slug === slug);
  if (!match) notFound();
  const { role, ...workspace } = match;
  return { ...session, workspace, role };
}
