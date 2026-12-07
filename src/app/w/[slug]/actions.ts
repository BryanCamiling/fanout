"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { z } from "zod";
import { generateApiKey } from "@/lib/api-auth";
import { requireWorkspace, type WorkspaceContext } from "@/lib/auth";
import { randomToken, sha256 } from "@/lib/crypto";
import { serverEnv } from "@/lib/env";
import { extensionFor, MAX_UPLOAD_BYTES } from "@/lib/media";
import { savePost, type PostInput } from "@/lib/posts";
import { mediaKind } from "@/lib/providers/rules";
import { runPublisher } from "@/lib/publisher";
import { isUuid } from "@/lib/slug";
import { createAdminClient } from "@/lib/supabase/admin";
import { canAdmin, canEdit, type Role } from "@/lib/types";

const VIEW_ONLY = "You have view-only access to this workspace.";
const ADMIN_ONLY = "Only workspace owners and admins can do that.";

function field(formData: FormData, name: string): string {
  return String(formData.get(name) ?? "").trim();
}

async function editor(slug: string): Promise<WorkspaceContext> {
  const ctx = await requireWorkspace(slug);
  if (!canEdit(ctx.role)) throw new Error(VIEW_ONLY);
  return ctx;
}

async function administrator(slug: string): Promise<WorkspaceContext> {
  const ctx = await requireWorkspace(slug);
  if (!canAdmin(ctx.role)) throw new Error(ADMIN_ONLY);
  return ctx;
}

function publishSoon(postId: string): void {
  // Runs after the response is sent. The cron job picks up anything this run does not finish.
  after(async () => {
    try {
      await runPublisher({ postId });
    } catch (error) {
      console.error("[publish-now] run failed:", error);
    }
  });
}

// ---------------------------------------------------------------------------
// Posts
// ---------------------------------------------------------------------------
export async function savePostAction(
  slug: string,
  postId: string | null,
  input: PostInput,
): Promise<{ ok: false; errors: string[] }> {
  const ctx = await requireWorkspace(slug);
  if (!canEdit(ctx.role)) return { ok: false, errors: [VIEW_ONLY] };

  const result = await savePost(ctx.supabase, {
    workspaceId: ctx.workspace.id,
    userId: ctx.user.id,
    input,
    postId: postId ?? undefined,
  });
  if (!result.ok) return result;

  if (result.publishNow) publishSoon(result.postId);
  revalidatePath(`/w/${slug}`);
  redirect(`/w/${slug}/posts/${result.postId}`);
}

export async function registerMediaAction(
  slug: string,
  file: { path: string; mimeType: string; size: number },
): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const ctx = await requireWorkspace(slug);
  if (!canEdit(ctx.role)) return { ok: false, error: VIEW_ONLY };
  if (!file.path.startsWith(`${ctx.workspace.id}/`) || file.path.includes("..")) {
    return { ok: false, error: "Upload path does not belong to this workspace." };
  }
  if (mediaKind(file.mimeType) === "other") return { ok: false, error: "Only images and videos can be attached." };
  if (!Number.isFinite(file.size) || file.size <= 0 || file.size > MAX_UPLOAD_BYTES) {
    return { ok: false, error: "That file is too large." };
  }

  const { data, error } = await ctx.supabase
    .from("media")
    .insert({
      workspace_id: ctx.workspace.id,
      storage_path: file.path,
      mime_type: file.mimeType,
      size_bytes: Math.round(file.size),
      created_by: ctx.user.id,
    })
    .select("id")
    .single();
  if (error) return { ok: false, error: error.message };
  return { ok: true, id: (data as { id: string }).id };
}

export async function setAltTextAction(slug: string, mediaId: string, altText: string): Promise<void> {
  const ctx = await editor(slug);
  if (!isUuid(mediaId)) return;
  await ctx.supabase
    .from("media")
    .update({ alt_text: altText.trim().slice(0, 1000) || null })
    .eq("id", mediaId)
    .eq("workspace_id", ctx.workspace.id);
}

/** Where the browser should upload a new file for this workspace. */
export async function newUploadPathAction(slug: string, mimeType: string): Promise<string> {
  const ctx = await editor(slug);
  return `${ctx.workspace.id}/${crypto.randomUUID()}${extensionFor(mimeType)}`;
}

