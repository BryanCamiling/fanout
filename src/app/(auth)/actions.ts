"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { sha256 } from "@/lib/crypto";
import { serverEnv } from "@/lib/env";
import { currentMode } from "@/lib/mode";
import { safeNext } from "@/lib/slug";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

export interface AuthFormState {
  error?: string;
  message?: string;
}

const credentials = z.object({
  email: z.string().trim().toLowerCase().email("Enter a valid email address."),
  password: z.string().min(8, "Use at least 8 characters for the password.").max(200),
});

export async function signIn(_previous: AuthFormState, formData: FormData): Promise<AuthFormState> {
  const parsed = credentials.safeParse({ email: formData.get("email"), password: formData.get("password") });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check your details." };

  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithPassword(parsed.data);
  if (error) return { error: error.message };
  redirect(safeNext(String(formData.get("next") ?? ""), "/"));
}

export async function signUp(_previous: AuthFormState, formData: FormData): Promise<AuthFormState> {
  const parsed = credentials.safeParse({ email: formData.get("email"), password: formData.get("password") });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check your details." };
  const { email, password } = parsed.data;
  const fullName = String(formData.get("full_name") ?? "").trim().slice(0, 120) || null;
  const inviteToken = String(formData.get("invite") ?? "").trim() || null;

  const admin = createAdminClient();
  const mode = currentMode();

  const { count, error: countError } = await admin.from("profiles").select("id", { count: "exact", head: true });
  if (countError) return { error: "The database is not set up yet. Run the migration first." };
  const isFirstUser = (count ?? 0) === 0;

  let invited = false;
  if (inviteToken) {
    const { data } = await admin
      .from("invites")
      .select("email, expires_at, accepted_at")
      .eq("token_hash", sha256(inviteToken))
      .maybeSingle();
    const invite = data as { email: string; expires_at: string; accepted_at: string | null } | null;
    if (!invite || invite.accepted_at || new Date(invite.expires_at) < new Date()) {
      return { error: "This invite is no longer valid. Ask for a new one." };
    }
    if (invite.email.toLowerCase() !== email) {
      return { error: `This invite was sent to ${invite.email}. Sign up with that address.` };
    }
    invited = true;
  }

  if (!mode.openSignup && !isFirstUser && !invited) {
    return { error: "Signups are closed on this instance. Ask an admin for an invite." };
  }

  const supabase = await createClient();
  const after = inviteToken ? `/invite/${inviteToken}` : "/";

  if (isFirstUser || invited) {
    // The first account bootstraps the instance, and an invite link already
    // proves the address was chosen by an admin, so neither waits on a
    // confirmation email (the app does not send mail on its own).
    const created = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { full_name: fullName },
    });
    if (created.error) return { error: created.error.message };
    const signedIn = await supabase.auth.signInWithPassword({ email, password });
    if (signedIn.error) return { error: signedIn.error.message };
    redirect(after);
  }

  const result = await supabase.auth.signUp({
    email,
    password,
    options: { data: { full_name: fullName }, emailRedirectTo: `${serverEnv.appUrl}/auth/confirm` },
  });
  if (result.error) return { error: result.error.message };
  if (!result.data.session) {
    return { message: "Check your inbox to confirm your email, then sign in." };
  }
  redirect(after);
}
