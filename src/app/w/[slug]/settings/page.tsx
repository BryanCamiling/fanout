import type { Metadata } from "next";
import { LocalTime, SubmitButton } from "@/components/client";
import { requireWorkspace } from "@/lib/auth";
import { currentMode } from "@/lib/mode";
import { canAdmin, type Role } from "@/lib/types";
import {
  removeMemberAction,
  revokeApiKeyAction,
  revokeInviteAction,
  updateMemberRoleAction,
} from "../actions";
import { ApiKeyForm, InviteForm, RenameForm } from "./forms";

export const metadata: Metadata = { title: "Settings" };

interface MemberRow {
  user_id: string;
  role: Role;
}
interface ProfileRow {
  id: string;
  email: string;
  full_name: string | null;
}
interface InviteRow {
  id: string;
  email: string;
  role: Role;
  expires_at: string;
}
interface KeyRow {
  id: string;
  name: string;
  key_prefix: string;
  last_used_at: string | null;
  revoked_at: string | null;
  created_at: string;
}

export default async function SettingsPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ctx = await requireWorkspace(slug);
  const admin = canAdmin(ctx.role);
  const mode = currentMode();
  const workspaceSlug = ctx.workspace.slug;

  const { data: memberRows } = await ctx.supabase
    .from("workspace_members")
    .select("user_id, role")
    .eq("workspace_id", ctx.workspace.id);
  const members = (memberRows ?? []) as MemberRow[];

  const [{ data: profileRows }, { data: inviteRows }, { data: keyRows }] = await Promise.all([
    ctx.supabase
      .from("profiles")
      .select("id, email, full_name")
      .in("id", members.map((member) => member.user_id)),
    admin
      ? ctx.supabase
          .from("invites")
          .select("id, email, role, expires_at")
          .eq("workspace_id", ctx.workspace.id)
          .is("accepted_at", null)
          .order("created_at", { ascending: false })
      : Promise.resolve({ data: [] }),
    admin
      ? ctx.supabase
          .from("api_keys")
          .select("id, name, key_prefix, last_used_at, revoked_at, created_at")
          .eq("workspace_id", ctx.workspace.id)
          .order("created_at", { ascending: false })
      : Promise.resolve({ data: [] }),
  ]);
  const profiles = new Map(((profileRows ?? []) as ProfileRow[]).map((profile) => [profile.id, profile]));
  const invites = (inviteRows ?? []) as InviteRow[];
  const keys = (keyRows ?? []) as KeyRow[];

  return (
    <div className="max-w-3xl space-y-12">
      <div>
        <p className="eyebrow mb-1">{ctx.workspace.name}</p>
        <h1 className="text-3xl">Settings</h1>
      </div>

      <section className="space-y-3">
        <h2 className="text-lg">Workspace</h2>
        {admin ? <RenameForm slug={workspaceSlug} name={ctx.workspace.name} /> : <p className="text-sm">{ctx.workspace.name}</p>}
        <p className="text-sm text-muted">
          This instance runs in <strong className="text-ink">{mode.label}</strong> mode. {mode.summary}
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="text-lg">People</h2>
        <ul className="card divide-y divide-line">
          {members.map((member) => {
            const profile = profiles.get(member.user_id);
            const isSelf = member.user_id === ctx.user.id;
            return (
              <li key={member.user_id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">
                    {profile?.full_name || profile?.email || "Member"}
                    {isSelf ? <span className="ml-2 font-normal text-muted">(you)</span> : null}
                  </p>
                  {profile?.full_name ? <p className="truncate text-xs text-muted">{profile.email}</p> : null}
                </div>
                {admin && member.role !== "owner" && !isSelf ? (
                  <>
                    <form action={updateMemberRoleAction} className="flex gap-2">
                      <input type="hidden" name="slug" value={workspaceSlug} />
                      <input type="hidden" name="user_id" value={member.user_id} />
                      <select className="input w-auto py-1 text-xs" name="role" defaultValue={member.role} aria-label="Role">
                        <option value="admin">Admin</option>
                        <option value="editor">Editor</option>
                        <option value="viewer">Viewer</option>
                      </select>
                      <SubmitButton className="btn btn-sm">Update</SubmitButton>
                    </form>
                    <form action={removeMemberAction}>
                      <input type="hidden" name="slug" value={workspaceSlug} />
                      <input type="hidden" name="user_id" value={member.user_id} />
                      <SubmitButton className="btn btn-sm btn-danger" confirm="Remove this person from the workspace?">
                        Remove
                      </SubmitButton>
                    </form>
                  </>
                ) : (
                  <span className="font-mono text-xs text-muted">{member.role}</span>
                )}
              </li>
            );
          })}
        </ul>

        {admin ? (
          <>
            <InviteForm slug={workspaceSlug} />
            {invites.length > 0 ? (
              <ul className="card divide-y divide-line">
                {invites.map((invite) => (
                  <li key={invite.id} className="flex items-center gap-3 px-4 py-2.5 text-sm">
                    <span className="min-w-0 flex-1 truncate">
                      {invite.email} <span className="text-muted">· {invite.role} · expires </span>
                      <span className="text-muted">
                        <LocalTime iso={invite.expires_at} style="date" />
                      </span>
                    </span>
                    <form action={revokeInviteAction}>
                      <input type="hidden" name="slug" value={workspaceSlug} />
                      <input type="hidden" name="invite_id" value={invite.id} />
                      <SubmitButton className="btn btn-sm">Revoke</SubmitButton>
                    </form>
                  </li>
                ))}
              </ul>
            ) : null}
          </>
        ) : null}
      </section>

      {admin ? (
        <section className="space-y-3">
          <h2 className="text-lg">API keys</h2>
          <p className="text-sm text-muted">
            Keys let tools such as n8n, Make or Zapier create and schedule posts in this workspace. See docs/api.md.
          </p>
          <ApiKeyForm slug={workspaceSlug} />
          {keys.length > 0 ? (
            <ul className="card divide-y divide-line">
              {keys.map((key) => (
                <li key={key.id} className="flex items-center gap-3 px-4 py-2.5 text-sm">
                  <div className="min-w-0 flex-1">
                    <p className={`truncate font-medium ${key.revoked_at ? "text-muted line-through" : ""}`}>{key.name}</p>
                    <p className="font-mono text-xs text-muted">
                      {key.key_prefix}… ·{" "}
                      {key.revoked_at ? (
                        "revoked"
                      ) : key.last_used_at ? (
                        <>
                          last used <LocalTime iso={key.last_used_at} />
                        </>
                      ) : (
                        "never used"
                      )}
                    </p>
                  </div>
                  {key.revoked_at ? null : (
                    <form action={revokeApiKeyAction}>
                      <input type="hidden" name="slug" value={workspaceSlug} />
                      <input type="hidden" name="key_id" value={key.id} />
                      <SubmitButton className="btn btn-sm btn-danger" confirm={`Revoke "${key.name}"? Anything using it stops working.`}>
                        Revoke
                      </SubmitButton>
                    </form>
                  )}
                </li>
              ))}
            </ul>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