export async function deletePostAction(formData: FormData): Promise<void> {
  const slug = field(formData, "slug");
  const postId = field(formData, "post_id");
  const ctx = await editor(slug);
  if (!isUuid(postId)) return;

  // A post that is mid-publish stays until its targets settle.
  await ctx.supabase
    .from("posts")
    .delete()
    .eq("id", postId)
    .eq("workspace_id", ctx.workspace.id)
    .neq("status", "publishing");
  revalidatePath(`/w/${slug}`);
  redirect(`/w/${slug}`);
}

export async function unschedulePostAction(formData: FormData): Promise<void> {
  const slug = field(formData, "slug");
  const postId = field(formData, "post_id");
  const ctx = await editor(slug);
  if (!isUuid(postId)) return;

  await ctx.supabase
    .from("posts")
    .update({ status: "draft" })
    .eq("id", postId)
    .eq("workspace_id", ctx.workspace.id)
    .eq("status", "scheduled");
  revalidatePath(`/w/${slug}`);
  revalidatePath(`/w/${slug}/posts/${postId}`);
}

export async function retryTargetAction(formData: FormData): Promise<void> {
  const slug = field(formData, "slug");
  const targetId = field(formData, "target_id");
  const ctx = await editor(slug);
  if (!isUuid(targetId)) return;

  const { data } = await ctx.supabase
    .from("post_targets")
    .update({ status: "pending", attempts: 0, polls: 0, state: {}, error: null, next_attempt_at: null, locked_at: null })
    .eq("id", targetId)
    .eq("workspace_id", ctx.workspace.id)
    .eq("status", "failed")
    .select("post_id");
  const postId = (data as Array<{ post_id: string }> | null)?.[0]?.post_id;
  if (!postId) return;

  await ctx.supabase
    .from("posts")
    .update({ status: "publishing" })
    .eq("id", postId)
    .in("status", ["failed", "partial", "publishing"]);
  publishSoon(postId);
  revalidatePath(`/w/${slug}/posts/${postId}`);
}

// ---------------------------------------------------------------------------
// Channels
// ---------------------------------------------------------------------------
/** Deletes the stored tokens and stops publishing to the channel. History stays. */
export async function disconnectChannelAction(formData: FormData): Promise<void> {
  const slug = field(formData, "slug");
  const channelId = field(formData, "channel_id");
  const ctx = await administrator(slug);
  if (!isUuid(channelId)) return;

  const admin = createAdminClient();
  const { data } = await admin
    .from("channels")
    .update({ status: "disabled", token_expires_at: null })
    .eq("id", channelId)
    .eq("workspace_id", ctx.workspace.id)
    .select("id");
  if ((data ?? []).length > 0) {
    await admin.from("channel_secrets").delete().eq("channel_id", channelId);
  }
  revalidatePath(`/w/${slug}/channels`);
}

