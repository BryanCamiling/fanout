import type { SupabaseClient } from "@supabase/supabase-js";
import { serverEnv, type AppMode } from "@/lib/env";
import type { Profile } from "@/lib/types";

// One codebase, three ways to run it. Set APP_MODE in the environment.
export interface ModeConfig {
  label: string;
  summary: string;
  /** Anyone can create an account. When false, only the first user and invited users can. */
  openSignup: boolean;
  /** Who may create workspaces. */
  workspaceCreation: "first_admin_once" | "instance_admin" | "anyone";
  workspaceNoun: string;
}

export const MODES: Record<AppMode, ModeConfig> = {
  selfhost: {
    label: "Self-hosted",
    summary: "One workspace for one team. The first account owns it and invites everyone else.",
    openSignup: false,
    workspaceCreation: "first_admin_once",
    workspaceNoun: "workspace",
  },
  agency: {
    label: "Agency",
    summary: "One team, a separate workspace per client brand. The instance admin creates workspaces.",
    openSignup: false,
    workspaceCreation: "instance_admin",
    workspaceNoun: "client workspace",
  },
  saas: {
    label: "Multi-tenant SaaS",
    summary: "Public signup. Every customer creates and owns their own workspaces.",
    openSignup: true,
    workspaceCreation: "anyone",
    workspaceNoun: "workspace",
  },
};

export function currentMode(): ModeConfig & { id: AppMode } {
  const id = serverEnv.appMode;
  return { id, ...MODES[id] };
}

export async function canCreateWorkspace(admin: SupabaseClient, profile: Profile): Promise<boolean> {
  const mode = currentMode();
  if (mode.workspaceCreation === "anyone") return true;
  if (!profile.is_instance_admin) return false;
  if (mode.workspaceCreation === "instance_admin") return true;
  const { count } = await admin.from("workspaces").select("id", { count: "exact", head: true });
  return (count ?? 0) === 0;
}
