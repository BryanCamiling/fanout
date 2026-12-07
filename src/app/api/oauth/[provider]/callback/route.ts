import { NextResponse, type NextRequest } from "next/server";
import { getSession, listMemberships } from "@/lib/auth";
import { encrypt } from "@/lib/crypto";
import { serverEnv } from "@/lib/env";
import { consumeOAuthState } from "@/lib/oauth-state";
import { PROVIDERS, isProviderId } from "@/lib/providers/rules";
import { callbackUrl, serverProviders } from "@/lib/providers/server/index";
import { createAdminClient } from "@/lib/supabase/admin";
import { canAdmin } from "@/lib/types";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(request: NextRequest, context: { params: Promise<{ provider: string }> }) {
  const { provider: id } = await context.params;
  if (!isProviderId(id)) return new NextResponse("Unknown provider", { status: 404 });

  const base = serverEnv.appUrl;
  const query = request.nextUrl.searchParams;
  const saved = await consumeOAuthState();
  const session = await getSession();

  if (!saved || !session || saved.userId !== session.user.id || saved.provider !== id) {
    return NextResponse.redirect(`${base}/?error=${encodeURIComponent("The connection request expired. Try again.")}`);
  }

  const channelsPage = `${base}/w/${saved.workspaceSlug}/channels`;
  const fail = (message: string) => NextResponse.redirect(`${channelsPage}?error=${encodeURIComponent(message)}`);

  if (saved.state !== query.get("state")) return fail("The connection request could not be verified. Try again.");

  const denied = query.get("error_description") ?? query.get("error");
  if (denied) return fail(`${PROVIDERS[id].label} did not grant access: ${denied}`);

  const code = query.get("code");
  if (!code) return fail(`${PROVIDERS[id].label} did not return an authorization code.`);

  // Membership may have changed while the user was on the platform's consent screen.
  const membership = (await listMemberships()).find((item) => item.id === saved.workspaceId);
  if (!membership || !canAdmin(membership.role)) return fail("You no longer have permission to connect channels.");

  let accounts;
  try {
    accounts = await serverProviders[id].connect({
      code,
      redirectUri: callbackUrl(id),
      codeVerifier: saved.codeVerifier,
    });
  } catch (error) {
    console.error(`[oauth] ${id} connect failed:`, error);
    return fail(error instanceof Error ? error.message : "The connection failed.");
  }
  if (accounts.length === 0) {
    return fail(
      id === "instagram"
        ? "No Instagram professional accounts linked to your Facebook Pages were found."
        : `No ${PROVIDERS[id].accountNoun} were returned by ${PROVIDERS[id].label}.`,
    );
  }

  const admin = createAdminClient();
  let connected = 0;
  for (const account of accounts) {
    const { data, error } = await admin
      .from("channels")
      .upsert(
        {
          workspace_id: saved.workspaceId,
          provider: id,
          external_id: account.externalId,
          name: account.name,
          handle: account.handle ?? null,
          avatar_url: account.avatarUrl ?? null,
          status: "active",
          scopes: account.scopes,
          meta: account.meta ?? {},
          token_expires_at: account.tokens.expiresAt?.toISOString() ?? null,
          connected_by: session.user.id,
        },
        { onConflict: "workspace_id,provider,external_id" },
      )
      .select("id")
      .single();
    if (error || !data) {
      console.error(`[oauth] could not save ${id} channel:`, error?.message);
      continue;
    }
    const secret = await admin.from("channel_secrets").upsert({
      channel_id: (data as { id: string }).id,
      access_token_enc: encrypt(account.tokens.accessToken),
      refresh_token_enc: account.tokens.refreshToken ? encrypt(account.tokens.refreshToken) : null,
    });
    if (secret.error) {
      console.error(`[oauth] could not save ${id} tokens:`, secret.error.message);
      continue;
    }
    connected += 1;
  }

  if (connected === 0) return fail("The accounts were found but could not be saved. Check the server logs.");
  return NextResponse.redirect(`${channelsPage}?connected=${connected}`);
}