/** Removes the channel and its per-channel post history. */
export async function removeChannelAction(formData: FormData): Promise<void> {
  const slug = field(formData, "slug");
  const channelId = field(formData, "channel_id");
  const ctx = await administrator(slug);
  if (!isUuid(channelId)) return;

  await createAdminClient().from("channels").delete().eq("id", channelId).eq("workspace_id", ctx.workspace.id);
  revalidatePath(`/w/${slug}/channels`);
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------
export interface SettingsFormState {
  error?: string;
  /** A secret shown once: an invite link or a new API key. */
  reveal?: string;
  saved?: boolean;
}

export async function renameWorkspaceAction(
  _previous: SettingsFormState,
  formData: FormData,
): Promise<SettingsFormState> {
  const slug = field(formData, "slug");
  const name = field(formData, "name");
  const ctx = await requireWorkspace(slug);
  if (!canAdmin(ctx.role)) return { error: ADMIN_ONLY };
  if (name.length < 2 || name.length > 80) return { error: "Use a name between 2 and 80 characters." };

  const { error } = await ctx.supabase.from("workspaces").update({ name }).eq("id", ctx.workspace.id);
  if (error) return { error: error.message };
  revalidatePath(`/w/${slug}`, "layout");
  return { saved: true };
}

const inviteSchema = z.object({
  email: z.string().trim().toLowerCase().email("Enter a valid email address."),
  role: z.enum(["admin", "editor", "viewer"]),
});

export async function inviteMemberAction(
  _previous: SettingsFormState,
  formData: FormData,
): Promise<SettingsFormState> {
  const slug = field(formData, "slug");
  const ctx = await requireWorkspace(slug);
  if (!canAdmin(ctx.role)) return { error: ADMIN_ONLY };

  const parsed = inviteSchema.safeParse({ email: formData.get("email"), role: formData.get("role") });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the invite details." };

  const token = randomToken(32);
  const admin = createAdminClient();
  // One open invite per address: replace any earlier one.
  await admin
    .from("invites")
    .delete()
    .eq("workspace_id", ctx.workspace.id)
    .eq("email", parsed.data.email)
    .is("accepted_at", null);
  const { error } = await admin.from("invites").insert({
    workspace_id: ctx.workspace.id,
    email: parsed.data.email,
    role: parsed.data.role,
    token_hash: sha256(token),
    invited_by: ctx.user.id,
  });
  if (error) return { error: error.message };

  revalidatePath(`/w/${slug}/settings`);
  return { reveal: `${serverEnv.appUrl}/invite/${token}` };
}

export async function revokeInviteAction(formData: FormData): Promise<void> {
  const slug = field(formData, "slug");
  const inviteId = field(formData, "invite_id");
  const ctx = await administrator(slug);
  if (!isUuid(inviteId)) return;
  await createAdminClient().from("invites").delete().eq("id", inviteId).eq("workspace_id", ctx.workspace.id);
  revalidatePath(`/w/${slug}/settings`);
}

export async function updateMemberRoleAction(formData: FormData): Promise<void> {
  const slug = field(formData, "slug");
  const userId = field(formData, "user_id");
  const role = field(formData, "role") as Role;
  const ctx = await administrator(slug);
  if (!isUuid(userId) || !["admin", "editor", "viewer"].includes(role)) return;

  // Owners are never changed here, so a workspace cannot lose its last owner.
  await createAdminClient()
    .from("workspace_members")
    .update({ role })
    .eq("workspace_id", ctx.workspace.id)
    .eq("user_id", userId)
    .neq("role", "owner");
  revalidatePath(`/w/${slug}/settings`);
}

export async function removeMemberAction(formData: FormData): Promise<void> {
  const slug = field(formData, "slug");
  const userId = field(formData, "user_id");
  const ctx = await administrator(slug);
  if (!isUuid(userId)) return;

  await createAdminClient()
    .from("workspace_members")
    .delete()
    .eq("workspace_id", ctx.workspace.id)
    .eq("user_id", userId)
    .neq("role", "owner");
  revalidatePath(`/w/${slug}/settings`);
}

export async function createApiKeyAction(
  _previous: SettingsFormState,
  formData: FormData,
): Promise<SettingsFormState> {
  const slug = field(formData, "slug");
  const name = field(formData, "name");
  const ctx = await requireWorkspace(slug);
  if (!canAdmin(ctx.role)) return { error: ADMIN_ONLY };
  if (name.length < 1 || name.length > 80) return { error: "Give the key a name, such as the tool that will use it." };

  const generated = generateApiKey();
  const { error } = await createAdminClient().from("api_keys").insert({
    workspace_id: ctx.workspace.id,
    name,
    key_prefix: generated.prefix,
    key_hash: generated.hash,
    created_by: ctx.user.id,
  });
  if (error) return { error: error.message };

  revalidatePath(`/w/${slug}/settings`);
  return { reveal: generated.key };
}

export async function revokeApiKeyAction(formData: FormData): Promise<void> {
  const slug = field(formData, "slug");
  const keyId = field(formData, "key_id");
  const ctx = await administrator(slug);
  if (!isUuid(keyId)) return;
  await createAdminClient()
    .from("api_keys")
    .update({ revoked_at: new Date().toISOString() })
    .eq("id", keyId)
    .eq("workspace_id", ctx.workspace.id);
  revalidatePath(`/w/${slug}/settings`);
}
