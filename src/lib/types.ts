import type { ProviderId } from "@/lib/providers/rules";

export type Role = "owner" | "admin" | "editor" | "viewer";
export type ChannelStatus = "active" | "needs_reauth" | "disabled";
export type PostStatus = "draft" | "scheduled" | "publishing" | "published" | "partial" | "failed";
export type TargetStatus = "pending" | "publishing" | "published" | "failed" | "cancelled";

export interface Profile {
  id: string;
  email: string;
  full_name: string | null;
  is_instance_admin: boolean;
}

export interface Workspace {
  id: string;
  name: string;
  slug: string;
  created_at: string;
}

export interface Channel {
  id: string;
  workspace_id: string;
  provider: ProviderId;
  external_id: string;
  name: string;
  handle: string | null;
  avatar_url: string | null;
  status: ChannelStatus;
  scopes: string[];
  meta: Record<string, unknown>;
  token_expires_at: string | null;
  created_at: string;
}

export interface Media {
  id: string;
  workspace_id: string;
  storage_path: string;
  mime_type: string;
  size_bytes: number;
  alt_text: string | null;
  created_at: string;
}

export interface Post {
  id: string;
  workspace_id: string;
  title: string | null;
  content: string;
  media_ids: string[];
  status: PostStatus;
  scheduled_at: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface PostTarget {
  id: string;
  post_id: string;
  workspace_id: string;
  channel_id: string;
  content_override: string | null;
  status: TargetStatus;
  attempts: number;
  polls: number;
  state: Record<string, unknown>;
  next_attempt_at: string | null;
  locked_at: string | null;
  external_id: string | null;
  external_url: string | null;
  error: string | null;
  published_at: string | null;
  created_at: string;
}

export const EDIT_ROLES: Role[] = ["owner", "admin", "editor"];
export const ADMIN_ROLES: Role[] = ["owner", "admin"];

export function canEdit(role: Role): boolean {
  return EDIT_ROLES.includes(role);
}

export function canAdmin(role: Role): boolean {
  return ADMIN_ROLES.includes(role);
}
